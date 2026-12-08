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
import { seedBillingOrg, seedStay } from './helpers/billing-fixtures.js';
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

test('financial activation: sheet dry run and apply, no invoices, per-resident due day, waivers, isolation', async () => {
  const importerPath = '../../../../scripts/ops/existing-resident-onboarding.mjs';
  const sheetPath = '../../../../scripts/ops/financial-setup-import.mjs';
  const { ApiClient } = await import(importerPath);
  const sheet = await import(sheetPath);
  const hash = await hashTestPassword();
  const org = await seedBillingOrg();
  const other = await seedBillingOrg();
  const beds: Record<string, string> = { A: randomUUID(), B: randomUUID(), C: randomUUID() };
  for (const [label, id] of Object.entries(beds))
    await sql(
      'INSERT INTO beds(id,organization_id,property_id,room_id,label,updated_at) VALUES($1,$2,$3,$4,$5,now())',
      [id, org.orgId, org.propertyId, org.roomId, label],
    );
  for (const o of [org, other])
    await sql('UPDATE users SET password_hash=$1 WHERE id=$2', [hash, o.userId]);
  const app = await NestFactory.create(AppModule, { logger: false });
  configureApp(app, loadRuntimeConfig());
  await app.listen(0, '127.0.0.1');
  const url = `http://127.0.0.1:${app.getHttpServer().address().port}/api/v1`;
  const signIn = async (o: typeof org) => {
    const api = new ApiClient({ api: url, origin: 'http://localhost:5173' });
    const context = await api.context({
      email: `bill-${o.userId}@nook.test.invalid`,
      password: TEST_PASSWORD,
    });
    return { api, context };
  };
  const count = async (table: string) =>
    Number(
      (await sql(`SELECT count(*) n FROM ${table} WHERE organization_id=$1`, [org.orgId]))[0].n,
    );
  try {
    const { api, context } = await signIn(org);
    const http = request(app.getHttpServer());
    const headers = {
      Origin: 'http://localhost:5173',
      Cookie: [...api.cookies].map(([k, v]: any) => `${k}=${v}`).join('; '),
      'X-CSRF-Token': api.csrf,
    };
    const post = async (path: string, body: object) =>
      (await http.post(`/api/v1${path}`).set(headers).send(body).expect(201)).body;
    const today = new Date(Date.now() + 330 * 60000).toISOString().slice(0, 10);
    const month = today.slice(0, 7);
    const next = new Date(`${month}-01T00:00:00Z`);
    next.setUTCMonth(next.getUTCMonth() + 1);
    const billing = next.toISOString().slice(0, 7);

    const rows: Record<string, string>[] = [];
    for (const [index, label] of ['A', 'B', 'C'].entries()) {
      const resident = await post('/residents', {
        firstName: 'Synthetic',
        lastName: label,
        phone: `999300000${index}`,
      });
      const booking = await post('/bookings', {
        residentId: resident.id,
        bedId: beds[label],
        startDate: '2025-06-01',
        financialSetupPending: true,
      });
      const admission = await post('/admissions', {
        bookingId: booking.id,
        admissionDate: '2025-06-01',
        propertyId: org.propertyId,
        roomId: org.roomId,
      });
      await http
        .put(`/api/v1/admissions/${admission.id}`)
        .set(headers)
        .send({ status: 'ADMITTED' })
        .expect(200);
      await post('/check-ins', { admissionId: admission.id });
      rows.push({
        ...Object.fromEntries(sheet.COLUMNS.map((name: string) => [name, ''])),
        booking_id: booking.id,
        resident_id: resident.id,
        resident_name: `Synthetic ${label}`,
        floor: 'F',
        room: 'R',
        bed: label,
      });
    }
    const filled = {
      monthly_rent: '7000',
      deposit_required: '10000',
      opening_dues: '0',
      opening_balance_date: today,
      first_billing_month: billing,
      no_rent_collected_from_first_month: 'YES',
    };
    // A holds part of a deposit and is due on the 10th; B holds none; C is left unknown.
    Object.assign(rows[0]!, filled, { deposit_held: '4000', rent_due_day: '10' });
    Object.assign(rows[1]!, filled, { deposit_held: '0' });

    let plan = await sheet.makePlan(api, context, rows);
    assert.deepEqual(
      plan.items.map((item: any) => item.state),
      ['READY', 'READY', 'INCOMPLETE'],
    );
    assert.equal(await count('resident_deposits'), 0, 'a dry run writes nothing');

    // Another organization can neither see nor set up these bookings.
    const foreign = await signIn(other);
    const foreignPlan = await sheet.makePlan(foreign.api, foreign.context, rows);
    assert.deepEqual(
      foreignPlan.items.map((item: any) => item.state),
      ['MISMATCH', 'MISMATCH', 'INCOMPLETE'],
    );

    assert.equal((await sheet.applyPlan(api, plan, rows[0]!.booking_id)).length, 1);
    plan = await sheet.makePlan(api, context, rows);
    assert.equal((await sheet.applyPlan(api, plan)).length, 1);
    plan = await sheet.makePlan(api, context, rows);
    assert.deepEqual(
      plan.items.map((item: any) => item.state),
      ['ALREADY_DONE', 'ALREADY_DONE', 'INCOMPLETE'],
    );
    assert.equal((await sheet.applyPlan(api, plan)).length, 0);
    assert.equal(await count('invoices'), 0);
    assert.equal(await count('payments'), 0);
    assert.equal(await count('deposit_transactions'), 1);
    const pending = await api.get(`/bookings/${rows[2]!.booking_id}`);
    assert.equal(pending.financialSetupPending, true);
    assert.equal(pending.monthlyPrice, null);

    // Explicit generation (never automatic): each resident keeps their own due day, once per month.
    const generated = await post('/finance/invoices/generate-monthly', { month: billing });
    assert.ok(generated);
    await post('/finance/invoices/generate-monthly', { month: billing });
    const drafts = await sql(
      "SELECT booking_id, to_char(due_date,'DD') d, id FROM invoices WHERE organization_id=$1 ORDER BY d",
      [org.orgId],
    );
    assert.deepEqual(
      drafts.map((row) => row.d),
      ['05', '10'],
    );
    const tenth = drafts[1]!.id;
    await http.post(`/api/v1/finance/invoices/${tenth}/issue`).set(headers).send({}).expect(201);
    assert.equal(
      (await sql("SELECT to_char(due_date,'DD') d FROM invoices WHERE id=$1", [tenth]))[0]!.d,
      '10',
    );

    await post(`/finance/invoices/${tenth}/adjustments`, {
      amount: '-1500.00',
      reason: 'Synthetic waiver',
    });
    const report = (await api.get(`/finance/reports/monthly?month=${billing}&months=1`)).months[0];
    assert.deepEqual(
      [report.invoiced, report.waived, report.outstanding],
      ['7000.00', '1500.00', '5500.00'],
    );
    const outstanding = await api.get('/finance/outstanding');
    assert.equal(outstanding.items[0].residentPhone, '9993000000');
    assert.equal((await foreign.api.get('/finance/outstanding')).items.length, 0);

    // Tracker: current stays, no portal account needed; counts, filters and search.
    const track = (query = '') => api.get(`/residents/financial-setup?${query}`);
    const all = await track();
    assert.deepEqual(all.summary, {
      eligible: 3,
      pending: 1,
      completed: 2,
      readinessPercent: 66.7,
    });
    assert.equal(await count('resident_accounts'), 0);
    const pendingOnly = await track('setupStatus=PENDING');
    assert.deepEqual(
      pendingOnly.items.map((item: any) => [item.bookingId, item.bedLabel, item.monthlyRent]),
      [[rows[2]!.booking_id, 'C', null]],
    );
    assert.equal(pendingOnly.summary.eligible, 3, 'cards ignore the status filter');
    const found = await track('search=synthetic%20b');
    assert.deepEqual(
      found.items.map((item: any) => [item.residentName, item.rentDueDay, item.monthlyRent]),
      [['Synthetic B', 5, '7000.00']],
    );
    assert.equal((await track(`propertyId=${org.propertyId}`)).total, 3);
    assert.equal((await track(`propertyId=${other.propertyId}`)).summary.eligible, 0);
    assert.equal((await foreign.api.get('/residents/financial-setup')).summary.eligible, 0);

    // The downloaded sheet is exactly what the importer reads, for pending residents only.
    const download = await api.get('/residents/financial-setup-sheet');
    const downloaded = sheet.readSheet(download.content);
    assert.deepEqual(
      downloaded.map((row: any) => [row.booking_id, row.monthly_rent, row.rent_due_day]),
      [[rows[2]!.booking_id, '', '5']],
    );
    Object.assign(downloaded[0], filled, { deposit_held: '0' });
    assert.equal((await sheet.makePlan(api, context, downloaded)).items[0].state, 'READY');
    assert.equal(
      (await foreign.api.get('/residents/financial-setup-sheet')).rows,
      0,
      'another organization gets nothing',
    );
    assert.equal(
      Number(
        (
          await sql(
            "SELECT count(*) n FROM audit_events WHERE organization_id=$1 AND action='finance.setup_sheet.downloaded'",
            [org.orgId],
          )
        )[0]!.n,
      ),
      1,
    );

    // Owner only, enforced by the API.
    await sql("UPDATE memberships SET role='PROPERTY_MANAGER' WHERE user_id=$1", [org.userId]);
    for (const path of ['financial-setup', 'financial-setup-sheet'])
      await http.get(`/api/v1/residents/${path}`).set(headers).expect(403);
    await http.get('/api/v1/residents/financial-setup').expect(401);
  } finally {
    await app.close();
  }
});

