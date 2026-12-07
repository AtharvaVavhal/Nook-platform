/* eslint-disable @typescript-eslint/no-explicit-any -- HTTP response bodies and fixture SQL */
import './helpers/preflight.js';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { NestFactory } from '@nestjs/core';
import request from 'supertest';
import { AppModule } from '../../src/app.module.js';
import { configureApp } from '../../src/app.setup.js';
import { loadRuntimeConfig } from '../../src/config.js';
import { MockSmsProvider } from '../../src/resident-auth/sms/mock-sms.provider.js';
import { SMS_PROVIDER } from '../../src/resident-auth/sms/sms.js';
import { seedBillingOrg, seedStay } from './helpers/billing-fixtures.js';
import { withMigratorClient } from './helpers/db.js';
import { hashTestPassword, TEST_PASSWORD } from './helpers/fixtures.js';
import { ONBOARDING_NOTICE_VERSION } from '../../src/resident-self/onboarding.rules.js';

process.env.APP_ENV = 'test';
process.env.WEB_ORIGIN = 'http://localhost:5173';
process.env.RESIDENT_WEB_ORIGIN = 'http://localhost:5174';
process.env.RESIDENT_OTP_SECRET = 'onboarding-test-only-otp-secret-1234567890';
process.env.RESIDENT_SMS_PROVIDER = 'mock';
process.env.LOG_LEVEL = 'error';
const ORIGIN = 'http://localhost:5174',
  OWNER_ORIGIN = 'http://localhost:5173';
const sql = (query: string, values: unknown[] = []) =>
  withMigratorClient(async (c) => (await c.query(query, values)).rows);
const cookies = (res: any) =>
  (res.headers['set-cookie'] as string[]).map((x) => x.split(';')[0]).join('; ');

