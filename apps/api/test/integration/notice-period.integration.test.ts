/* eslint-disable @typescript-eslint/no-explicit-any -- supertest response bodies and pg rows are untyped */
import './helpers/preflight.js';
import assert from 'node:assert/strict';
import test from 'node:test';
import { randomUUID } from 'node:crypto';
import { NestFactory } from '@nestjs/core';
import request from 'supertest';
import { AppModule } from '../../src/app.module.js';
import { withMigratorClient } from './helpers/db.js';
import { requireTestDatabaseUrl } from './helpers/env.js';
import { TEST_PASSWORD, hashTestPassword } from './helpers/fixtures.js';

process.env.APP_ENV = 'test';
process.env.RESIDENT_WEB_ORIGIN = 'http://localhost:5174';
process.env.RESIDENT_OTP_SECRET = 'notice-test-secret-0123456789abcdef';
process.env.RESIDENT_SMS_PROVIDER = 'mock';
process.env.WEB_ORIGIN = 'http://localhost:5173';
requireTestDatabaseUrl();
const ORIGIN = 'http://localhost:5173';

type Cookies = { session: string; csrf: string; token: string };
interface Org {
  orgId: string;
  email: string;
  userId: string;
  propertyId: string;
  roomId: string;
  cookies: Cookies;
  membershipId: string;
}

let app: any;
let server: ReturnType<typeof request>;
let passwordHash: string;

async function login(email: string): Promise<Cookies> {
  const res = await server
    .post('/api/v1/auth/login')
    .set('Origin', ORIGIN)
    .send({ email, password: TEST_PASSWORD })
    .expect(200);
  const set = res.headers['set-cookie'] as unknown as string[];
  const session = set.find((c) => c.startsWith('nook_session='))!.split(';')[0]!;
  const csrf = set.find((c) => c.startsWith('nook_csrf='))!.split(';')[0]!;
  return { session, csrf, token: csrf.slice('nook_csrf='.length) };
}

const createdOrgs = new Set<string>();

async function newOrg(role: 'OWNER' | 'PROPERTY_MANAGER' = 'OWNER'): Promise<Org> {
  const orgId = randomUUID();
  createdOrgs.add(orgId);
  const userId = randomUUID();
  const membershipId = randomUUID();
  const propertyId = randomUUID();
  const floorId = randomUUID();
  const roomId = randomUUID();
  const email = `dep-${randomUUID()}@nook.test.invalid`;
  await withMigratorClient(async (c) => {
    await c.query('BEGIN');
    await c.query(`INSERT INTO organizations (id, name, updated_at) VALUES ($1, $2, now())`, [
      orgId,
      `Deposit Test Org ${orgId.slice(0, 8)}`,
    ]);
    await c.query(
      `INSERT INTO users (id, login_identifier, password_hash, display_name, updated_at) VALUES ($1,$2,$3,'Deposit Tester',now())`,
      [userId, email, passwordHash],
    );
    await c.query(
      `INSERT INTO memberships (id, organization_id, user_id, role, status) VALUES ($1,$2,$3,$4,'ACTIVE')`,
      [membershipId, orgId, userId, role],
    );
    await c.query(
      `INSERT INTO properties (id, organization_id, code, name, updated_at) VALUES ($1,$2,$3,'P',now())`,
      [propertyId, orgId, `P-${propertyId.slice(0, 8)}`],
    );
    await c.query(
      `INSERT INTO floors (id, organization_id, property_id, label, ordinal, updated_at) VALUES ($1,$2,$3,'F',0,now())`,
      [floorId, orgId, propertyId],
    );
    await c.query(
      `INSERT INTO rooms (id, organization_id, property_id, floor_id, label, updated_at) VALUES ($1,$2,$3,$4,'R',now())`,
      [roomId, orgId, propertyId, floorId],
    );
    await c.query('COMMIT');
  });
  return { orgId, email, userId, propertyId, roomId, cookies: await login(email), membershipId };
}

