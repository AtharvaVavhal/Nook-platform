/* eslint-disable @typescript-eslint/no-explicit-any -- supertest response bodies and pg rows are untyped */
import './helpers/preflight.js';
import assert from 'node:assert/strict';
import test from 'node:test';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { NestFactory } from '@nestjs/core';
import request from 'supertest';
import { AppModule } from '../../src/app.module.js';
import { DepositService } from '../../src/finance/deposit.service.js';
import { assertFaultInjectionName, withMigratorClient, withRuntimeClient } from './helpers/db.js';
import { requireTestDatabaseUrl } from './helpers/env.js';
import { TEST_PASSWORD, hashTestPassword } from './helpers/fixtures.js';

process.env.APP_ENV = 'test';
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

async function configureDeposit(org: Org, bookingId: string, requiredAmount: string) {
  const key = `config-${randomUUID()}`;
  return put(org, `/bookings/${bookingId}/deposit`, { requiredAmount }, { 'Idempotency-Key': key });
}

async function readDeposit(org: Org, bookingId: string) {
  return get(org, `/bookings/${bookingId}/deposit`);
}

async function collectDeposit(
  org: Org,
  depositId: string,
  amount: string,
  reason: string,
  reference: string,
  key?: string,
) {
  return post(
    org,
    `/deposits/${depositId}/collections`,
    { amount, reason, reference, method: 'CASH' },
    { 'Idempotency-Key': key ?? `collect-${randomUUID()}` },
  );
}

async function deductDeposit(
  org: Org,
  depositId: string,
  amount: string,
  reason: string,
  reference: string,
  key?: string,
) {
  return post(
    org,
    `/deposits/${depositId}/deductions`,
    { amount, reason, reference },
    { 'Idempotency-Key': key ?? `deduct-${randomUUID()}` },
  );
}

async function refundDeposit(
  org: Org,
  depositId: string,
  amount: string,
  reason: string,
  reference: string,
  key?: string,
) {
  return post(
    org,
    `/deposits/${depositId}/refunds`,
    { amount, reason, reference, method: 'CASH' },
    { 'Idempotency-Key': key ?? `refund-${randomUUID()}` },
  );
}

async function getDepositSummary(org: Org, depositId: string) {
  // Read via booking to get deposit summary
  const bookingRes = await readDeposit(
    org,
    (await withMigratorClient(async (c) => {
      const r = await c.query(`SELECT booking_id FROM resident_deposits WHERE id = $1`, [
        depositId,
      ]);
      return r.rows[0]?.booking_id;
    }))!,
  );
  return bookingRes.body.deposit;
}

async function getTransactionCount(org: Org, depositId: string) {
  return withMigratorClient(async (c) => {
    const r = await c.query(
      `SELECT count(*) as cnt FROM deposit_transactions WHERE deposit_id = $1 AND organization_id = $2`,
      [depositId, org.orgId],
    );
    return Number(r.rows[0].cnt);
  });
}