test('first-login API: real OTP, resumable state, consent, financial truth, duplicate prevention and tenant isolation', async () => {
  const app = await NestFactory.create(AppModule, { logger: false });
  configureApp(app, loadRuntimeConfig());
  await app.init();
  const api = request(app.getHttpServer());
  const sms = app.get<MockSmsProvider>(SMS_PROVIDER);
  assert.ok(sms instanceof MockSmsProvider, 'only the in-memory message adapter may be used');
  const a = await seedBillingOrg(),
    b = await seedBillingOrg();
  const start = new Date('2024-06-01T00:00:00+05:30');
  const end = new Date(Date.now() + 365 * 86400000);
  const first = await seedStay(a, {
    name: 'Onboarding One',
    price: '6500.50',
    checkInAt: start,
    bookingStart: start,
    bookingEnd: end,
  });
  const other = await seedStay(b, {
    name: 'Other Tenant',
    price: '7250.00',
    checkInAt: start,
    bookingStart: start,
    bookingEnd: end,
  });
  async function login(org: typeof a, residentId: string, phone: string) {
    await sql(
      "INSERT INTO resident_accounts(id,organization_id,resident_id,phone_e164,status,updated_at) VALUES ($1,$2,$3,$4,'ACTIVE',now())",
      [randomUUID(), org.orgId, residentId, phone],
    );
    const requested = await api
      .post('/api/v1/resident-auth/otp/request')
      .set('Origin', ORIGIN)
      .send({ phone });
    assert.equal(requested.status, 200);
    const code = sms.lastCodeFor(phone);
    assert.ok(code);
    const verified = await api
      .post('/api/v1/resident-auth/otp/verify')
      .set('Origin', ORIGIN)
      .send({ phone, code });
    assert.equal(verified.status, 200);
    const cookie = cookies(verified);
    const csrf = (await api.get('/api/v1/resident-auth/csrf').set('Cookie', cookie)).body.data
      .csrfToken;
    return { cookie, csrf };
  }
  const s = await login(a, first.resident, '+919111110001');
  const t = await login(b, other.resident, '+919111110002');
  const get = (path: string, session = s) =>
    api.get('/api/v1' + path).set('Cookie', session.cookie);
  const put = (body: unknown, session = s) =>
    api
      .put('/api/v1/me/onboarding')
      .set('Cookie', session.cookie)
      .set('Origin', ORIGIN)
      .set('X-CSRF-Token', session.csrf)
      .send(body as object);
  try {
    for (const method of ['get', 'put'] as const) {
      const res = await api[method]('/api/v1/me/onboarding');
      assert.equal(res.status, 401);
      assert.match(res.headers['cache-control'] ?? '', /no-store/);
    }
    assert.equal((await get('/me')).body.data.onboardingRequired, true);
    const original = (await get('/me/onboarding')).body.data;
    assert.equal(original.state.step, 0);
    assert.equal(original.state.version, 0);
    assert.equal(original.profile.email, null);
    assert.equal(original.finances.monthlyRent, '6500.5');
    assert.equal(original.finances.previouslyCollectedDeposit, null);
    assert.equal(original.finances.outstandingRent, null);
    assert.equal(original.finances.nextDueDate, null);
    assert.equal(new Date(original.accommodation.joiningDate).getTime(), start.getTime());
    assert.equal(original.accommodation.floor, 'F');
    assert.doesNotMatch(
      JSON.stringify(original),
      /Other Tenant|tokenHash|documentMetadata|documentVerification/,
    );
    const otherData = (await get('/me/onboarding', t)).body.data;
    assert.match(otherData.profile.firstName, /Other Tenant/);
    assert.equal(otherData.state.version, 0);
    const concurrent = await Promise.all([
      put({ action: 'advance', step: 1, version: 0 }, t),
      put({ action: 'advance', step: 1, version: 0 }, t),
    ]);
    assert.deepEqual(concurrent.map((response) => response.status).sort(), [200, 409]);
    assert.equal(
      (await get('/me/onboarding', t)).body.data.state.version,
      1,
      'concurrent first writes create one progress record',
    );
    const accountCount = Number(
      (await sql('SELECT count(*) FROM resident_accounts WHERE organization_id=$1', [a.orgId]))[0]
        .count,
    );
    const before = (
      await sql(
        'SELECT (SELECT count(*) FROM residents WHERE organization_id=$1) residents, (SELECT count(*) FROM admissions WHERE organization_id=$1) admissions, (SELECT count(*) FROM invoices WHERE organization_id=$1) invoices',
        [a.orgId],
      )
    )[0];
    assert.equal(
      (
        await api
          .put('/api/v1/me/onboarding')
          .set('Cookie', s.cookie)
          .set('Origin', ORIGIN)
          .send({ action: 'advance', step: 1, version: 0 })
      ).status,
      403,
    );
    assert.equal(
      (
        await api
          .put('/api/v1/me/onboarding')
          .set('Cookie', s.cookie)
          .set('Origin', OWNER_ORIGIN)
          .set('X-CSRF-Token', s.csrf)
          .send({ action: 'advance', step: 1, version: 0 })
      ).status,
      403,
    );
    for (const field of ['residentId', 'organizationId', 'monthlyRent', 'admissionId'])
      assert.equal(
        (await put({ action: 'advance', step: 1, version: 0, [field]: other.resident })).status,
        400,
      );
    assert.equal((await put({ action: 'advance', step: 4, version: 0 })).status, 409);
    assert.equal(
      (await put({ action: 'advance', step: 3, version: 0 })).status,
      400,
      'the information and contacts screens are not reachable by a bare advance',
    );
    const advanced = await put({ action: 'advance', step: 1, version: 0 });
    assert.equal(advanced.status, 200);
    assert.equal(
      (await get('/me/onboarding')).body.data.state.step,
      1,
      'interrupted onboarding resumes from DB',
    );
    assert.equal(
      (await put({ action: 'advance', step: 1, version: 0 })).status,
      409,
      'stale device cannot replace progress',
    );
    const report = await put({
      action: 'review-profile',
      version: 1,
      review: 'REPORTED',
      issue: 'My email needs correcting.',
    });
    assert.equal(report.status, 200);
    assert.equal(
      (await get('/me/onboarding', t)).body.data.state.profileIssue,
      null,
      'other tenant cannot see report',
    );
    // Eight screens: information and contacts are saved (not advanced), then accommodation, finances, rules.
    assert.equal(
      (
        await put({
          action: 'complete',
          version: 2,
          termsVersion: ONBOARDING_NOTICE_VERSION,
          privacyVersion: ONBOARDING_NOTICE_VERSION,
        })
      ).status,
      409,
      'cannot finish before the later screens',
    );
    assert.equal(
      (
        await api
          .put('/api/v1/me/onboarding/details')
          .set('Cookie', s.cookie)
          .set('Origin', ORIGIN)
          .set('X-CSRF-Token', s.csrf)
          .send({
            version: 2,
            details: {
              addressLine1: '12 MG Road',
              city: 'Pune',
              district: 'Pune',
              state: 'Maharashtra',
              pinCode: '411004',
              occupation: 'OTHER',
            },
          })
      ).status,
      200,
    );
    assert.equal(
      (
        await api
          .put('/api/v1/me/onboarding/contacts')
          .set('Cookie', s.cookie)
          .set('Origin', ORIGIN)
          .set('X-CSRF-Token', s.csrf)
          .send({
            version: 3,
            contacts: {
              emergency: { name: 'Sunita Patil', relation: 'Mother', phone: '9822222222' },
            },
          })
      ).status,
      200,
    );
    assert.equal((await put({ action: 'advance', step: 5, version: 4 })).status, 200);
    assert.equal((await put({ action: 'advance', step: 6, version: 5 })).status, 200);
    const finish = {
      action: 'complete',
      version: 6,
      termsVersion: ONBOARDING_NOTICE_VERSION,
      privacyVersion: ONBOARDING_NOTICE_VERSION,
    };
    assert.equal((await put({ ...finish, privacyVersion: 'old' })).status, 409);
    const done = await put(finish);
    assert.equal(done.status, 200);
    assert.ok(done.body.data.acknowledgedAt);
    assert.equal(done.body.data.termsVersion, ONBOARDING_NOTICE_VERSION);
    const replay = await put(finish);
    assert.equal(replay.status, 200);
    assert.equal(replay.body.data.acknowledgedAt, done.body.data.acknowledgedAt);
    assert.equal(
      (await get('/me')).body.data.onboardingRequired,
      false,
      'returning login skips wizard',
    );
    const after = (
      await sql(
        'SELECT (SELECT count(*) FROM residents WHERE organization_id=$1) residents, (SELECT count(*) FROM admissions WHERE organization_id=$1) admissions, (SELECT count(*) FROM invoices WHERE organization_id=$1) invoices',
        [a.orgId],
      )
    )[0];
    assert.deepEqual(after, before, 'wizard creates no resident, admission or invoice');
    assert.equal(
      Number(
        (await sql('SELECT count(*) FROM resident_accounts WHERE organization_id=$1', [a.orgId]))[0]
          .count,
      ),
      accountCount,
    );
    assert.equal(
      Number(
        (
          await sql(
            'SELECT count(*) FROM resident_onboardings WHERE resident_id=$1 AND organization_id=$2',
            [first.resident, a.orgId],
          )
        )[0].count,
      ),
      1,
    );
    await assert.rejects(
      () =>
        sql('INSERT INTO resident_onboardings(resident_id,organization_id,step) VALUES ($1,$2,1)', [
          other.resident,
          a.orgId,
        ]),
      (error: any) => error.code === '23503',
      'cross-tenant foreign keys fail',
    );

    // Staff can find the report through the existing resident-account panel, with the normal owner session.
    await sql('UPDATE users SET password_hash=$2 WHERE id=$1', [
      a.userId,
      await hashTestPassword(),
    ]);
    const ownerLogin = await api
      .post('/api/v1/auth/login')
      .set('Origin', OWNER_ORIGIN)
      .send({ email: `bill-${a.userId}@nook.test.invalid`, password: TEST_PASSWORD });
    assert.equal(ownerLogin.status, 200);
    const ownerCookie = cookies(ownerLogin);
    assert.equal((await api.get('/api/v1/me/onboarding').set('Cookie', ownerCookie)).status, 401);
    const accounts = await api
      .get('/api/v1/resident-accounts')
      .set('Cookie', ownerCookie)
      .query({ residentId: first.resident });
    assert.equal(accounts.status, 200);
    assert.equal(accounts.body.data.items[0].onboardingIssue.message, 'My email needs correcting.');
    assert.equal((await get('/resident-accounts')).status, 403);

    // Existing deposit configuration is not proof of a collected opening amount.
    const ownerCsrf = (await api.get('/api/v1/auth/csrf').set('Cookie', ownerCookie)).body.data
      .csrfToken;
    const configure = await api
      .put(`/api/v1/bookings/${first.booking}/deposit`)
      .set('Cookie', ownerCookie)
      .set('Origin', OWNER_ORIGIN)
      .set('X-CSRF-Token', ownerCsrf)
      .send({ requiredAmount: '10000.00' });
    assert.equal(configure.status, 200);
    const configured = (await get('/me/onboarding')).body.data;
    assert.equal(configured.finances.requiredDeposit, '10000.00');
    assert.equal(configured.finances.previouslyCollectedDeposit, null);
    const depositRead = (
      await api.get(`/api/v1/bookings/${first.booking}/deposit`).set('Cookie', ownerCookie)
    ).body;
    const depositId = (depositRead.data ?? depositRead).deposit.id;
    const opening = await api
      .post(`/api/v1/deposits/${depositId}/opening-balance`)
      .set('Cookie', ownerCookie)
      .set('Origin', OWNER_ORIGIN)
      .set('X-CSRF-Token', ownerCsrf)
      .set('Idempotency-Key', 'onboarding-fixture-' + randomUUID())
      .send({
        collectedAmount: '9000.00',
        heldBalance: '9000.00',
        effectiveDate: new Date().toISOString().slice(0, 10),
      });
    assert.equal(opening.status, 201);
    assert.equal(
      (await get('/me/onboarding')).body.data.finances.previouslyCollectedDeposit,
      '9000.00',
    );
    const month = new Date().toISOString().slice(0, 7),
      dueDate = new Date(Date.now() + 10 * 86400000).toISOString().slice(0, 10);
    const invoiced = await api
      .post('/api/v1/finance/invoices')
      .set('Cookie', ownerCookie)
      .set('Origin', OWNER_ORIGIN)
      .set('X-CSRF-Token', ownerCsrf)
      .send({ residentId: first.resident, bookingId: first.booking, month, dueDate });
    assert.equal(invoiced.status, 201);
    assert.equal(
      (await get('/me/onboarding')).body.data.finances.outstandingRent,
      null,
      'draft does not imply verified dues',
    );
    const issued = await api
      .post(`/api/v1/finance/invoices/${invoiced.body.id}/issue`)
      .set('Cookie', ownerCookie)
      .set('Origin', OWNER_ORIGIN)
      .set('X-CSRF-Token', ownerCsrf)
      .send({});
    assert.equal(issued.status, 201);
    const financial = (await get('/me/onboarding')).body.data.finances;
    assert.equal(financial.outstandingRent, '6500.50');
    assert.equal(financial.outstandingScope, 'ISSUED_INVOICES');
    assert.equal(financial.nextDueDate, dueDate);
    await sql(
      "UPDATE organizations SET suspended_at=now(), suspension_kind='COMMERCIAL', suspension_reason='Synthetic onboarding restriction check' WHERE id=$1",
      [a.orgId],
    );
    assert.equal(
      (await get('/me')).body.data.onboardingRequired,
      false,
      'suspended service preserves read-only dashboard',
    );
    assert.equal((await put(finish)).status, 403);
    assert.equal(
      sms.outbox.length,
      2,
      'only the two synthetic login requests reached the mock adapter',
    );
  } finally {
    await app.close();
  }
});
