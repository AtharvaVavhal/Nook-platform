/* eslint-disable @typescript-eslint/no-explicit-any -- synthetic HTTP and importer fixture bodies */
import './helpers/preflight.js';
import assert from 'node:assert/strict';
import test from 'node:test';
import { randomUUID } from 'node:crypto';
import { NestFactory } from '@nestjs/core';
import request from 'supertest';
import { AppModule } from '../../src/app.module.js';
import { configureApp } from '../../src/app.setup.js';
import { loadRuntimeConfig } from '../../src/config.js';
import { seedBillingOrg } from './helpers/billing-fixtures.js';
import { withMigratorClient } from './helpers/db.js';
import { hashTestPassword, TEST_PASSWORD } from './helpers/fixtures.js';
import { SMS_PROVIDER } from '../../src/resident-auth/sms/sms.js';
import { MockSmsProvider } from '../../src/resident-auth/sms/mock-sms.provider.js';

process.env.APP_ENV = 'test';
process.env.NODE_ENV = 'test';
process.env.WEB_ORIGIN = 'http://localhost:5173';
process.env.RESIDENT_WEB_ORIGIN = 'http://localhost:5174';
process.env.RESIDENT_OTP_SECRET = 'operational-test-only-otp-secret-0123456789abcdef';
process.env.RESIDENT_SMS_PROVIDER = 'mock';
process.env.LOG_LEVEL = 'error';
const sql = (q: string, v: unknown[] = []) =>
  withMigratorClient(async (c) => (await c.query(q, v)).rows);