async function getTransactionSums(org: Org, depositId: string) {
  return withMigratorClient(async (c) => {
    const r = await c.query(
      `
      SELECT 
        COALESCE(SUM(amount) FILTER (WHERE type = 'COLLECTION'), 0)::numeric(12,2)::text as collections,
        COALESCE(SUM(amount) FILTER (WHERE type = 'DEDUCTION'), 0)::numeric(12,2)::text as deductions,
        COALESCE(SUM(amount) FILTER (WHERE type = 'REFUND'), 0)::numeric(12,2)::text as refunds
      FROM deposit_transactions WHERE deposit_id = $1 AND organization_id = $2
    `,
      [depositId, org.orgId],
    );
    return {
      collections: r.rows[0].collections as string,
      deductions: r.rows[0].deductions as string,
      refunds: r.rows[0].refunds as string,
    };
  });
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

// ============================================================
// COLLECTION TESTS
// ============================================================

test('deposit: full collection succeeds', async () => {
  const org = await newOrg();
  const ids = await seedResident(org);
  const config = await configureDeposit(org, ids.booking, '1000.00');
  assert.ok(config.status === 200 || config.status === 201);
  const depositId = config.body.id;

  const res = await collectDeposit(org, depositId, '1000.00', 'Initial deposit', 'REF-001');
  assert.equal(res.status, 201);
  assert.equal(res.body.idempotentReplay, false);

  const summary = await getDepositSummary(org, depositId);
  assert.equal(summary.collectedAmount, '1000.00');
  assert.equal(summary.heldBalance, '1000.00');
  assert.equal(summary.outstandingCollection, '0.00');
});

test('deposit: partial collection succeeds', async () => {
  const org = await newOrg();
  const ids = await seedResident(org);
  const config = await configureDeposit(org, ids.booking, '1000.00');
  const depositId = config.body.id;

  const res = await collectDeposit(org, depositId, '300.00', 'Partial deposit', 'REF-002');
  assert.equal(res.status, 201);

  const summary = await getDepositSummary(org, depositId);
  assert.equal(summary.collectedAmount, '300.00');
  assert.equal(summary.heldBalance, '300.00');
  assert.equal(summary.outstandingCollection, '700.00');
});

test('deposit: collection exceeding requirement rejected', async () => {
  const org = await newOrg();
  const ids = await seedResident(org);
  const config = await configureDeposit(org, ids.booking, '1000.00');
  const depositId = config.body.id;

  await collectDeposit(org, depositId, '600.00', 'First', 'REF-003');
  const res = await collectDeposit(org, depositId, '500.00', 'Second', 'REF-004');
  assert.equal(res.status, 400);
  assert.match(res.body.message, /outstanding/);
});

test('deposit: collection after deduction rejected', async () => {
  const org = await newOrg();
  const ids = await seedResident(org);
  const config = await configureDeposit(org, ids.booking, '1000.00');
  const depositId = config.body.id;

  await collectDeposit(org, depositId, '1000.00', 'Full', 'REF-005');
  await deductDeposit(org, depositId, '200.00', 'Damage', 'DED-001');
  const res = await collectDeposit(org, depositId, '100.00', 'Attempt', 'REF-006');
  assert.equal(res.status, 400);
  assert.match(res.body.message, /prohibited/);
});

test('deposit: collection after refund rejected', async () => {
  const org = await newOrg();
  const ids = await seedResident(org);
  const config = await configureDeposit(org, ids.booking, '1000.00');
  const depositId = config.body.id;

  await collectDeposit(org, depositId, '1000.00', 'Full', 'REF-007');
  await refundDeposit(org, depositId, '200.00', 'Partial refund', 'REF-008');
  const res = await collectDeposit(org, depositId, '100.00', 'Attempt', 'REF-009');
  assert.equal(res.status, 400);
  assert.match(res.body.message, /prohibited/);
});

test('deposit: duplicate collection request with same idempotency key returns original', async () => {
  const org = await newOrg();
  const ids = await seedResident(org);
  const config = await configureDeposit(org, ids.booking, '1000.00');
  const depositId = config.body.id;
  const key = `idem-collect-${randomUUID()}`;

  const res1 = await collectDeposit(org, depositId, '500.00', 'First', 'REF-010', key);
  assert.equal(res1.status, 201);
  assert.equal(res1.body.idempotentReplay, false);

  const res2 = await collectDeposit(org, depositId, '500.00', 'First', 'REF-010', key);
  assert.equal(res2.status, 201);
  assert.equal(res2.body.idempotentReplay, true);
  assert.equal(res2.body.transaction.id, res1.body.transaction.id);

  const count = await getTransactionCount(org, depositId);
  assert.equal(count, 1);
});

test('deposit: invalid amount rejected', async () => {
  const org = await newOrg();
  const ids = await seedResident(org);
  const config = await configureDeposit(org, ids.booking, '1000.00');
  const depositId = config.body.id;

  for (const bad of ['0', '-100', '100.005', 'abc']) {
    const res = await collectDeposit(org, depositId, bad, 'Test', 'REF');
    assert.equal(res.status, 400);
  }
});

// ============================================================
// DEDUCTION TESTS
// ============================================================

test('deposit: full deduction succeeds', async () => {
  const org = await newOrg();
  const ids = await seedResident(org);
  const config = await configureDeposit(org, ids.booking, '1000.00');
  const depositId = config.body.id;

  await collectDeposit(org, depositId, '1000.00', 'Full', 'REF-011');
  const res = await deductDeposit(org, depositId, '1000.00', 'Full damage', 'DED-002');
  assert.equal(res.status, 201);

  const summary = await getDepositSummary(org, depositId);
  assert.equal(summary.deductedAmount, '1000.00');
  assert.equal(summary.heldBalance, '0.00');
});

test('deposit: partial deduction succeeds', async () => {
  const org = await newOrg();
  const ids = await seedResident(org);
  const config = await configureDeposit(org, ids.booking, '1000.00');
  const depositId = config.body.id;

  await collectDeposit(org, depositId, '1000.00', 'Full', 'REF-012');
  const res = await deductDeposit(org, depositId, '300.00', 'Partial damage', 'DED-003');
  assert.equal(res.status, 201);

  const summary = await getDepositSummary(org, depositId);
  assert.equal(summary.deductedAmount, '300.00');
  assert.equal(summary.heldBalance, '700.00');
});

test('deposit: deduction exceeding held balance rejected', async () => {
  const org = await newOrg();
  const ids = await seedResident(org);
  const config = await configureDeposit(org, ids.booking, '1000.00');
  const depositId = config.body.id;

  await collectDeposit(org, depositId, '500.00', 'Partial', 'REF-013');
  const res = await deductDeposit(org, depositId, '600.00', 'Too much', 'DED-004');
  assert.equal(res.status, 400);
  assert.match(res.body.message, /exceeds/);
});

test('deposit: deduction with missing reason rejected', async () => {
  const org = await newOrg();
  const ids = await seedResident(org);
  const config = await configureDeposit(org, ids.booking, '1000.00');
  const depositId = config.body.id;

  await collectDeposit(org, depositId, '1000.00', 'Full', 'REF-014');
  const res = await post(
    org,
    `/deposits/${depositId}/deductions`,
    { amount: '100.00', reference: 'DED-005' },
    { 'Idempotency-Key': `deduct-${randomUUID()}` },
  );
  assert.equal(res.status, 400);
  assert.match(res.body.message, /reason/);
});

test('deposit: deduction with whitespace-only reason rejected', async () => {
  const org = await newOrg();
  const ids = await seedResident(org);
  const config = await configureDeposit(org, ids.booking, '1000.00');
  const depositId = config.body.id;

  await collectDeposit(org, depositId, '1000.00', 'Full', 'REF-015');
  const res = await post(
    org,
    `/deposits/${depositId}/deductions`,
    { amount: '100.00', reason: '   ', reference: 'DED-006' },
    { 'Idempotency-Key': `deduct-${randomUUID()}` },
  );
  assert.equal(res.status, 400);
  assert.match(res.body.message, /3–500/);
});

test('deposit: PROPERTY_MANAGER can record deduction', async () => {
  const org = await newOrg('PROPERTY_MANAGER');
  const ids = await seedResident(org);
  const config = await configureDeposit(org, ids.booking, '1000.00');
  const depositId = config.body.id;

  await collectDeposit(org, depositId, '1000.00', 'Full', 'REF-016');
  const res = await deductDeposit(org, depositId, '200.00', 'Damage by PM', 'DED-007');
  assert.equal(res.status, 201);
});

test('deposit: unauthorized actor rejected', async () => {
  const org = await newOrg('OWNER');
  const ids = await seedResident(org);
  const config = await configureDeposit(org, ids.booking, '1000.00');
  const depositId = config.body.id;

  await collectDeposit(org, depositId, '1000.00', 'Full', 'REF-017');

  // Create another org and try to access this deposit
  const org2 = await newOrg('OWNER');
  const res = await deductDeposit(org2, depositId, '100.00', 'Unauthorized', 'DED-008');
  assert.equal(res.status, 404); // Cross-org deposit not found
});

// ============================================================
// REFUND TESTS
// ============================================================

test('deposit: full refund succeeds', async () => {
  const org = await newOrg();
  const ids = await seedResident(org);
  const config = await configureDeposit(org, ids.booking, '1000.00');
  const depositId = config.body.id;

  await collectDeposit(org, depositId, '1000.00', 'Full', 'REF-018');
  const res = await refundDeposit(org, depositId, '1000.00', 'Full refund', 'REF-019');
  assert.equal(res.status, 201);

  const summary = await getDepositSummary(org, depositId);
  assert.equal(summary.refundedAmount, '1000.00');
  assert.equal(summary.heldBalance, '0.00');
});

test('deposit: partial refund succeeds', async () => {
  const org = await newOrg();
  const ids = await seedResident(org);
  const config = await configureDeposit(org, ids.booking, '1000.00');
  const depositId = config.body.id;

  await collectDeposit(org, depositId, '1000.00', 'Full', 'REF-020');
  const res = await refundDeposit(org, depositId, '300.00', 'Partial refund', 'REF-021');
  assert.equal(res.status, 201);

  const summary = await getDepositSummary(org, depositId);
  assert.equal(summary.refundedAmount, '300.00');
  assert.equal(summary.heldBalance, '700.00');
});

test('deposit: refund exceeding held balance rejected', async () => {
  const org = await newOrg();
  const ids = await seedResident(org);
  const config = await configureDeposit(org, ids.booking, '1000.00');
  const depositId = config.body.id;

  await collectDeposit(org, depositId, '500.00', 'Partial', 'REF-022');
  const res = await refundDeposit(org, depositId, '600.00', 'Too much', 'REF-023');
  assert.equal(res.status, 400);
  assert.match(res.body.message, /exceeds/);
});

test('deposit: refund with missing reason rejected', async () => {
  const org = await newOrg();
  const ids = await seedResident(org);
  const config = await configureDeposit(org, ids.booking, '1000.00');
  const depositId = config.body.id;

  await collectDeposit(org, depositId, '1000.00', 'Full', 'REF-024');
  const res = await post(
    org,
    `/deposits/${depositId}/refunds`,
    { amount: '100.00', reference: 'REF-025' },
    { 'Idempotency-Key': `refund-${randomUUID()}` },
  );
  assert.equal(res.status, 400);
  assert.match(res.body.message, /reason/);
});

test('deposit: PROPERTY_MANAGER cannot record refund', async () => {
  const org = await newOrg('PROPERTY_MANAGER');
  const ids = await seedResident(org);
  const config = await configureDeposit(org, ids.booking, '1000.00');
  const depositId = config.body.id;

  await collectDeposit(org, depositId, '1000.00', 'Full', 'REF-026');
  const res = await refundDeposit(org, depositId, '200.00', 'Attempt', 'REF-027');
  assert.equal(res.status, 403);
});

test('deposit: OWNER can record refund', async () => {
  const org = await newOrg('OWNER');
  const ids = await seedResident(org);
  const config = await configureDeposit(org, ids.booking, '1000.00');
  const depositId = config.body.id;

  await collectDeposit(org, depositId, '1000.00', 'Full', 'REF-028');
  const res = await refundDeposit(org, depositId, '200.00', 'Owner refund', 'REF-029');
  assert.equal(res.status, 201);
});

// ============================================================
// IDEMPOTENCY TESTS
// ============================================================

test('deposit: same key same payload returns original', async () => {
  const org = await newOrg();
  const ids = await seedResident(org);
  const config = await configureDeposit(org, ids.booking, '1000.00');
  const depositId = config.body.id;
  const key = `idem-full-${randomUUID()}`;

  await collectDeposit(org, depositId, '500.00', 'Test', 'REF', key);
  const res = await collectDeposit(org, depositId, '500.00', 'Test', 'REF', key);
  assert.equal(res.body.idempotentReplay, true);
});

test('deposit: same key changed amount returns conflict', async () => {
  const org = await newOrg();
  const ids = await seedResident(org);
  const config = await configureDeposit(org, ids.booking, '1000.00');
  const depositId = config.body.id;
  const key = `idem-change-amt-${randomUUID()}`;

  await collectDeposit(org, depositId, '300.00', 'Test', 'REF', key);
  const res = await collectDeposit(org, depositId, '400.00', 'Test', 'REF', key);
  assert.equal(res.status, 409);
});

test('deposit: same key changed reason returns conflict', async () => {
  const org = await newOrg();
  const ids = await seedResident(org);
  const config = await configureDeposit(org, ids.booking, '1000.00');
  const depositId = config.body.id;
  const key = `idem-change-reason-${randomUUID()}`;

  await collectDeposit(org, depositId, '300.00', 'Reason A', 'REF', key);
  const res = await collectDeposit(org, depositId, '300.00', 'Reason B', 'REF', key);
  assert.equal(res.status, 409);
});

test('deposit: same key changed reference returns conflict', async () => {
  const org = await newOrg();
  const ids = await seedResident(org);
  const config = await configureDeposit(org, ids.booking, '1000.00');
  const depositId = config.body.id;
  const key = `idem-change-ref-${randomUUID()}`;

  await collectDeposit(org, depositId, '300.00', 'Test', 'REF-A', key);
  const res = await collectDeposit(org, depositId, '300.00', 'Test', 'REF-B', key);
  assert.equal(res.status, 409);
});

test('deposit: same key changed actor returns conflict', async () => {
  const org = await newOrg();
  const ids = await seedResident(org);
  const config = await configureDeposit(org, ids.booking, '1000.00');
  const depositId = config.body.id;
  const key = `idem-change-actor-${randomUUID()}`;

  await collectDeposit(org, depositId, '300.00', 'Test', 'REF', key);

  // Different actor (different org) using same key
  const org2 = await newOrg();
  const res = await collectDeposit(org2, depositId, '300.00', 'Test', 'REF', key);
  assert.equal(res.status, 404); // Cross-org deposit not found
});

test('deposit: concurrent same-key requests create one transaction', async () => {
  const org = await newOrg();
  const ids = await seedResident(org);
  const config = await configureDeposit(org, ids.booking, '1000.00');
  const depositId = config.body.id;
  const key = `concurrent-${randomUUID()}`;

  const results = await Promise.all([
    collectDeposit(org, depositId, '300.00', 'Test', 'REF', key),
    collectDeposit(org, depositId, '300.00', 'Test', 'REF', key),
    collectDeposit(org, depositId, '300.00', 'Test', 'REF', key),
  ]);

  // All should return 201 (1 NEW + 2 REPLAY)
  const allOk = results.every((r) => r.status === 201);
  assert.ok(allOk);

  const newCount = results.filter((r) => r.body.idempotentReplay === false).length;
  const replayCount = results.filter((r) => r.body.idempotentReplay === true).length;
  assert.equal(newCount, 1);
  assert.equal(replayCount, 2);

  // All should return the same transaction ID
  const txIds = results.map((r) => r.body.transaction.id);
  assert.ok(txIds.every((id) => id === txIds[0]));

  const count = await getTransactionCount(org, depositId);
  assert.equal(count, 1);
});

test('deposit: different keys create separate transactions subject to balance', async () => {
  const org = await newOrg();
  const ids = await seedResident(org);
  const config = await configureDeposit(org, ids.booking, '1000.00');
  const depositId = config.body.id;

  const res1 = await collectDeposit(org, depositId, '400.00', 'First', 'REF-1');
  const res2 = await collectDeposit(org, depositId, '400.00', 'Second', 'REF-2');
  assert.equal(res1.status, 201);
  assert.equal(res2.status, 201);

  const summary = await getDepositSummary(org, depositId);
  assert.equal(summary.collectedAmount, '800.00');
});

test('deposit: rolled-back operation retry succeeds', async (t) => {
  const org = await newOrg();
  const ids = await seedResident(org);
  const config = await configureDeposit(org, ids.booking, '1000.00');
  assert.ok(config.status === 200 || config.status === 201);
  const depositId = config.body.id;
  const key = `rollback-retry-${randomUUID()}`;

  const triggerName = `fin_test_rollback_${randomUUID().replace(/-/g, '').slice(0, 10)}`;
  const functionName = `fin_test_rollbackfn_${randomUUID().replace(/-/g, '').slice(0, 10)}`;
  assertFaultInjectionName(triggerName);
  assertFaultInjectionName(functionName);
  const marker = `ROLLBACK_TEST_${randomUUID().replace(/-/g, '')}`;
  const summaryBefore = await getDepositSummary(org, depositId);
  const persistedState = () =>
    withMigratorClient(async (c) => ({
      deposit: (
        await c.query('SELECT * FROM resident_deposits WHERE id = $1 AND organization_id = $2', [
          depositId,
          org.orgId,
        ])
      ).rows,
      transactions: (
        await c.query('SELECT * FROM deposit_transactions WHERE organization_id = $1', [org.orgId])
      ).rows,
      audit: (
        await c.query('SELECT * FROM audit_events WHERE organization_id = $1 ORDER BY id', [
          org.orgId,
        ])
      ).rows,
    }));
  const stateBefore = await persistedState();
  assert.equal(stateBefore.transactions.length, 0);
  // A call-through spy observes the real database error before the HTTP filter sanitizes it.
  // The test context restores the original method even if an assertion fails.
  const record = t.mock.method(app.get(DepositService) as DepositService, 'record');

  try {
    await withMigratorClient(async (c) => {
      await c.query(`
      CREATE FUNCTION public.${functionName}() RETURNS trigger AS $$
      BEGIN
        IF NEW.action = 'finance.deposit.collection.recorded'
           AND NEW.metadata->>'reference' = TG_ARGV[0]
           AND NEW.target_id = TG_ARGV[1] THEN
          -- Both financial writes must be visible inside this transaction before it fails.
          IF NOT EXISTS (
            SELECT 1 FROM public.deposit_transactions dt
            JOIN public.resident_deposits d ON d.id = dt.deposit_id
            WHERE dt.id = (NEW.metadata->>'transactionId')::uuid
              AND dt.organization_id = NEW.organization_id
              AND dt.deposit_id = TG_ARGV[1]::uuid
              AND dt.reference = TG_ARGV[0] AND dt.amount = 500.00
              AND d.collected_amount = 500.00
          ) THEN
            RAISE EXCEPTION 'TEST_ROLLBACK_WRITES_MISSING';
          END IF;
          RAISE EXCEPTION 'TEST_ROLLBACK_INJECTION:%', TG_ARGV[0] USING ERRCODE = 'P0001';
        END IF;
        RETURN NEW;
      END;
      $$ LANGUAGE plpgsql;
    `);
      // DDL cannot bind query parameters here; quote the generated trigger arguments as SQL literals.
      await c.query(`
      CREATE TRIGGER ${triggerName}
      AFTER INSERT ON public.audit_events
      FOR EACH ROW EXECUTE FUNCTION public.${functionName}(${c.escapeLiteral(marker)}, ${c.escapeLiteral(depositId)})
    `);
    });

    const res = await collectDeposit(org, depositId, '500.00', 'Rollback test', marker, key);
    assert.equal(res.status, 500);
    assert.equal(res.body.message, 'Internal server error');
    assert.equal(record.mock.callCount(), 1);
    await assert.rejects(
      record.mock.calls[0]!.result!,
      new RegExp(`TEST_ROLLBACK_INJECTION:${marker}`),
    );

    assert.deepEqual(await persistedState(), stateBefore, 'all database writes rolled back');

    let count = await getTransactionCount(org, depositId);
    assert.equal(count, 0);

    const summaryAfterFailure = await getDepositSummary(org, depositId);
    assert.deepEqual(summaryAfterFailure, summaryBefore, 'the complete summary is unchanged');
    assert.equal(summaryAfterFailure.collectedAmount, '0.00');
    assert.equal(summaryAfterFailure.heldBalance, '0.00');
    assert.equal(summaryAfterFailure.outstandingCollection, '1000.00');
    t.diagnostic(
      'Rollback verified after transaction insert and summary update: zero transactions; deposit and audit rows unchanged.',
    );

    // Remove the fault so the exact same request (including its key and payload) can succeed.
    await withMigratorClient((c) => c.query(`DROP TRIGGER ${triggerName} ON public.audit_events`));
    const retryRes = await collectDeposit(org, depositId, '500.00', 'Rollback test', marker, key);
    assert.equal(retryRes.status, 201);
    assert.equal(retryRes.body.idempotentReplay, false);

    count = await getTransactionCount(org, depositId);
    assert.equal(count, 1);

    const summaryAfterRetry = await getDepositSummary(org, depositId);
    assert.equal(summaryAfterRetry.collectedAmount, '500.00');
    assert.equal(summaryAfterRetry.heldBalance, '500.00');
    assert.equal(summaryAfterRetry.outstandingCollection, '500.00');

    const thirdRes = await collectDeposit(org, depositId, '500.00', 'Rollback test', marker, key);
    assert.equal(thirdRes.status, 201);
    assert.equal(thirdRes.body.idempotentReplay, true);
    assert.equal(thirdRes.body.transaction.id, retryRes.body.transaction.id);

    count = await getTransactionCount(org, depositId);
    assert.equal(count, 1);
    assert.deepEqual(await getDepositSummary(org, depositId), summaryAfterRetry);
    const finalState = await persistedState();
    assert.equal(finalState.transactions[0].idempotency_key, key);
    assert.equal(finalState.transactions[0].id, retryRes.body.transaction.id);
    assert.equal(finalState.audit.length, stateBefore.audit.length + 1);
    t.diagnostic(
      'Identical-key retry: 201, new transaction; replay: 201, same transaction ID; exactly one transaction and collection audit event.',
    );
  } finally {
    await withMigratorClient(async (c) => {
      try {
        await c.query(`DROP TRIGGER IF EXISTS ${triggerName} ON public.audit_events`);
      } finally {
        await c.query(`DROP FUNCTION IF EXISTS public.${functionName}()`);
      }
    });
  }
});

// ============================================================
// TENANT ISOLATION TESTS
// ============================================================

test('deposit: org A cannot read org B deposit', async () => {
  const orgA = await newOrg();
  const orgB = await newOrg();
  const ids = await seedResident(orgA);
  await configureDeposit(orgA, ids.booking, '1000.00');

  const res = await readDeposit(orgB, ids.booking);
  assert.equal(res.status, 404);
});

test('deposit: org A cannot record transaction on org B deposit', async () => {
  const orgA = await newOrg();
  const orgB = await newOrg();
  const ids = await seedResident(orgA);
  const config = await configureDeposit(orgA, ids.booking, '1000.00');
  const depositId = config.body.id;

  await collectDeposit(orgA, depositId, '500.00', 'Test', 'REF');
  const res = await collectDeposit(orgB, depositId, '100.00', 'Cross-org', 'REF');
  assert.equal(res.status, 404);
});

test('deposit: cross-org booking reference rejected', async () => {
  const orgA = await newOrg();
  const orgB = await newOrg();
  const ids = await seedResident(orgA);

  const res = await configureDeposit(orgB, ids.booking, '1000.00');
  assert.equal(res.status, 404);
});

test('deposit: cross-org membership rejected', async () => {
  const orgA = await newOrg();
  const orgB = await newOrg();
  const ids = await seedResident(orgA);
  const config = await configureDeposit(orgA, ids.booking, '1000.00');
  const depositId = config.body.id;

  await collectDeposit(orgA, depositId, '500.00', 'Test', 'REF');
  // orgB's user is not a member of orgA, so the membership FK will fail
  const res = await collectDeposit(orgB, depositId, '100.00', 'Cross-org', 'REF');
  assert.equal(res.status, 404);
});

test('deposit: inactive membership rejected', async () => {
  const org = await newOrg();
  const ids = await seedResident(org);
  const config = await configureDeposit(org, ids.booking, '1000.00');
  const depositId = config.body.id;

  await collectDeposit(org, depositId, '500.00', 'Test', 'REF');

  // Revoke membership
  await withMigratorClient(async (c) => {
    await c.query(
      `UPDATE memberships SET status = 'REVOKED' WHERE organization_id = $1 AND user_id = $2`,
      [org.orgId, org.userId],
    );
  });

  const res = await collectDeposit(org, depositId, '100.00', 'After revoke', 'REF');
  // A revoked membership ends the session, so the request fails closed as 401 (403/404 are also acceptable refusals).
  assert.ok([401, 403, 404].includes(res.status), `unexpected status ${res.status}`);
  // Whatever the status, nothing may have been written after the revocation: only the first collection exists.
  assert.equal(await getTransactionCount(org, depositId), 1);
});

test('deposit: composite FK rejects invalid tenant relationship', async () => {
  const orgA = await newOrg();
  const orgB = await newOrg();
  const ids = await seedResident(orgA);
  const config = await configureDeposit(orgA, ids.booking, '1000.00');
  const depositId = config.body.id;

  await collectDeposit(orgA, depositId, '500.00', 'Test', 'REF');

  // Try to insert a transaction directly with wrong org_id
  await assert.rejects(
    withMigratorClient(async (c) => {
      await c.query(
        `
        INSERT INTO deposit_transactions (organization_id, deposit_id, type, amount, reason, performed_by, idempotency_key, request_hash)
        VALUES ($1, $2, 'DEDUCTION', 100, 'Test', $3, 'direct-insert-key', $4)
      `,
        [orgB.orgId, depositId, orgB.userId, '0'.repeat(64)],
      );
    }),
    /foreign key|violates foreign key constraint/,
  );
});

// ============================================================
// IMMUTABILITY TESTS
// ============================================================

test('deposit: UPDATE on transaction rejected', async () => {
  const org = await newOrg();
  const ids = await seedResident(org);
  const config = await configureDeposit(org, ids.booking, '1000.00');
  const depositId = config.body.id;

  await collectDeposit(org, depositId, '500.00', 'Test', 'REF');

  const txId = await withMigratorClient(async (c) => {
    const r = await c.query(`SELECT id FROM deposit_transactions WHERE deposit_id = $1`, [
      depositId,
    ]);
    return r.rows[0].id;
  });

  // Layer 1: the runtime role holds no UPDATE privilege at all.
  await assert.rejects(
    withRuntimeClient(async (c) => {
      await c.query(`UPDATE deposit_transactions SET reason = 'tampered' WHERE id = $1`, [txId]);
    }),
    /permission denied|23001|append-only/,
  );
  // Layer 2: the append-only trigger stops even the table owner, so the protection does not rest on grants alone.
  await assert.rejects(
    withMigratorClient(async (c) => {
      await c.query(`UPDATE deposit_transactions SET reason = 'tampered' WHERE id = $1`, [txId]);
    }),
    /23001|append-only/,
  );
  const [row] = await withMigratorClient(
    async (c) =>
      (await c.query(`SELECT reason FROM deposit_transactions WHERE id = $1`, [txId])).rows,
  );
  assert.equal(row.reason, 'Test');
});

test('deposit: DELETE on transaction rejected', async () => {
  const org = await newOrg();
  const ids = await seedResident(org);
  const config = await configureDeposit(org, ids.booking, '1000.00');
  const depositId = config.body.id;

  await collectDeposit(org, depositId, '500.00', 'Test', 'REF');

  const txId = await withMigratorClient(async (c) => {
    const r = await c.query(`SELECT id FROM deposit_transactions WHERE deposit_id = $1`, [
      depositId,
    ]);
    return r.rows[0].id;
  });

  await assert.rejects(
    withRuntimeClient(async (c) => {
      await c.query(`DELETE FROM deposit_transactions WHERE id = $1`, [txId]);
    }),
    /23001|append-only|permission denied/,
  );
  // The append-only trigger also stops the table owner.
  await assert.rejects(
    withMigratorClient(async (c) => {
      await c.query(`DELETE FROM deposit_transactions WHERE id = $1`, [txId]);
    }),
    /23001|append-only/,
  );
  assert.equal(await getTransactionCount(org, depositId), 1);
});

test('deposit: TRUNCATE is blocked by a statement-level BEFORE trigger and the runtime role lacks the privilege (inspected, never executed)', async () => {
  // The suite never executes TRUNCATE (see integration-connection-paths.test.ts). The protection is proven from the catalog instead.
  const triggers = await withMigratorClient(
    async (c) =>
      (
        await c.query(`
          SELECT t.tgname, (t.tgtype & 1) = 0 AS statement_level, (t.tgtype & 2) = 2 AS before_event,
                 (t.tgtype & 32) = 32 AS on_truncate, (t.tgtype & 8) = 8 AS on_delete, (t.tgtype & 16) = 16 AS on_update,
                 t.tgenabled, p.proname
            FROM pg_trigger t JOIN pg_proc p ON p.oid = t.tgfoid
           WHERE t.tgrelid = 'public.deposit_transactions'::regclass AND NOT t.tgisinternal
           ORDER BY t.tgname`)
      ).rows,
  );
  const noTruncate = triggers.find((t) => t.tgname === 'deposit_transactions_no_truncate');
  assert.ok(noTruncate, 'the no-truncate trigger exists');
  assert.equal(noTruncate.statement_level, true);
  assert.equal(noTruncate.before_event, true);
  assert.equal(noTruncate.on_truncate, true);
  assert.equal(noTruncate.tgenabled, 'O', 'the trigger is enabled');
  assert.equal(noTruncate.proname, 'deposit_transactions_forbid_change');
  const immutable = triggers.find((t) => t.tgname === 'deposit_transactions_immutable');
  assert.ok(immutable, 'the update/delete trigger exists');
  assert.equal(immutable.before_event, true);
  assert.equal(immutable.on_update, true);
  assert.equal(immutable.on_delete, true);
  assert.equal(immutable.tgenabled, 'O');
  const privs = await withRuntimeClient(
    async (c) =>
      (
        await c.query(
          `SELECT has_table_privilege(current_user, 'public.deposit_transactions', 'TRUNCATE') AS can_truncate`,
        )
      ).rows[0],
  );
  assert.equal(privs.can_truncate, false);
});

test('deposit: runtime role cannot bypass immutability', async () => {
  // Verify runtime role doesn't have TRUNCATE/DELETE on deposit_transactions
  const privs = await withRuntimeClient(async (c) => {
    const r = await c.query(`
      SELECT has_table_privilege(current_user, 'public.deposit_transactions', 'DELETE') as can_delete,
             has_table_privilege(current_user, 'public.deposit_transactions', 'TRUNCATE') as can_truncate
    `);
    return r.rows[0];
  });
  assert.equal(privs.can_delete, false);
  assert.equal(privs.can_truncate, false);
});

// ============================================================
// TRANSACTION ROLLBACK TESTS
// ============================================================

test('deposit: failed transaction rolls back summary', async () => {
  const org = await newOrg();
  const ids = await seedResident(org);
  const config = await configureDeposit(org, ids.booking, '1000.00');
  const depositId = config.body.id;

  // Force a failure by trying to collect more than allowed
  const res = await collectDeposit(org, depositId, '1500.00', 'Too much', 'REF');
  assert.equal(res.status, 400);

  const summary = await getDepositSummary(org, depositId);
  assert.equal(summary.collectedAmount, '0.00');

  const count = await getTransactionCount(org, depositId);
  assert.equal(count, 0);
});

// ============================================================
// LEDGER-SUMMARY CONSISTENCY TESTS
// ============================================================

test('deposit: ledger matches summary after collection', async () => {
  const org = await newOrg();
  const ids = await seedResident(org);
  const config = await configureDeposit(org, ids.booking, '1000.00');
  const depositId = config.body.id;

  await collectDeposit(org, depositId, '400.00', 'Test', 'REF');

  const summary = await getDepositSummary(org, depositId);
  const sums = await getTransactionSums(org, depositId);

  assert.equal(summary.collectedAmount, sums.collections);
  assert.equal(summary.deductedAmount, sums.deductions);
  assert.equal(summary.refundedAmount, sums.refunds);
});

test('deposit: ledger matches summary after deduction', async () => {
  const org = await newOrg();
  const ids = await seedResident(org);
  const config = await configureDeposit(org, ids.booking, '1000.00');
  const depositId = config.body.id;

  await collectDeposit(org, depositId, '1000.00', 'Full', 'REF');
  await deductDeposit(org, depositId, '300.00', 'Damage', 'DED');

  const summary = await getDepositSummary(org, depositId);
  const sums = await getTransactionSums(org, depositId);

  assert.equal(summary.collectedAmount, sums.collections);
  assert.equal(summary.deductedAmount, sums.deductions);
  assert.equal(summary.refundedAmount, sums.refunds);
});

test('deposit: ledger matches summary after refund', async () => {
  const org = await newOrg();
  const ids = await seedResident(org);
  const config = await configureDeposit(org, ids.booking, '1000.00');
  const depositId = config.body.id;

  await collectDeposit(org, depositId, '1000.00', 'Full', 'REF');
  await refundDeposit(org, depositId, '400.00', 'Refund', 'REF');

  const summary = await getDepositSummary(org, depositId);
  const sums = await getTransactionSums(org, depositId);

  assert.equal(summary.collectedAmount, sums.collections);
  assert.equal(summary.deductedAmount, sums.deductions);
  assert.equal(summary.refundedAmount, sums.refunds);
});

test('deposit: ledger matches summary after duplicate replay', async () => {
  const org = await newOrg();
  const ids = await seedResident(org);
  const config = await configureDeposit(org, ids.booking, '1000.00');
  const depositId = config.body.id;
  const key = `idem-ledger-${randomUUID()}`;

  await collectDeposit(org, depositId, '300.00', 'Test', 'REF', key);
  await collectDeposit(org, depositId, '300.00', 'Test', 'REF', key); // replay

  const summary = await getDepositSummary(org, depositId);
  const sums = await getTransactionSums(org, depositId);

  assert.equal(summary.collectedAmount, sums.collections);
  assert.equal(summary.deductedAmount, sums.deductions);
  assert.equal(summary.refundedAmount, sums.refunds);
  assert.equal(summary.collectedAmount, '300.00'); // Not doubled
});

// ============================================================
// CONCURRENCY TESTS
// ============================================================

test('deposit: concurrent collections - combined exceed requirement', async () => {
  const org = await newOrg();
  const ids = await seedResident(org);
  const config = await configureDeposit(org, ids.booking, '1000.00');
  const depositId = config.body.id;

  const results = await Promise.all([
    collectDeposit(org, depositId, '600.00', 'First', 'REF-1'),
    collectDeposit(org, depositId, '600.00', 'Second', 'REF-2'),
  ]);

  const ok = results.filter((r) => r.status === 201).length;
  const rejected = results.filter((r) => r.status === 400).length;

  assert.equal(ok, 1);
  assert.equal(rejected, 1);

  const summary = await getDepositSummary(org, depositId);
  assert.equal(summary.collectedAmount, '600.00');
  assert.equal(summary.outstandingCollection, '400.00');
});

test('deposit: concurrent deductions - combined exceed held balance', async () => {
  const org = await newOrg();
  const ids = await seedResident(org);
  const config = await configureDeposit(org, ids.booking, '1000.00');
  const depositId = config.body.id;

  await collectDeposit(org, depositId, '1000.00', 'Full', 'REF');

  const results = await Promise.all([
    deductDeposit(org, depositId, '600.00', 'First', 'DED-1'),
    deductDeposit(org, depositId, '600.00', 'Second', 'DED-2'),
  ]);

  const ok = results.filter((r) => r.status === 201).length;
  const rejected = results.filter((r) => r.status === 400).length;

  assert.equal(ok, 1);
  assert.equal(rejected, 1);

  const summary = await getDepositSummary(org, depositId);
  assert.equal(summary.deductedAmount, '600.00');
  assert.equal(summary.heldBalance, '400.00');
});

test('deposit: concurrent refunds - combined exceed held balance', async () => {
  const org = await newOrg();
  const ids = await seedResident(org);
  const config = await configureDeposit(org, ids.booking, '1000.00');
  const depositId = config.body.id;

  await collectDeposit(org, depositId, '1000.00', 'Full', 'REF');

  const results = await Promise.all([
    refundDeposit(org, depositId, '600.00', 'First', 'REF-1'),
    refundDeposit(org, depositId, '600.00', 'Second', 'REF-2'),
  ]);

  const ok = results.filter((r) => r.status === 201).length;
  const rejected = results.filter((r) => r.status === 400).length;

  assert.equal(ok, 1);
  assert.equal(rejected, 1);

  const summary = await getDepositSummary(org, depositId);
  assert.equal(summary.refundedAmount, '600.00');
  assert.equal(summary.heldBalance, '400.00');
});

test('deposit: refund and deduction racing same deposit', async () => {
  const org = await newOrg();
  const ids = await seedResident(org);
  const config = await configureDeposit(org, ids.booking, '1000.00');
  const depositId = config.body.id;

  await collectDeposit(org, depositId, '1000.00', 'Full', 'REF');

  const [deduct, refund] = await Promise.all([
    deductDeposit(org, depositId, '600.00', 'Damage', 'DED'),
    refundDeposit(org, depositId, '600.00', 'Refund', 'REF'),
  ]);

  // Both might succeed if they see the same held balance, but combined must not exceed
  const ok = [deduct, refund].filter((r) => r.status === 201).length;
  const rejected = [deduct, refund].filter((r) => r.status === 400).length;

  // At most one should succeed since 600+600 > 1000 held balance, and the loser is refused cleanly (400), never a 5xx/409.
  assert.ok(ok <= 1);
  assert.equal(ok + rejected, 2, `unexpected statuses ${deduct.status}/${refund.status}`);

  const summary = await getDepositSummary(org, depositId);
  const held = Number(summary.heldBalance);
  assert.ok(held >= 0);
});

test('deposit: concurrent same-key requests', async () => {
  const org = await newOrg();
  const ids = await seedResident(org);
  const config = await configureDeposit(org, ids.booking, '1000.00');
  const depositId = config.body.id;
  const key = `concurrent-same-${randomUUID()}`;

  const results = await Promise.all([
    collectDeposit(org, depositId, '300.00', 'Test', 'REF', key),
    collectDeposit(org, depositId, '300.00', 'Test', 'REF', key),
    collectDeposit(org, depositId, '300.00', 'Test', 'REF', key),
  ]);

  // All should return 201 (1 NEW + 2 REPLAY)
  const allOk = results.every((r) => r.status === 201);
  assert.ok(allOk);

  const newCount = results.filter((r) => r.body.idempotentReplay === false).length;
  const replayCount = results.filter((r) => r.body.idempotentReplay === true).length;
  assert.equal(newCount, 1);
  assert.equal(replayCount, 2);

  // All should return the same transaction ID
  const txIds = results.map((r) => r.body.transaction.id);
  assert.ok(txIds.every((id) => id === txIds[0]));

  const count = await getTransactionCount(org, depositId);
  assert.equal(count, 1);
});

test('deposit: concurrent different keys competing for balance', async () => {
  const org = await newOrg();
  const ids = await seedResident(org);
  const config = await configureDeposit(org, ids.booking, '1000.00');
  const depositId = config.body.id;

  const results = await Promise.all([
    collectDeposit(org, depositId, '400.00', 'First', 'REF-1'),
    collectDeposit(org, depositId, '400.00', 'Second', 'REF-2'),
    collectDeposit(org, depositId, '400.00', 'Third', 'REF-3'),
  ]);

  const ok = results.filter((r) => r.status === 201).length;
  const rejected = results.filter((r) => r.status === 400).length;

  // Only 2 should succeed (400+400=800, third would exceed 1000)
  assert.equal(ok, 2);
  assert.equal(rejected, 1);

  const summary = await getDepositSummary(org, depositId);
  assert.equal(summary.collectedAmount, '800.00');
});

// ============================================================
// DEPOSIT REQUIREMENT LOCK TEST
// ============================================================

test('deposit: requirement change after first transaction rejected', async () => {
  const org = await newOrg();
  const ids = await seedResident(org);
  const config = await configureDeposit(org, ids.booking, '1000.00');
  const depositId = config.body.id;

  await collectDeposit(org, depositId, '500.00', 'Test', 'REF');

  const res = await configureDeposit(org, ids.booking, '2000.00');
  assert.equal(res.status, 409);
  assert.match(res.body.message, /fixed while/);
});

test('deposit: requirement change before transaction allowed', async () => {
  const org = await newOrg();
  const ids = await seedResident(org);
  const config = await configureDeposit(org, ids.booking, '1000.00');
  assert.ok(config.status === 200 || config.status === 201);

  const res = await configureDeposit(org, ids.booking, '2000.00');
  assert.equal(res.status, 200);
  assert.equal(res.body.requiredAmount, '2000.00');
});

// ============================================================
// V1.1: METHODS, REVERSALS, OPENING BALANCES, DATABASE LEDGER
// ============================================================

const key = () => ({ 'Idempotency-Key': `v11-${randomUUID()}` });

async function account(required = '1000.00', role: 'OWNER' | 'PROPERTY_MANAGER' = 'OWNER') {
  const org = await newOrg(role);
  const ids = await seedResident(org);
  const config = await configureDeposit(org, ids.booking, required);
  assert.equal(config.status, 200);
  return { org, ids, depositId: config.body.id as string };
}
type Account = Awaited<ReturnType<typeof account>>;

async function entry(a: Account, kind: 'collections' | 'deductions' | 'refunds', amount: string) {
  const res = await post(
    a.org,
    `/deposits/${a.depositId}/${kind}`,
    { amount, reason: 'Synthetic entry', ...(kind === 'deductions' ? {} : { method: 'UPI' }) },
    key(),
  );
  assert.equal(res.status, 201, JSON.stringify(res.body));
  return res.body.transaction.id as string;
}

function reversal(a: Account, transactionId: string, extra: object = {}, headers = key()) {
  return post(
    a.org,
    `/deposits/${a.depositId}/reversals`,
    { transactionId, reason: 'Entered by mistake', confirmNoMoneyMoved: true, ...extra },
    headers,
  );
}

function opening(a: Account, body: object, headers = key()) {
  return post(a.org, `/deposits/${a.depositId}/opening-balance`, body, headers);
}

const OPENING = {
  collectedAmount: '800.00',
  deductedAmount: '100.00',
  refundedAmount: '50.00',
  heldBalance: '650.00',
  effectiveDate: '2026-01-31',
  collectionDate: '2025-06-01',
  reason: 'Carried over from the hostel register',
  reference: 'Register page 4',
};

const current = async (a: Account) => (await readDeposit(a.org, a.ids.booking)).body.deposit;

async function addMember(org: Org, role: 'OWNER' | 'PROPERTY_MANAGER'): Promise<Org> {
  const userId = randomUUID();
  const email = `dep-${randomUUID()}@nook.test.invalid`;
  await withMigratorClient(async (c) => {
    await c.query(
      `INSERT INTO users (id, login_identifier, password_hash, display_name, updated_at) VALUES ($1,$2,$3,'Second',now())`,
      [userId, email, passwordHash],
    );
    await c.query(
      `INSERT INTO memberships (id, organization_id, user_id, role, status) VALUES ($1,$2,$3,$4,'ACTIVE')`,
      [randomUUID(), org.orgId, userId, role],
    );
  });
  return { ...org, userId, email, cookies: await login(email) };
}

test('v1.1: collections and refunds need a method; dates are validated and stored', async () => {
  const a = await account();
  const path = `/deposits/${a.depositId}/collections`;
  for (const bad of [
    {},
    { method: 'CARD' },
    { method: 'CASH', transactionDate: '2999-01-01' },
    { method: 'CASH', transactionDate: '2026-02-30' },
  ])
    assert.equal((await post(a.org, path, { amount: '10', ...bad }, key())).status, 400);
  const ok = await post(
    a.org,
    path,
    { amount: '10', method: 'CHEQUE', transactionDate: '2026-01-05', notes: 'Cheque 0001' },
    key(),
  );
  assert.equal(ok.status, 201);
  const saved = (await current(a)).transactions[0];
  assert.equal(saved.method, 'CHEQUE');
  assert.equal(saved.transactionDate, '2026-01-05');
  assert.equal(saved.notes, 'Cheque 0001');
});

test('v1.1: reversing a collection, deduction and refund preserves history and is audited', async () => {
  const a = await account();
  const collection = await entry(a, 'collections', '600.00');
  const deduction = await entry(a, 'deductions', '100.25');
  const refund = await entry(a, 'refunds', '200.50');

  assert.equal((await reversal(a, refund)).status, 201);
  assert.equal((await current(a)).heldBalance, '499.75');
  assert.equal((await reversal(a, deduction)).status, 201);
  assert.equal((await reversal(a, collection)).status, 201);

  const deposit = await current(a);
  assert.equal(deposit.ledgerConsistent, true);
  for (const field of ['collectedAmount', 'deductedAmount', 'refundedAmount', 'heldBalance'])
    assert.equal(deposit[field], '0.00');
  assert.equal(deposit.transactions.length, 6);
  const original = deposit.transactions.find((t: any) => t.id === collection);
  assert.equal(original.amount, '600.00');
  assert.ok(original.reversedByTransactionId);
  const audits = await withMigratorClient((c) =>
    c.query(
      `SELECT count(*)::int AS n FROM audit_events WHERE organization_id = $1 AND action = 'finance.deposit.reversal.recorded'`,
      [a.org.orgId],
    ),
  );
  assert.equal(audits.rows[0].n, 3);
});

test('v1.1: reversal refusals: confirmation, reason, owner, impossible balance, twice, reversal of reversal', async () => {
  const a = await account();
  const collection = await entry(a, 'collections', '500.00');
  const deduction = await entry(a, 'deductions', '50.00');

  assert.equal((await reversal(a, collection)).status, 400, 'deduction would exceed collected');
  assert.equal((await reversal(a, deduction, { confirmNoMoneyMoved: false })).status, 400);
  assert.equal((await reversal(a, deduction, { reason: ' ' })).status, 400);
  assert.equal((await reversal(a, randomUUID())).status, 404);
  const manager = await addMember(a.org, 'PROPERTY_MANAGER');
  assert.equal((await reversal({ ...a, org: manager }, deduction)).status, 403);

  const headers = key();
  const first = await reversal(a, deduction, {}, headers);
  assert.equal(first.status, 201);
  const replay = await reversal(a, deduction, {}, headers);
  assert.equal(replay.body.idempotentReplay, true);
  assert.equal((await reversal(a, deduction)).status, 409);
  assert.equal((await reversal(a, first.body.transaction.id)).status, 400);
  assert.equal((await current(a)).transactions.length, 3);

  const other = await account();
  assert.equal((await reversal(other, collection)).status, 404, 'another hostel’s entry');
});

test('v1.1: concurrent reversals of one entry, and a refund racing a collection reversal', async () => {
  const a = await account();
  const collection = await entry(a, 'collections', '400.00');
  const twice = await Promise.all([reversal(a, collection), reversal(a, collection)]);
  assert.deepEqual(twice.map((r) => r.status).sort(), [201, 409]);
  assert.equal((await current(a)).collectedAmount, '0.00');

  const again = await entry(a, 'collections', '400.00');
  const race = await Promise.all([
    reversal(a, again),
    post(
      a.org,
      `/deposits/${a.depositId}/refunds`,
      { amount: '400.00', reason: 'Leaving', method: 'CASH' },
      key(),
    ),
  ]);
  assert.equal(race.filter((r) => r.status === 201).length, 1);
  const deposit = await current(a);
  assert.equal(deposit.ledgerConsistent, true);
  assert.equal(deposit.heldBalance, '0.00');
});

test('v1.1: recollection and requirement change follow effective entries', async () => {
  const a = await account('1000.00');
  const collection = await entry(a, 'collections', '500.00');
  const deduction = await entry(a, 'deductions', '10.00');
  const collect = () =>
    post(a.org, `/deposits/${a.depositId}/collections`, { amount: '1', method: 'CASH' }, key());
  assert.equal((await collect()).status, 400);
  await reversal(a, deduction);
  assert.equal((await collect()).status, 201);
  assert.equal((await configureDeposit(a.org, a.ids.booking, '1200')).status, 409);

  const extra = (await current(a)).transactions.at(-1).id;
  await reversal(a, extra);
  await reversal(a, collection);
  const manager = await addMember(a.org, 'PROPERTY_MANAGER');
  assert.equal((await configureDeposit(manager, a.ids.booking, '1200')).status, 403);
  assert.equal((await configureDeposit(a.org, a.ids.booking, '1200')).status, 200);
  const audit = await withMigratorClient((c) =>
    c.query(
      `SELECT metadata FROM audit_events WHERE organization_id = $1 AND action = 'finance.deposit.requirement.updated'`,
      [a.org.orgId],
    ),
  );
  assert.equal(audit.rows[0].metadata.previousRequiredAmount, '1000.00');
  assert.equal(audit.rows[0].metadata.requiredAmount, '1200.00');
});

test('v1.1: opening balance is marked, owner-only, exact and recorded once', async () => {
  const a = await account('1000.00');
  assert.equal((await opening(a, { ...OPENING, heldBalance: '651.00' })).status, 400);
  assert.equal((await opening(a, { ...OPENING, effectiveDate: undefined })).status, 400);
  assert.equal(
    (await opening(a, { ...OPENING, collectedAmount: '2000.00', heldBalance: '1850.00' })).status,
    400,
  );
  const manager = await addMember(a.org, 'PROPERTY_MANAGER');
  assert.equal((await opening({ ...a, org: manager }, OPENING)).status, 403);

  const headers = key();
  const results = await Promise.all([opening(a, OPENING, headers), opening(a, OPENING)]);
  assert.deepEqual(results.map((r) => r.status).sort(), [201, 409]);
  const deposit = await current(a);
  assert.equal(deposit.heldBalance, '650.00');
  assert.equal(deposit.outstandingCollection, '200.00');
  assert.equal(deposit.transactions.length, 3);
  for (const t of deposit.transactions) {
    assert.equal(t.openingEffectiveDate, '2026-01-31');
    assert.equal(t.method, null);
  }
  const collected = deposit.transactions.find((t: any) => t.type === 'COLLECTION');
  assert.equal(collected.transactionDate, '2025-06-01');
  if (results[0]!.status === 201)
    assert.equal((await opening(a, OPENING, headers)).body.idempotentReplay, true);
});

test('v1.1: held money stays refundable after check-out and after cancellation', async () => {
  const org = await newOrg();
  const left = await seedResident(org, {
    checkInAt: new Date(Date.now() - 30 * 86_400_000),
    checkedOutAt: new Date(Date.now() - 86_400_000),
  });
  const cancelled = await seedResident(org, { withCheckIn: false });
  for (const ids of [left, cancelled]) {
    const depositId = (await configureDeposit(org, ids.booking, '500')).body.id;
    const a = { org, ids, depositId };
    const collection = await entry(a, 'collections', '500.00');
    if (ids === cancelled)
      await withMigratorClient(async (c) => {
        await c.query(`UPDATE admissions SET status = 'CANCELLED' WHERE id = $1`, [ids.admission]);
        await c.query(`UPDATE bookings SET status = 'CANCELLED' WHERE id = $1`, [ids.booking]);
      });
    assert.equal((await current(a)).heldBalance, '500.00');
    await entry(a, 'deductions', '100.00');
    const refund = await entry(a, 'refunds', '400.00');
    assert.equal((await reversal(a, refund)).status, 201);
    await entry(a, 'refunds', '400.00');
    assert.equal((await current(a)).heldBalance, '0.00');
    assert.equal((await reversal(a, collection)).status, 400);
  }
});

test('v1.1: the database itself refuses mismatched, cross-deposit and unbalanced writes', async () => {
  const a = await account();
  const b = await account();
  const original = await entry(a, 'collections', '100.00');
  await entry(b, 'collections', '100.00');

  const insert = (target: Account, over: Record<string, unknown> = {}) => {
    const row = {
      organization_id: target.org.orgId,
      deposit_id: target.depositId,
      type: 'COLLECTION',
      amount: '100.00',
      reason: 'direct insert',
      performed_by: target.org.userId,
      idempotency_key: `direct-${randomUUID()}`,
      request_hash: 'a'.repeat(64),
      reverses_transaction_id: original,
      ...over,
    };
    return withRuntimeClient((c) =>
      c.query(
        `INSERT INTO deposit_transactions (${Object.keys(row).join(',')})
         VALUES (${Object.keys(row).map((_, i) => `$${i + 1}`)})`,
        Object.values(row),
      ),
    );
  };
  const refused = (promise: Promise<unknown>) =>
    assert.rejects(promise, (e: any) => ['23503', '23505', '23514'].includes(e.code));

  await refused(insert(b)); // another deposit and hostel
  await refused(insert(b, { organization_id: a.org.orgId }));
  await refused(insert(a, { amount: '99.00' }));
  await refused(insert(a, { type: 'REFUND' }));
  await refused(insert(a, { method: 'CASH' }));
  await refused(insert(a, { reason: null }));
  await refused(insert(a)); // a matching reversal whose totals were never updated: refused at commit
  await refused(insert(a, { reverses_transaction_id: null }));
  await refused(
    withRuntimeClient((c) =>
      c.query(`UPDATE resident_deposits SET collected_amount = 1 WHERE id = $1`, [a.depositId]),
    ),
  );
  assert.equal((await current(a)).collectedAmount, '100.00');
});

test('v1.1: reconciliation finds drift, reads flag it, writes refuse it, nothing repairs it', async () => {
  const a = await account();
  await entry(a, 'collections', '100.00');
  // The query the operator command runs.
  const sql = readFileSync(
    new URL('../../../../scripts/ops/deposit-reconcile.sql', import.meta.url),
    'utf8',
  );
  const mismatches = async () => (await withMigratorClient((c) => c.query(sql))).rows;
  assert.deepEqual(await mismatches(), []);

  const force = (value: string) =>
    withMigratorClient(async (c) => {
      await c.query('ALTER TABLE resident_deposits DISABLE TRIGGER resident_deposits_balance');
      await c.query('UPDATE resident_deposits SET collected_amount = $2 WHERE id = $1', [
        a.depositId,
        value,
      ]);
      await c.query('ALTER TABLE resident_deposits ENABLE TRIGGER resident_deposits_balance');
    });
  await force('90.00');
  try {
    const found = await mismatches();
    assert.equal(found.length, 1);
    assert.equal(found[0].deposit_id, a.depositId);
    assert.equal(found[0].ledger_collected, '100.00');
    assert.equal((await current(a)).ledgerConsistent, false);
    const write = await post(
      a.org,
      `/deposits/${a.depositId}/deductions`,
      { amount: '1', reason: 'should refuse' },
      key(),
    );
    assert.equal(write.status, 409);
    assert.equal((await current(a)).collectedAmount, '90.00');
  } finally {
    await force('100.00');
  }
});

test('v1.1: deposit activity changes no rent figure', async () => {
  const a = await account();
  const reports = async () => {
    const out = [];
    for (const path of ['/finance/outstanding', '/finance/reports/monthly']) {
      const res = await get(a.org, path);
      assert.equal(res.status, 200, path);
      delete res.body.generatedAt;
      out.push(res.body);
    }
    return out;
  };
  const before = await reports();
  await entry(a, 'collections', '900.00');
  await entry(a, 'deductions', '100.00');
  await entry(a, 'refunds', '800.00');
  assert.deepEqual(await reports(), before);
});

// ============================================================
// PART 2: CHECK-OUT AND CANCELLATION WITH MONEY HELD
// ============================================================

const pendingAudits = async (org: Org) =>
  (
    await withMigratorClient((c) =>
      c.query(
        `SELECT actor_user_id, metadata FROM audit_events WHERE organization_id = $1 AND action = 'finance.deposit.settlement.pending'`,
        [org.orgId],
      ),
    )
  ).rows;

async function checkedInAccount(role: 'OWNER' | 'PROPERTY_MANAGER' = 'OWNER') {
  const org = await newOrg(role);
  const ids = await seedResident(org, { checkInAt: new Date(Date.now() - 5 * 86_400_000) });
  const depositId = (await configureDeposit(org, ids.booking, '1000')).body.id as string;
  return { org, ids, depositId };
}

const checkOut = (a: Account, extra: object = {}) =>
  post(a.org, `/check-ins/${a.ids.checkIn}/check-out`, {
    checkOutAt: new Date(Date.now() - 60_000).toISOString(),
    ...extra,
  });

test('part 2: check-out over a held deposit needs an audited reason, for a manager too', async () => {
  const a = await checkedInAccount('PROPERTY_MANAGER');
  await entry(a, 'collections', '600.00');

  const refused = await checkOut(a);
  assert.equal(refused.status, 409);
  assert.equal(refused.body.code, 'DEPOSIT_REFUND_PENDING');
  assert.equal((await checkOut(a, { depositPendingReason: ' a ' })).status, 400);
  assert.equal((await current(a)).heldBalance, '600.00');
  assert.deepEqual(await pendingAudits(a.org), []);

  const done = await checkOut(a, { depositPendingReason: 'Owner will pay on Friday' });
  assert.equal(done.status, 201, JSON.stringify(done.body));
  const audit = await pendingAudits(a.org);
  assert.equal(audit.length, 1);
  assert.equal(audit[0].actor_user_id, a.org.userId);
  assert.equal(audit[0].metadata.depositHeld, '600.00');

  const view = (await readDeposit(a.org, a.ids.booking)).body;
  assert.equal(view.settlementStatus, 'REFUND_PENDING');
  assert.equal(view.deposit.heldBalance, '600.00', 'nothing is refunded automatically');
  assert.equal(view.deposit.transactions.length, 1);
  const listed = (await get(a.org, `/residents/${a.ids.resident}/deposits`)).body.items;
  assert.equal(listed[0].deposit.settlementStatus, 'REFUND_PENDING');
});

test('part 2: a settled or unused deposit does not block check-out', async () => {
  const settled = await checkedInAccount();
  await entry(settled, 'collections', '500.00');
  await entry(settled, 'deductions', '100.00');
  await entry(settled, 'refunds', '400.00');
  assert.equal((await checkOut(settled)).status, 201);
  assert.equal(
    (await readDeposit(settled.org, settled.ids.booking)).body.settlementStatus,
    'SETTLED',
  );

  const unused = await checkedInAccount();
  assert.equal((await checkOut(unused)).status, 201);
  assert.deepEqual(await pendingAudits(unused.org), []);
});

test('part 2: cancelling a booking that holds a deposit needs a reason and keeps the history', async () => {
  const org = await newOrg();
  const ids = await seedResident(org, { withCheckIn: false });
  const depositId = (await configureDeposit(org, ids.booking, '700')).body.id as string;
  const a = { org, ids, depositId };
  await entry(a, 'collections', '700.00');
  await withMigratorClient((c) =>
    c.query(`UPDATE admissions SET status = 'CANCELLED' WHERE id = $1`, [ids.admission]),
  );
  const cancel = (body: object) =>
    put(org, `/bookings/${ids.booking}`, { status: 'CANCELLED', ...body });

  const refused = await cancel({});
  assert.equal(refused.status, 409);
  assert.equal(refused.body.code, 'DEPOSIT_REFUND_PENDING');
  const remove = () =>
    server
      .delete(`/api/v1/bookings/${ids.booking}`)
      .set('Origin', ORIGIN)
      .set('Cookie', `${org.cookies.session}; ${org.cookies.csrf}`)
      .set('x-csrf-token', org.cookies.token);
  assert.equal((await remove()).status, 409, 'the DELETE route is guarded too');

  assert.equal((await cancel({ depositPendingReason: 'Refund after notice' })).status, 200);
  assert.equal((await pendingAudits(org)).length, 1);
  const view = (await readDeposit(org, ids.booking)).body;
  assert.equal(view.bookingStatus, 'CANCELLED');
  assert.equal(view.settlementStatus, 'REFUND_PENDING');
  await entry(a, 'refunds', '700.00');
  assert.equal((await readDeposit(org, ids.booking)).body.settlementStatus, 'SETTLED');
});

test('part 2: resident deposit list is tenant scoped', async () => {
  const a = await checkedInAccount();
  const other = await newOrg();
  assert.equal((await get(other, `/residents/${a.ids.resident}/deposits`)).status, 404);
});