interface SeedOptions {
  price?: string;
  checkInAt?: Date;
  bookingStatus?: 'CONFIRMED' | 'CANCELLED';
  admissionStatus?: 'PENDING' | 'ADMITTED' | 'CANCELLED';
  withCheckIn?: boolean;
  checkedOutAt?: Date;
  bookingStart?: Date;
  bookingEnd?: Date;
  residentStatus?: 'ACTIVE' | 'INACTIVE' | 'ARCHIVED';
  name?: string;
}

async function seedResident(org: Org, opts: SeedOptions = {}) {
  const ids = {
    resident: randomUUID(),
    bed: randomUUID(),
    booking: randomUUID(),
    admission: randomUUID(),
    checkIn: randomUUID(),
  };
  const checkInAt = opts.checkInAt ?? new Date(Date.now() + 3 * 86_400_000);
  await withMigratorClient(async (c) => {
    await c.query('BEGIN');
    await c.query(
      `INSERT INTO residents (id, organization_id, first_name, last_name, status, updated_at) VALUES ($1,$2,$3,'Resident',$4,now())`,
      [
        ids.resident,
        org.orgId,
        opts.name ?? `Res${ids.resident.slice(0, 6)}`,
        opts.residentStatus ?? 'ACTIVE',
      ],
    );
    await c.query(
      `INSERT INTO beds (id, organization_id, property_id, room_id, label, updated_at) VALUES ($1,$2,$3,$4,$5,now())`,
      [ids.bed, org.orgId, org.propertyId, org.roomId, `B-${ids.bed.slice(0, 8)}`],
    );
    await c.query(
      `INSERT INTO bookings (id, organization_id, resident_id, bed_id, start_date, end_date, monthly_price, status, updated_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,now())`,
      [
        ids.booking,
        org.orgId,
        ids.resident,
        ids.bed,
        opts.bookingStart ?? checkInAt,
        opts.bookingEnd ?? new Date(checkInAt.getTime() + 365 * 86_400_000),
        opts.price ?? '5000.00',
        opts.bookingStatus ?? 'CONFIRMED',
      ],
    );
    await c.query(
      `INSERT INTO admissions (id, organization_id, booking_id, resident_id, bed_id, admission_date, status, updated_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,now())`,
      [
        ids.admission,
        org.orgId,
        ids.booking,
        ids.resident,
        ids.bed,
        checkInAt,
        opts.admissionStatus ?? 'ADMITTED',
      ],
    );
    if (opts.withCheckIn !== false) {
      await c.query(
        `INSERT INTO check_ins (id, organization_id, admission_id, resident_id, bed_id, booking_id, check_in_at, status, updated_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,now())`,
        [
          ids.checkIn,
          org.orgId,
          ids.admission,
          ids.resident,
          ids.bed,
          ids.booking,
          checkInAt,
          opts.checkedOutAt ? 'CHECKED_OUT' : 'ACTIVE',
        ],
      );
      if (opts.checkedOutAt) {
        await c.query(
          `INSERT INTO check_outs (id, organization_id, check_in_id, resident_id, bed_id, booking_id, check_out_at, updated_at)
           VALUES ($1,$2,$3,$4,$5,$6,$7,now())`,
          [
            randomUUID(),
            org.orgId,
            ids.checkIn,
            ids.resident,
            ids.bed,
            ids.booking,
            opts.checkedOutAt,
          ],
        );
      }
    }
    await c.query('COMMIT');
  });
  return ids;
}

function post(org: Org, path: string, body: unknown, headers: Record<string, string> = {}) {
  return server
    .post(`/api/v1${path}`)
    .set('Origin', ORIGIN)
    .set(headers)
    .set('Cookie', `${org.cookies.session}; ${org.cookies.csrf}`)
    .set('x-csrf-token', org.cookies.token)
    .send(body as object);
}