test('operational admission, concurrency, no financial fiction, OTP, notice, same-record finance and safe retry', async () => {
  const importerPath = '../../../../scripts/ops/existing-resident-onboarding.mjs';
  const { ApiClient, COLUMNS, validateCsv, makePlan, stateFor, applyPlan } = await import(
    importerPath
  );
  const org = await seedBillingOrg();
  const bedId = randomUUID();
  const hash = await hashTestPassword();
  await sql('UPDATE users SET password_hash=$1 WHERE id=$2', [hash, org.userId]);
  await sql(
    "INSERT INTO beds(id,organization_id,property_id,room_id,label,updated_at) VALUES($1,$2,$3,$4,'A',now())",
    [bedId, org.orgId, org.propertyId, org.roomId],
  );
  const app = await NestFactory.create(AppModule, { logger: false });
  configureApp(app, loadRuntimeConfig());
  await app.listen(0, '127.0.0.1');
  const address = app.getHttpServer().address();
  const url = `http://127.0.0.1:${address.port}/api/v1`;
  const api = new ApiClient({ api: url, origin: 'http://localhost:5173' });
  try {
    const context = await api.context({
      email: `bill-${org.userId}@nook.test.invalid`,
      password: TEST_PASSWORD,
    });
    const property = (await api.get('/properties'))[0];
    const row = Object.fromEntries(COLUMNS.map((k: string) => [k, '']));
    Object.assign(row, {
      external_ref: 'SYNTHETIC-OP-001',
      first_name: 'Operational',
      last_name: 'Resident',
      phone: '9992000001',
      property_code: property.code,
      floor: 'F',
      room: 'R',
      bed: 'A',
      bed_id: bedId,
      joining_date: '2025-06-01',
    });
    const csvText = () =>
      [COLUMNS.join(','), COLUMNS.map((k: string) => row[k]).join(',')].join('\n') + '\n';
    let parsed = validateCsv(csvText(), undefined, { operationalOnly: true });
    assert.deepEqual(parsed.problems, []);
    let state = stateFor(context);
    const save = (next: any) => {
      state = structuredClone(next);
    };
    let plan = await makePlan({
      api,
      context,
      rows: parsed.rows,
      state,
      expectedInventory: [1, 1, 1, 1],
    });
    assert.deepEqual(plan.problems, []);
    const originalFetch = api.fetch;
    let dropPortal = true;
    api.fetch = async (...args: any[]) => {
      const response = await originalFetch(...args);
      if (
        dropPortal &&
        String(args[0]).endsWith('/resident-accounts') &&
        args[1]?.method === 'POST'
      ) {
        dropPortal = false;
        throw new Error('Synthetic lost portal response');
      }
      return response;
    };
    let result = await applyPlan({
      api,
      context,
      plan,
      state,
      save,
      confirmPlan: plan.id,
      pilot: row.external_ref,
    });
    assert.equal(result.stopped, null);
    assert.equal(result.imported.length, 1);
    const ids = state.entries[row.external_ref].ids;
    let booking = await api.get(`/bookings/${ids.booking}`);
    assert.equal(booking.endDate, null);
    assert.equal(booking.monthlyPrice, null);
    assert.equal(booking.financialSetupPending, true);
    assert.equal(
      new Date(Date.parse(booking.startDate) + 330 * 60000).toISOString().slice(0, 10),
      '2025-06-01',
    );
    assert.equal((await api.get(`/bookings/${ids.booking}/deposit`)).deposit, null);
    assert.equal(
      (await sql('SELECT count(*) n FROM invoices WHERE organization_id=$1', [org.orgId]))[0].n,
      '0',
    );
    const account = (await api.get(`/resident-accounts?residentId=${ids.resident}`)).items[0];
    assert.equal(account.status, 'ACTIVE');
    const free = await api.get('/bookings/beds/available?startDate=2028-01-01');
    assert.equal(
      free.some((b: any) => b.id === bedId),
      false,
    );
    const http = request(app.getHttpServer());
    const ownerHeaders = {
      Origin: 'http://localhost:5173',
      Cookie: [...api.cookies].map(([k, v]: any) => `${k}=${v}`).join('; '),
      'X-CSRF-Token': api.csrf,
    };
    const month = new Date(Date.now() + 330 * 60000).toISOString().slice(0, 7);
    const previous = new Date(month + '-01T00:00:00Z');
    previous.setUTCMonth(previous.getUTCMonth() - 1);
    const prev = previous.toISOString().slice(0, 7);
    await http
      .post('/api/v1/finance/invoices')
      .set(ownerHeaders)
      .send({ residentId: ids.resident, bookingId: ids.booking, month })
      .expect(409);
    const generated = await http
      .post('/api/v1/finance/invoices/generate-monthly')
      .set(ownerHeaders)
      .send({ month })
      .expect(201);
    assert.ok(generated.body);
    assert.equal(
      (await sql('SELECT count(*) n FROM invoices WHERE organization_id=$1', [org.orgId]))[0].n,
      '0',
    );
    // All invoice writers have a database backstop too.
    await assert.rejects(
      () =>
        sql(
          "INSERT INTO invoices(id,organization_id,resident_id,booking_id,number,period_start,period_end,amount,due_date,updated_at) VALUES($1,$2,$3,$4,'SYNTHETIC-BLOCKED',$5,$5,1,$5,now())",
          [randomUUID(), org.orgId, ids.resident, ids.booking, month + '-01'],
        ),
      /Financial setup pending/,
    );
    // Portal authentication uses the real OTP service and its in-memory transport only.
    const sms = app.get<MockSmsProvider>(SMS_PROVIDER);
    assert.ok(sms instanceof MockSmsProvider);
    await http
      .post('/api/v1/resident-auth/otp/request')
      .set('Origin', 'http://localhost:5174')
      .send({ phone: row.phone })
      .expect(200);
    const code = sms.lastCodeFor('+91' + row.phone);
    assert.ok(code);
    const login = await http
      .post('/api/v1/resident-auth/otp/verify')
      .set('Origin', 'http://localhost:5174')
      .send({ phone: row.phone, code })
      .expect(200);
    const residentCookie = (login.headers['set-cookie'] as unknown as string[])
      .map((x) => x.split(';')[0])
      .join('; ');
    const rent = await http
      .get('/api/v1/me/rent-summary')
      .set('Cookie', residentCookie)
      .expect(200);
    assert.equal(rent.body.data.financialSetupPending, true);
    assert.equal(rent.body.data.outstanding, null);
    const stay = await http.get('/api/v1/me/stay').set('Cookie', residentCookie).expect(200);
    assert.equal(stay.body.data.current.monthlyRent, null);
    assert.equal(stay.body.data.current.expectedCheckOutDate, null);
    const leave = new Date(Date.now() + 31 * 86400000).toISOString().slice(0, 10);
    await http
      .post(`/api/v1/bookings/${ids.booking}/vacating-notice`)
      .set(ownerHeaders)
      .send({ intendedDepartureDate: leave })
      .expect(201);
    assert.equal(
      (await api.get('/bookings/beds/available?startDate=2028-01-01')).some(
        (b: any) => b.id === bedId,
      ),
      false,
    );
    // A second bed races two open-ended reservations; one wins under the existing bed lock.
    const second = randomUUID();
    await sql(
      "INSERT INTO beds(id,organization_id,property_id,room_id,label,updated_at) VALUES($1,$2,$3,$4,'B',now())",
      [second, org.orgId, org.propertyId, org.roomId],
    );
    const attempts = await Promise.all(
      [1, 2].map(() =>
        http.post('/api/v1/bookings').set(ownerHeaders).send({
          residentId: ids.resident,
          bedId: second,
          startDate: '2025-06-01',
          financialSetupPending: true,
        }),
      ),
    );
    assert.deepEqual(attempts.map((x) => x.status).sort(), [201, 409]);
    // Operational retries create no new resident, admission, check-in, deposit or portal account.
    plan = await makePlan({
      api,
      context,
      rows: parsed.rows,
      state,
      expectedInventory: [1, 1, 1, 2],
    });
    result = await applyPlan({
      api,
      context,
      plan,
      state,
      save,
      confirmPlan: plan.id,
      pilot: row.external_ref,
    });
    assert.equal(result.stopped, null);
    assert.equal(result.skipped.length, 1);
    Object.assign(row, {
      monthly_rent: '6500.50',
      deposit_required: '10000',
      opening_deposit_collected: '9000',
      opening_deposit_deducted: '500',
      opening_deposit_refunded: '500',
      opening_deposit_held: '8000',
      deposit_effective_date: new Date().toISOString().slice(0, 10),
      deposit_reason: 'Verified synthetic ledger',
      outstanding_rent: '1200',
      rent_balance_as_of: new Date().toISOString().slice(0, 10),
      notes: 'Reconciled external ledger REF-TEST-001',
    });
    parsed = validateCsv(csvText(), undefined, {
      financialUpdate: true,
      billingFromMonth: month,
      authorizeBilling: true,
    });
    assert.deepEqual(parsed.problems, []);
    plan = await makePlan({
      api,
      context,
      rows: parsed.rows,
      state,
      expectedInventory: [1, 1, 1, 2],
    });
    assert.deepEqual(plan.problems, []);
    let dropFinance = true;
    api.fetch = async (...args: any[]) => {
      const response = await originalFetch(...args);
      if (
        dropFinance &&
        String(args[0]).endsWith('/financial-setup') &&
        args[1]?.method === 'PUT'
      ) {
        dropFinance = false;
        throw new Error('Synthetic lost finance activation response');
      }
      return response;
    };
    result = await applyPlan({
      api,
      context,
      plan,
      state,
      save,
      confirmPlan: plan.id,
      pilot: row.external_ref,
      acknowledgeExternalRent: true,
    });
    assert.ok(result.stopped);
    api.fetch = originalFetch;
    result = await applyPlan({
      api,
      context,
      plan,
      state,
      save,
      confirmPlan: plan.id,
      pilot: row.external_ref,
      acknowledgeExternalRent: true,
    });
    assert.equal(result.stopped, null);
    booking = await api.get(`/bookings/${ids.booking}`);
    assert.equal(booking.financialSetupPending, false);
    assert.equal(booking.monthlyPrice, '6500.5');
    assert.equal(booking.endDate, null);
    assert.equal(booking.financialSetup.outstandingRent, '1200.00');
    const final = await api.get(`/bookings/${ids.booking}/deposit`);
    assert.equal(final.deposit.heldBalance, '8000.00');
    assert.equal(final.deposit.ledgerConsistent, true);
    const count = (
      await sql('SELECT count(*) n FROM deposit_transactions WHERE deposit_id=$1', [
        final.deposit.id,
      ])
    )[0].n;
    result = await applyPlan({
      api,
      context,
      plan,
      state,
      save,
      confirmPlan: plan.id,
      pilot: row.external_ref,
      acknowledgeExternalRent: true,
    });
    assert.equal(result.stopped, null);
    assert.equal(
      (
        await sql('SELECT count(*) n FROM deposit_transactions WHERE deposit_id=$1', [
          final.deposit.id,
        ])
      )[0].n,
      count,
    );
    await http
      .post('/api/v1/finance/invoices')
      .set(ownerHeaders)
      .send({ residentId: ids.resident, bookingId: ids.booking, month: prev })
      .expect(409);
    await http
      .post('/api/v1/finance/invoices/generate-monthly')
      .set(ownerHeaders)
      .send({ month: prev })
      .expect(201);
    assert.equal(
      (await sql('SELECT count(*) n FROM invoices WHERE organization_id=$1', [org.orgId]))[0].n,
      '0',
    );
    const invoice = await http
      .post('/api/v1/finance/invoices')
      .set(ownerHeaders)
      .send({ residentId: ids.resident, bookingId: ids.booking, month })
      .expect(201);
    await http
      .post(`/api/v1/finance/invoices/${invoice.body.id}/issue`)
      .set(ownerHeaders)
      .send({})
      .expect(201);
    assert.equal(
      (await sql('SELECT count(*) n FROM residents WHERE organization_id=$1', [org.orgId]))[0].n,
      '1',
    );
    assert.equal(
      (await sql('SELECT count(*) n FROM admissions WHERE organization_id=$1', [org.orgId]))[0].n,
      '1',
    );
    assert.equal(
      (
        await sql('SELECT count(*) n FROM resident_accounts WHERE organization_id=$1', [org.orgId])
      )[0].n,
      '1',
    );
    // Actual checkout releases open-ended occupancy; notice alone did not.
    await http
      .post(`/api/v1/check-ins/${ids.checkin}/check-out`)
      .set(ownerHeaders)
      .send({
        checkOutAt: new Date().toISOString(),
        depositPendingReason: 'Refund to be settled by owner',
      })
      .expect(201);
    assert.equal(
      (await api.get('/bookings/beds/available?startDate=2028-01-01')).some(
        (b: any) => b.id === bedId,
      ),
      true,
    );
  } finally {
    await api.request('POST', '/auth/logout', {}).catch(() => {});
    await app.close();
  }
});