test('rent revisions: months, history, owner only, isolation, invoices and concurrency', async () => {
  const hash = await hashTestPassword();
  const org = await seedBillingOrg();
  const other = await seedBillingOrg();
  const manager = randomUUID();
  await sql(
    "INSERT INTO users (id, login_identifier, password_hash, display_name, updated_at) VALUES ($1,$2,$3,'Manager',now())",
    [manager, `bill-${manager}@nook.test.invalid`, hash],
  );
  await sql(
    "INSERT INTO memberships (id, organization_id, user_id, role, status) VALUES ($1,$2,$3,'PROPERTY_MANAGER','ACTIVE')",
    [randomUUID(), org.orgId, manager],
  );
  for (const o of [org, other])
    await sql('UPDATE users SET password_hash=$1 WHERE id=$2', [hash, o.userId]);
  const monthAt = (offset: number) => {
    const now = new Date(Date.now() + 330 * 60000);
    return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + offset, 1));
  };
  const text = (offset: number) => monthAt(offset).toISOString().slice(0, 7);
  const stay = await seedStay(org, { price: '8000.00', checkInAt: monthAt(-3) });
  const racer = await seedStay(org, { price: '7000.00', checkInAt: monthAt(-3) });

  const app = await NestFactory.create(AppModule, { logger: false });
  configureApp(app, loadRuntimeConfig());
  await app.listen(0, '127.0.0.1');
  const http = request(app.getHttpServer());
  const signIn = async (userId: string) => {
    const login = await http
      .post('/api/v1/auth/login')
      .set('Origin', 'http://localhost:5173')
      .send({ email: `bill-${userId}@nook.test.invalid`, password: TEST_PASSWORD })
      .expect(200);
    const Cookie = (login.headers['set-cookie'] as unknown as string[])
      .map((x) => x.split(';')[0])
      .join('; ');
    const csrf = await http.get('/api/v1/auth/csrf').set('Cookie', Cookie).expect(200);
    return {
      Origin: 'http://localhost:5173',
      Cookie,
      'X-CSRF-Token': csrf.body.data.csrfToken as string,
    };
  };
  try {
    const owner = await signIn(org.userId);
    const get = async (path: string) =>
      (await http.get(`/api/v1${path}`).set(owner).expect(200)).body;
    const post = (path: string, body: object, headers: Record<string, string> = owner) =>
      http.post(`/api/v1${path}`).set(headers).send(body);
    const rent = (id: string) => get(`/bookings/${id}/price`);
    const revise = (id: string, body: object, headers = owner) =>
      post(`/bookings/${id}/price-revisions`, body, headers);
    const change = (month: number, amount: string, basedOn: number, previous: string) => ({
      monthlyRent: amount,
      effectiveMonth: text(month),
      reason: 'Synthetic private reason',
      basedOnRevision: basedOn,
      expectedPreviousRent: previous,
    });
    const invoice = (ids: typeof stay, month: number) =>
      post('/finance/invoices', {
        residentId: ids.resident,
        bookingId: ids.booking,
        month: text(month),
      });

    const old = (await invoice(stay, -1).expect(201)).body;
    await post(`/finance/invoices/${old.id}/issue`, {}).expect(201);

    // Who may not: signed out, a manager, another organization.
    const first = change(0, '9000.00', 0, '8000.00');
    await http.post(`/api/v1/bookings/${stay.booking}/price-revisions`).send(first).expect(401);
    await http.get(`/api/v1/bookings/${stay.booking}/price`).expect(401);
    await revise(stay.booking, first, await signIn(manager)).expect(403);
    const outsider = await signIn(other.userId);
    await revise(stay.booking, first, outsider).expect(404);
    await http.get(`/api/v1/bookings/${stay.booking}/price`).set(outsider).expect(404);

    await revise(stay.booking, { ...first, reason: ' ' }).expect(400);
    await revise(stay.booking, change(-1, '9000.00', 0, '8000.00')).expect(400);
    await revise(stay.booking, change(0, '8000.00', 0, '8000.00')).expect(409);

    // Current-month increase; a double submit of the same form adds nothing.
    const twice = await Promise.all([revise(stay.booking, first), revise(stay.booking, first)]);
    assert.deepEqual(twice.map((r) => r.status).sort(), [201, 409]);
    // Future decrease, then cancel it by restoring the previous rent for the same month.
    await revise(stay.booking, change(2, '8500.00', 1, '9000.00')).expect(201);
    let view = await rent(stay.booking);
    assert.equal(view.agreedRent, '8000.00');
    assert.equal(view.currentRent, '9000.00');
    assert.deepEqual(view.upcoming, [{ effectiveMonth: text(2), amount: '8500.00' }]);
    await revise(stay.booking, change(1, '9500.00', 2, '9000.00')).expect(400);
    await revise(stay.booking, change(2, '9000.00', 2, '8500.00')).expect(201);
    view = await rent(stay.booking);
    assert.deepEqual(view.upcoming, []);
    assert.equal(view.history.length, 3);
    assert.equal(view.history.find((h: any) => h.revisionNo === 2).replaced, true);

    // The issued invoice is untouched; new ones carry the rent of their own month.
    assert.equal((await get(`/finance/invoices/${old.id}`)).amount, '8000.00');
    const current = (await invoice(stay, 0).expect(201)).body;
    assert.equal(current.amount, '9000.00');
    await post(`/finance/invoices/${current.id}/issue`, {}).expect(201);
    // Discounts and cancellation still work under the guard.
    await post(`/finance/invoices/${current.id}/adjustments`, {
      amount: '-500.00',
      reason: 'Synthetic discount',
    }).expect(201);
    await revise(stay.booking, change(0, '9900.00', 3, '9000.00')).expect(409);
    await assert.rejects(
      sql(
        `INSERT INTO invoices (id, organization_id, resident_id, booking_id, number, period_start, period_end, amount, due_date, status, updated_at)
         SELECT gen_random_uuid(), organization_id, resident_id, booking_id, 'RAW-' || left(id::text, 8), $2::date, $2::date + 27, 8000, $2::date + 4, 'DRAFT', now()
         FROM invoices WHERE id = $1`,
        [current.id, `${text(1)}-01`],
      ),
      /revised price/,
    );
    for (const statement of [
      'UPDATE booking_price_revisions SET monthly_price = 1 WHERE booking_id = $1',
      'DELETE FROM booking_price_revisions WHERE booking_id = $1',
    ])
      await assert.rejects(sql(statement, [stay.booking]), /cannot be changed or deleted/);
    assert.equal(
      (await sql('SELECT monthly_price::text p FROM bookings WHERE id=$1', [stay.booking]))[0].p,
      '8000.00',
    );

    // An invoice issued before the change still takes a payment at its original amount.
    const pay = (invoiceId: string, amount: string) =>
      post(
        '/finance/payments',
        { invoiceId, amount, method: 'CASH' },
        { ...owner, 'Idempotency-Key': randomUUID() },
      );
    await pay(old.id, '8000.00').expect(201);
    assert.equal((await get(`/finance/invoices/${old.id}`)).status, 'PAID');
    // Void and re-create a revised month, then part-pay it and waive the rest.
    const extra = await seedStay(org, { price: '6000.00', checkInAt: monthAt(-3) });
    await revise(extra.booking, change(0, '6600.00', 0, '6000.00')).expect(201);
    const voided = (await invoice(extra, 0).expect(201)).body;
    await post(`/finance/invoices/${voided.id}/issue`, {}).expect(201);
    await post(`/finance/invoices/${voided.id}/void`, { reason: 'Synthetic void' }).expect(201);
    const again = (await invoice(extra, 0).expect(201)).body;
    assert.equal(again.amount, '6600.00');
    await post(`/finance/invoices/${again.id}/issue`, {}).expect(201);
    await pay(again.id, '600.00').expect(201);
    await post(`/finance/invoices/${again.id}/adjustments`, {
      amount: '-6000.00',
      reason: 'Synthetic waiver',
    }).expect(201);
    const settled = await get(`/finance/invoices/${again.id}`);
    assert.deepEqual(
      [settled.amount, settled.status, settled.balance],
      ['6600.00', 'PAID', '0.00'],
    );

    // A revision racing monthly generation: whichever wins, invoice and rent agree.
    const [raced, run] = await Promise.all([
      revise(racer.booking, change(1, '7500.00', 0, '7000.00')),
      post('/finance/invoices/generate-monthly', { month: text(1) }),
    ]);
    assert.equal(run.status, 201);
    assert.ok([201, 409].includes(raced.status));
    const billed = (
      await sql('SELECT amount::text a FROM invoices WHERE booking_id=$1 AND period_start=$2', [
        racer.booking,
        `${text(1)}-01`,
      ])
    )[0].a;
    assert.equal(billed, raced.status === 201 ? '7500.00' : '7000.00');
  } finally {
    await app.close();
  }
});