function get(org: Org, path: string) {
  return server.get(`/api/v1${path}`).set('Cookie', `${org.cookies.session}; ${org.cookies.csrf}`);
}

function put(org: Org, path: string, body: unknown, headers: Record<string, string> = {}) {
  return server
    .put(`/api/v1${path}`)
    .set('Origin', ORIGIN)
    .set(headers)
    .set('Cookie', `${org.cookies.session}; ${org.cookies.csrf}`)
    .set('x-csrf-token', org.cookies.token)
    .send(body as object);
}

test.before(async () => {
  passwordHash = await hashTestPassword();
  app = await NestFactory.create(AppModule, { abortOnError: true });
  app.setGlobalPrefix('api/v1');
  await app.init();
  await app.listen(0);
  server = request(`http://localhost:${app.getHttpServer().address().port}`);
});

test.after(async () => {
  await app.close();
});

const day = (n: number) =>
  new Date(Date.now() + 330 * 60000 + n * 86400000).toISOString().slice(0, 10);
const submit = (o: Org, b: string, n = 30) =>
  post(o, `/bookings/${b}/vacating-notice`, { intendedDepartureDate: day(n) });

test('notice: exactly 30 calendar days; no minimum stay and no money movement', async () => {
  const o = await newOrg(),
    b = await seedResident(o, { checkInAt: new Date(Date.now() - 60000) });
  const res = await submit(o, b.booking);
  assert.equal(res.status, 201, JSON.stringify(res.body));
  assert.equal(res.body.status, 'APPROVED');
  assert.equal(res.body.noticePeriodDays, 30);
  assert.equal(res.body.noticeCompletionDate, day(30));
  const dep = await get(o, `/bookings/${b.booking}/deposit`);
  assert.equal(dep.body.deposit, null);
  assert.equal((await submit(o, b.booking)).status, 409);
});
test('notice: short notice is recorded without automatic penalty; only owner may waive', async () => {
  const o = await newOrg(),
    b = await seedResident(o),
    r = await submit(o, b.booking, 2);
  assert.equal(r.status, 201);
  assert.equal(r.body.status, 'INSUFFICIENT_NOTICE');
  assert.equal(
    (await put(o, `/vacating-notices/${r.body.id}/waive`, { reason: 'Owner approval' })).status,
    200,
  );
  const manager = await newOrg('PROPERTY_MANAGER'),
    mb = await seedResident(manager),
    mr = await submit(manager, mb.booking, 1);
  assert.equal(
    (await put(manager, `/vacating-notices/${mr.body.id}/waive`, { reason: 'Not authorized' }))
      .status,
    400,
  );
});
test('notice: tenant isolation for reads, submissions and actions', async () => {
  const a = await newOrg(),
    b = await newOrg(),
    ab = await seedResident(a),
    r = await submit(a, ab.booking);
  assert.equal((await get(b, `/vacating-notices/${r.body.id}`)).status, 404);
  assert.equal((await submit(b, ab.booking)).status, 404);
  assert.equal(
    (await put(b, `/vacating-notices/${r.body.id}/waive`, { reason: 'Foreign notice' })).status,
    404,
  );
  assert.equal((await get(b, '/vacating-notices?search=Alice')).status, 200);
  assert.equal((await get(b, '/vacating-notices')).body.total, 0);
});
test('notice: invalid dates, future offline receipt, missing reason and CSRF are refused', async () => {
  const o = await newOrg(),
    b = await seedResident(o);
  for (const date of ['2026-02-30', 'invalid', day(0)])
    assert.equal(
      (await post(o, `/bookings/${b.booking}/vacating-notice`, { intendedDepartureDate: date }))
        .status,
      400,
    );
  assert.equal(
    (
      await post(o, `/bookings/${b.booking}/vacating-notice/offline`, {
        intendedDepartureDate: day(40),
        receivedAt: day(1),
        offlineReason: 'Received on paper',
      })
    ).status,
    400,
  );
  assert.equal(
    (
      await post(o, `/bookings/${b.booking}/vacating-notice/offline`, {
        intendedDepartureDate: day(40),
        receivedAt: day(-3),
      })
    ).status,
    400,
  );
  assert.equal(
    (
      await server
        .post(`/api/v1/bookings/${b.booking}/vacating-notice`)
        .set('Cookie', o.cookies.session)
        .set('Origin', ORIGIN)
        .send({ intendedDepartureDate: day(30) })
    ).status,
    403,
  );
});
test('notice: retrospective entry preserves receipt date; recording starts the 30-day clock', async () => {
  const o = await newOrg(),
    b = await seedResident(o);
  const r = await post(o, `/bookings/${b.booking}/vacating-notice/offline`, {
    intendedDepartureDate: day(30),
    receivedAt: day(-5),
    offlineReason: 'Paper received earlier',
  });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  assert.equal(r.body.noticeCompletionDate, day(30));
  assert.ok(r.body.receivedAt < r.body.submittedAt);
});
test('notice: authenticated resident can submit, modify, withdraw, and resubmit; origin and tenant are enforced', async () => {
  const o = await newOrg(),
    b = await seedResident(o),
    other = await seedResident(o);
  const phone = '+919' + String(Math.floor(Math.random() * 1e9)).padStart(9, '0');
  const created = await post(o, '/resident-accounts', { residentId: b.resident, phone });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  await server
    .post('/api/v1/resident-auth/otp/request')
    .set('Origin', 'http://localhost:5174')
    .send({ phone })
    .expect(200);
  const { SMS_PROVIDER } = await import('../../src/resident-auth/sms/sms.js');
  const code = app.get(SMS_PROVIDER).lastCodeFor(phone);
  const login = await server
    .post('/api/v1/resident-auth/otp/verify')
    .set('Origin', 'http://localhost:5174')
    .send({ phone, code })
    .expect(200);
  const cookies = (login.headers['set-cookie'] as unknown as string[])
    .map((c) => c.split(';')[0]!)
    .join('; ');
  const token = /nook_resident_csrf=([^;]+)/.exec(cookies)![1]!;
  const write = (
    method: 'post' | 'put',
    path: string,
    body: object,
    origin = 'http://localhost:5174',
  ) =>
    server[method]('/api/v1' + path)
      .set('Cookie', cookies)
      .set('Origin', origin)
      .set('x-csrf-token', token)
      .send(body);
  const read = await server.get('/api/v1/me/vacating-notices').set('Cookie', cookies).expect(200);
  assert.equal(read.body.data.bookings.length, 1);
  assert.equal(read.headers['cache-control'], 'no-store');
  assert.equal(
    (
      await write('post', `/me/vacating-notices/${other.booking}`, {
        intendedDepartureDate: day(30),
      })
    ).status,
    404,
  );
  assert.equal(
    (
      await write(
        'post',
        `/me/vacating-notices/${b.booking}`,
        { intendedDepartureDate: day(30) },
        ORIGIN,
      )
    ).status,
    403,
  );
  const r = await write('post', `/me/vacating-notices/${b.booking}`, {
    intendedDepartureDate: day(30),
  });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  const id = r.body.data.id;
  assert.equal(
    (
      await write('put', `/me/vacating-notices/${id}/modification`, {
        modifiedDepartureDate: day(40),
        reason: 'Travel date changed',
      })
    ).status,
    200,
  );
  const approved = await put(o, `/vacating-notices/${id}/modification/approve`, {});
  assert.equal(approved.status, 200);
  assert.equal(approved.body.noticeCompletionDate, day(30));
  assert.equal(
    (await write('put', `/me/vacating-notices/${id}/withdrawal`, { reason: 'Staying longer' }))
      .status,
    200,
  );
  assert.equal((await put(o, `/vacating-notices/${id}/withdrawal/approve`, {})).status, 200);
  assert.equal(
    (await write('post', `/me/vacating-notices/${b.booking}`, { intendedDepartureDate: day(35) }))
      .status,
    201,
  );
  assert.equal((await get(o, '/me/deposits')).status, 401);
});
test('notice: database keeps historical records, enforces 30 days, tenant and stay context', async () => {
  const o = await newOrg(),
    b = await seedResident(o),
    r = await submit(o, b.booking);
  await withMigratorClient(async (c) => {
    for (const sql of [
      'UPDATE vacating_notices SET notice_period_days=29 WHERE id=$1',
      "UPDATE vacating_notices SET submitted_at=submitted_at-interval '1 day' WHERE id=$1",
      'DELETE FROM vacating_notices WHERE id=$1',
    ]) {
      await assert.rejects(c.query(sql, [r.body.id]));
    }
  });
});
test('report: V1.1 reversal and historical opening balances reconcile without counting reversals as cash', async () => {
  const o = await newOrg(),
    b = await seedResident(o);
  const cfg = await put(o, `/bookings/${b.booking}/deposit`, { requiredAmount: '1000.00' });
  const id = cfg.body.id;
  const col = await post(
    o,
    `/deposits/${id}/collections`,
    { amount: '500', method: 'CASH' },
    { 'Idempotency-Key': randomUUID() },
  );
  assert.equal(col.status, 201);
  await post(
    o,
    `/deposits/${id}/reversals`,
    { transactionId: col.body.transaction.id, reason: 'Wrong entry', confirmNoMoneyMoved: true },
    { 'Idempotency-Key': randomUUID() },
  ).expect(201);
  await post(
    o,
    `/deposits/${id}/opening-balance`,
    { collectedAmount: '600', heldBalance: '600', effectiveDate: day(-1) },
    { 'Idempotency-Key': randomUUID() },
  ).expect(201);
  const report = await get(o, '/deposits');
  assert.equal(report.status, 200, JSON.stringify(report.body));
  assert.equal(report.body.totals.heldBalance, '600.00');
  assert.equal(report.body.movements.newCollections, '0.00');
  assert.equal(report.body.movements.openingBalances, '600.00');
  assert.equal(report.body.movements.reversalCount, 1);
  const other = await newOrg();
  assert.equal((await get(other, '/deposits')).body.total, 0);
});

test('notice: checkout rent agrees with finance after credits and payments', async () => {
  const o = await newOrg();
  const b = await seedResident(o, { checkInAt: new Date(Date.now() - 60000) });
  const draft = await post(o, '/finance/invoices', {
    residentId: b.resident,
    bookingId: b.booking,
    month: day(0).slice(0, 7),
  }).expect(201);
  const invoiceId = draft.body.id;
  await post(o, `/finance/invoices/${invoiceId}/issue`, { dueDate: day(10) }).expect(201);
  await post(o, `/finance/invoices/${invoiceId}/adjustments`, {
    amount: '-1000.00',
    reason: 'Agreed rent credit',
  }).expect(201);
  const credited = await get(o, `/bookings/${b.booking}/checkout-settlement`).expect(200);
  assert.equal(credited.body.outstandingRent, '4000.00', 'credit must count exactly once');
  await post(
    o,
    '/finance/payments',
    {
      invoiceId,
      amount: '1000.00',
      method: 'CASH',
      receivedAt: new Date().toISOString(),
    },
    { 'Idempotency-Key': randomUUID() },
  ).expect(201);
  const finance = await get(o, `/finance/invoices/${invoiceId}`).expect(200);
  const settlement = await get(o, `/bookings/${b.booking}/checkout-settlement`).expect(200);
  assert.equal(settlement.body.outstandingRent, '3000.00');
  assert.equal(settlement.body.outstandingRent, finance.body.balance);
});
