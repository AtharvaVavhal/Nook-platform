import './helpers/preflight.js';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { NestFactory } from '@nestjs/core';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { AppModule } from '../../src/app.module.js';
import { configureApp } from '../../src/app.setup.js';
import { loadRuntimeConfig } from '../../src/config.js';
import { MockSmsProvider } from '../../src/resident-auth/sms/mock-sms.provider.js';
import { SMS_PROVIDER } from '../../src/resident-auth/sms/sms.js';
import { withMigratorClient } from './helpers/db.js';
import { hashTestPassword, TEST_PASSWORD } from './helpers/fixtures.js';
import { requireTestDatabaseUrl } from './helpers/env.js';

// Resident self-registration on the disposable PostgreSQL. Synthetic data only; codes go to the in-memory mock.
process.env.APP_ENV = 'test';
process.env.WEB_ORIGIN = 'http://localhost:5173';
process.env.RESIDENT_WEB_ORIGIN = 'http://localhost:5174';
process.env.RESIDENT_OTP_SECRET = 'integration-test-otp-secret-0123456789abcdef';
process.env.RESIDENT_SMS_PROVIDER = 'mock';
process.env.TRUST_PROXY_HOPS = '1';
requireTestDatabaseUrl();

const OWNER_ORIGIN = 'http://localhost:5173';
const RESIDENT_ORIGIN = 'http://localhost:5174';
let app: INestApplication;
let server: ReturnType<typeof request>;
let sms: MockSmsProvider;
let passwordHash: string;

const sql = <T = Record<string, unknown>>(query: string, params: unknown[] = []): Promise<T[]> =>
  withMigratorClient(async (c) => (await c.query(query, params as never[])).rows as never);

test.before(async () => {
  passwordHash = await hashTestPassword();
  app = await NestFactory.create(AppModule, { logger: false, abortOnError: true });
  configureApp(app, loadRuntimeConfig());
  await app.init();
  await app.listen(0);
  server = request(`http://localhost:${(app.getHttpServer().address() as { port: number }).port}`);
  sms = app.get(SMS_PROVIDER) as MockSmsProvider;
});
test.after(async () => {
  await app.close();
});
test.beforeEach(async () => {
  sms.reset();
  await sql('DELETE FROM resident_auth_throttles');
  await sql('DELETE FROM login_throttles');
});

let seq = 0;
const newPhone = () =>
  `+9197${String(10000000 + Math.floor(Math.random() * 8000000) + seq++).slice(-8)}`;
let addresses = 0;
const address = () => `10.20.${Math.floor(++addresses / 250)}.${addresses % 250}`;
const cookiesOf = (res: request.Response): Record<string, string> =>
  Object.fromEntries(
    ((res.headers['set-cookie'] as unknown as string[]) ?? []).map(
      (c) => c.split(';')[0]!.split('=') as [string, string],
    ),
  );

async function makeHostel(enabled = true) {
  const id = randomUUID();
  const [propertyId, floorId, roomId] = [randomUUID(), randomUUID(), randomUUID()];
  await sql(`INSERT INTO organizations (id, name, updated_at) VALUES ($1,'Reg Hostel',now())`, [
    id,
  ]);
  const logins: Record<string, string> = {};
  for (const role of ['OWNER', 'PROPERTY_MANAGER']) {
    const userId = randomUUID();
    logins[role] = `${userId}@nook.test.invalid`;
    await sql(
      `INSERT INTO users (id, login_identifier, password_hash, display_name, updated_at) VALUES ($1,$2,$3,$4,now())`,
      [userId, logins[role], passwordHash, role],
    );
    await sql(
      `INSERT INTO memberships (id, organization_id, user_id, role, status) VALUES ($1,$2,$3,$4,'ACTIVE')`,
      [randomUUID(), id, userId, role],
    );
  }
  await sql(
    `INSERT INTO properties (id, organization_id, code, name, updated_at) VALUES ($1,$2,$3,'P',now())`,
    [propertyId, id, `R${propertyId.slice(0, 8)}`],
  );
  await sql(
    `INSERT INTO floors (id, organization_id, property_id, label, ordinal, updated_at) VALUES ($1,$2,$3,'F',0,now())`,
    [floorId, id, propertyId],
  );
  await sql(
    `INSERT INTO rooms (id, organization_id, property_id, floor_id, label, updated_at) VALUES ($1,$2,$3,$4,'R',now())`,
    [roomId, id, propertyId, floorId],
  );
  const beds: string[] = [];
  for (let i = 0; i < 3; i++) {
    const bedId = randomUUID();
    await sql(
      `INSERT INTO beds (id, organization_id, property_id, room_id, label, updated_at) VALUES ($1,$2,$3,$4,$5,now())`,
      [bedId, id, propertyId, roomId, `B${i}`],
    );
    beds.push(bedId);
  }
  if (enabled)
    await sql(`INSERT INTO registration_settings (organization_id, enabled) VALUES ($1, true)`, [
      id,
    ]);
  const publicId = (
    await sql<{ public_id: string }>(`SELECT public_id FROM organizations WHERE id=$1`, [id])
  )[0]!.public_id;
  return { id, publicId, beds, owner: logins.OWNER!, manager: logins.PROPERTY_MANAGER! };
}

async function staff(email: string) {
  const res = await server
    .post('/api/v1/auth/login')
    .set('Origin', OWNER_ORIGIN)
    .set('X-Forwarded-For', address())
    .send({ email, password: TEST_PASSWORD });
  assert.equal(res.status, 200);
  const c = cookiesOf(res);
  const cookie = `nook_session=${c.nook_session}; nook_csrf=${c.nook_csrf}`;
  const csrf = (await server.get('/api/v1/auth/csrf').set('Cookie', cookie)).body.data.csrfToken;
  const send = (method: 'post' | 'put', path: string, body: object) =>
    server[method](`/api/v1${path}`)
      .set('Origin', OWNER_ORIGIN)
      .set('Cookie', cookie)
      .set('X-CSRF-Token', csrf)
      .send(body);
  return {
    get: (path: string) => server.get(`/api/v1${path}`).set('Cookie', cookie),
    post: (path: string, body: object = {}) => send('post', path, body),
    put: (path: string, body: object) => send('put', path, body),
  };
}

const requestCode = (hostel: string, phone: string, ip = address()) =>
  server
    .post('/api/v1/resident-auth/registration/otp/request')
    .set('Origin', RESIDENT_ORIGIN)
    .set('X-Forwarded-For', ip)
    .send({ hostel, phone });
const verify = (hostel: string, phone: string, code: string) =>
  server
    .post('/api/v1/resident-auth/registration/otp/verify')
    .set('Origin', RESIDENT_ORIGIN)
    .set('X-Forwarded-For', address())
    .send({ hostel, phone, code });

async function enter(hostel: string, phone: string) {
  await sql('DELETE FROM resident_auth_throttles');
  assert.equal((await requestCode(hostel, phone)).status, 200);
  const res = await verify(hostel, phone, sms.lastCodeFor(phone)!);
  assert.equal(res.status, 200, JSON.stringify(res.body));
  const c = cookiesOf(res);
  const cookie = Object.entries(c)
    .map(([k, v]) => `${k}=${v}`)
    .join('; ');
  const send = (method: 'post' | 'put', path: string, body: object) =>
    server[method](`/api/v1/resident-auth/registration${path}`)
      .set('Origin', RESIDENT_ORIGIN)
      .set('Cookie', cookie)
      .set('X-CSRF-Token', c.nook_resident_csrf ?? '')
      .send(body);
  return {
    state: res.body.data.state as string,
    cookie,
    read: () => server.get('/api/v1/resident-auth/registration/application').set('Cookie', cookie),
    save: (details: object, version: number) => send('put', '/application', { details, version }),
    submit: (version: number) => send('post', '/application/submit', { version }),
  };
}

const DETAILS = {
  firstName: 'Test',
  lastName: 'Applicant',
  dateOfBirth: '2000-01-01',
  guardianName: 'Guardian',
  guardianRelation: 'Parent',
  guardianPhone: '9800000001',
  emergencyPhone: '9800000002',
  address: '1 Synthetic Street',
  occupation: 'STUDENT',
  institution: 'Synthetic College',
  joiningDate: '2026-01-01',
  acceptedRules: '2026-12-03',
};

async function submitted(hostel: Awaited<ReturnType<typeof makeHostel>>) {
  const phone = newPhone();
  const applicant = await enter(hostel.publicId, phone);
  const saved = await applicant.save(DETAILS, 1);
  assert.equal(saved.status, 200, JSON.stringify(saved.body));
  const done = await applicant.submit(saved.body.data.version);
  assert.equal(done.status, 200, JSON.stringify(done.body));
  const [row] = await sql<{ id: string; version: number }>(
    `SELECT id, version FROM registration_applications WHERE phone_e164=$1`,
    [phone],
  );
  return { phone, applicant, id: row!.id, version: row!.version };
}

const dayFromNow = (days: number) =>
  new Date(Date.now() + days * 86400000).toISOString().slice(0, 10);
const plan = (bedId: string, version: number, extra: object = {}) => ({
  version,
  bedId,
  monthlyRent: '8500',
  joiningDate: dayFromNow(-40),
  stayEndDate: dayFromNow(300),
  ...extra,
});
const count = async (table: string, organizationId: string) =>
  Number(
    (
      await sql<{ n: string }>(`SELECT count(*) n FROM ${table} WHERE organization_id=$1`, [
        organizationId,
      ])
    )[0]!.n,
  );

test('draft, resume and submit create no resident, booking or bill', async () => {
  const hostel = await makeHostel();
  const phone = newPhone();
  const first = await enter(hostel.publicId, phone);
  assert.equal(first.state, 'APPLICATION');
  assert.equal((await first.save({ firstName: 'Test' }, 1)).status, 200);
  assert.equal((await first.save({ firstName: 'Stale' }, 1)).status, 409);
  assert.equal((await first.submit(2)).body.code, 'INCOMPLETE');
  const again = await enter(hostel.publicId, phone);
  assert.equal((await again.read()).body.data.details.firstName, 'Test');
  assert.equal((await again.save({ dateOfBirth: '2015-01-01' }, 2)).status, 400);
  assert.equal((await again.save({ status: 'APPROVED' }, 2)).status, 400);
  assert.equal((await again.save(DETAILS, 2)).status, 200);
  assert.equal((await again.submit(3)).body.data.status, 'SUBMITTED');
  assert.equal((await again.save(DETAILS, 4)).body.code, 'NOT_EDITABLE');
  for (const table of ['residents', 'bookings', 'invoices', 'resident_accounts'])
    assert.equal(await count(table, hostel.id), 0, table);
});

test('an applicant session reaches no resident or staff data', async () => {
  const hostel = await makeHostel();
  const { applicant } = await submitted(hostel);
  for (const path of ['/me', '/me/invoices', '/registrations', '/residents']) {
    const res = await server.get(`/api/v1${path}`).set('Cookie', applicant.cookie);
    assert.equal(res.status, 401, path);
  }
  assert.equal((await server.get('/api/v1/resident-auth/registration/application')).status, 401);
});

test('switched off: no code to new numbers, existing applications still readable, other flags independent', async () => {
  const hostel = await makeHostel(false);
  const phone = newPhone();
  assert.equal((await requestCode(hostel.publicId, phone)).status, 200);
  assert.equal(sms.outbox.length, 0);
  const lookup = await server.get(`/api/v1/resident-auth/hostels/${hostel.publicId}`);
  // Never used registration: the sign-in page is exactly as before.
  assert.deepEqual(Object.keys(lookup.body.data), ['name']);
  const owner = await staff(hostel.owner);
  assert.equal((await owner.put('/registrations/settings', { enabled: true })).status, 200);
  const { applicant } = await submitted(hostel);
  assert.equal((await owner.put('/registrations/settings', { enabled: false })).status, 200);
  assert.equal((await applicant.read()).body.data.status, 'SUBMITTED');
  const closed = await server.get(`/api/v1/resident-auth/hostels/${hostel.publicId}`);
  assert.equal(closed.body.data.registration, 'CLOSED');
});

test('limits: daily allowance for new numbers, per-number cooldown, wrong codes', async () => {
  const hostel = await makeHostel();
  await sql(`UPDATE registration_settings SET daily_code_limit=2 WHERE organization_id=$1`, [
    hostel.id,
  ]);
  const phone = newPhone();
  assert.equal((await requestCode(hostel.publicId, phone)).status, 200);
  assert.equal((await requestCode(hostel.publicId, phone)).status, 429);
  assert.equal((await requestCode(hostel.publicId, newPhone())).status, 200);
  const third = await requestCode(hostel.publicId, newPhone());
  assert.equal(third.body.code, 'REGISTRATION_BUSY');
  assert.equal(sms.outbox.length, 2);
  const right = sms.lastCodeFor(phone)!;
  const wrong = right === '000000' ? '111111' : '000000';
  for (let i = 0; i < 5; i++)
    assert.equal((await verify(hostel.publicId, phone, wrong)).status, 401);
  assert.equal((await verify(hostel.publicId, phone, right)).status, 401);
});

test('approval by the warden creates the stay, one opening balance and access; billing never repeats it', async () => {
  const hostel = await makeHostel();
  const { id, version, phone } = await submitted(hostel);
  const warden = await staff(hostel.manager);
  const body = plan(hostel.beds[0]!, version, {
    depositRequired: '5000',
    openingBalance: '1200',
  });
  const res = await warden.post(`/registrations/${id}/approve`, body);
  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.equal(res.body.data.status, 'APPROVED');
  for (const table of ['residents', 'bookings', 'admissions', 'check_ins', 'resident_accounts'])
    assert.equal(await count(table, hostel.id), 1, table);
  const invoices = await sql<{ amount: string; booking_id: string | null; before: boolean }>(
    `SELECT i.amount, i.booking_id, i.period_end < b.start_date::date AS before
       FROM invoices i JOIN bookings b ON b.organization_id=i.organization_id WHERE i.organization_id=$1`,
    [hostel.id],
  );
  assert.equal(invoices.length, 1);
  assert.equal(Number(invoices[0]!.amount), 1200);
  assert.equal(invoices[0]!.booking_id, null);
  assert.equal(invoices[0]!.before, true);
  // Rent for the first month of the stay is generated once, next to the opening balance.
  const month = dayFromNow(-40).slice(0, 7);
  for (let i = 0; i < 2; i++)
    assert.ok((await warden.post('/finance/invoices/generate-monthly', { month })).status < 300);
  assert.equal(await count('invoices', hostel.id), 2);
  // A second approval changes nothing; the same phone now signs in as a resident.
  assert.equal((await warden.post(`/registrations/${id}/approve`, body)).status, 409);
  const back = await enter(hostel.publicId, phone);
  assert.equal(back.state, 'SIGNED_IN');
  assert.equal((await server.get('/api/v1/me').set('Cookie', back.cookie)).status, 200);
});

test('concurrent approvals produce exactly one stay', async () => {
  const hostel = await makeHostel();
  const { id, version } = await submitted(hostel);
  const owner = await staff(hostel.owner);
  const body = plan(hostel.beds[0]!, version);
  const results = await Promise.all([
    owner.post(`/registrations/${id}/approve`, body),
    owner.post(`/registrations/${id}/approve`, body),
  ]);
  assert.deepEqual(results.map((r) => r.status).sort(), [200, 409]);
  for (const table of ['residents', 'bookings', 'admissions', 'resident_accounts'])
    assert.equal(await count(table, hostel.id), 1, table);
});

test('an occupied bed refuses approval without leaving records, and approval can be retried', async () => {
  const hostel = await makeHostel();
  const owner = await staff(hostel.owner);
  const first = await submitted(hostel);
  const second = await submitted(hostel);
  assert.equal(
    (await owner.post(`/registrations/${first.id}/approve`, plan(hostel.beds[0]!, first.version)))
      .status,
    200,
  );
  const clash = await owner.post(
    `/registrations/${second.id}/approve`,
    plan(hostel.beds[0]!, second.version),
  );
  assert.equal(clash.body.code, 'BED_NOT_AVAILABLE', JSON.stringify(clash.body));
  assert.equal(await count('residents', hostel.id), 1);
  const detail = (await owner.get(`/registrations/${second.id}`)).body.data;
  const retry = await owner.post(
    `/registrations/${second.id}/approve`,
    plan(hostel.beds[1]!, detail.version),
  );
  assert.equal(retry.status, 200, JSON.stringify(retry.body));
});

test('correction, rejection and tenant isolation', async () => {
  const hostel = await makeHostel();
  const other = await makeHostel();
  const { id, version, applicant } = await submitted(hostel);
  const owner = await staff(hostel.owner);
  const stranger = await staff(other.owner);
  assert.equal((await stranger.get(`/registrations/${id}`)).status, 404);
  assert.equal((await stranger.get('/registrations')).body.data.total, 0);
  for (const action of ['approve', 'reject', 'request-correction'])
    assert.equal(
      (
        await stranger.post(`/registrations/${id}/${action}`, {
          ...plan(other.beds[0]!, version),
          note: 'x',
        })
      ).status,
      404,
      action,
    );
  // A bed of another hostel cannot be assigned.
  const foreign = await owner.post(`/registrations/${id}/approve`, plan(other.beds[0]!, version));
  assert.equal(foreign.status, 404);
  const detail = (await owner.get(`/registrations/${id}`)).body.data;
  const corrected = await owner.post(`/registrations/${id}/request-correction`, {
    version: detail.version,
    note: 'Please fix the address',
  });
  // The failed attempt left it under review, so it can still be sent back.
  assert.equal(corrected.status, 200, JSON.stringify(corrected.body));
  const view = (await applicant.read()).body.data;
  assert.equal(view.note, 'Please fix the address');
  const resent = await applicant.submit(view.version);
  assert.equal(resent.body.data.status, 'SUBMITTED');
  const rejected = await owner.post(`/registrations/${id}/reject`, {
    version: resent.body.data.version,
    note: 'No vacancy',
  });
  assert.equal(rejected.body.data.status, 'REJECTED');
  assert.equal((await applicant.read()).body.data.note, 'No vacancy');
});

test('a resident already in the records waits, and approval only gives access', async () => {
  const hostel = await makeHostel();
  const phone = newPhone();
  await sql(
    `INSERT INTO residents (organization_id, first_name, last_name, phone, updated_at) VALUES ($1,'Old','Resident',$2,now())`,
    [hostel.id, phone.slice(3)],
  );
  const applicant = await enter(hostel.publicId, phone);
  const view = (await applicant.read()).body.data;
  assert.equal(view.status, 'SUBMITTED');
  assert.equal(view.inRecords, true);
  assert.deepEqual(view.details, {});
  const owner = await staff(hostel.owner);
  const [row] = await sql<{ id: string }>(
    `SELECT id FROM registration_applications WHERE phone_e164=$1`,
    [phone],
  );
  const res = await owner.post(`/registrations/${row!.id}/approve`, { version: view.version });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.equal(await count('residents', hostel.id), 1);
  assert.equal(await count('bookings', hostel.id), 0);
  assert.equal(await count('resident_accounts', hostel.id), 1);
});

test('a resident-side session cannot read, save or publish the floor drawing', async () => {
  const hostel = await makeHostel();
  const applicant = await enter(hostel.publicId, newPhone());
  const [floor] = await sql<{ id: string; property_id: string }>(
    `SELECT id, property_id FROM floors WHERE organization_id=$1`,
    [hostel.id],
  );
  const url = `/api/v1/properties/${floor!.property_id}/floors/${floor!.id}/layout`;
  // As issued, and with the resident token dressed up as a staff cookie.
  const token = /nook_resident[a-z_]*=([^;]+)/.exec(applicant.cookie)![1]!;
  for (const cookie of [applicant.cookie, `nook_session=${token}`]) {
    assert.equal((await server.get(url).set('Cookie', cookie)).status, 401);
    for (const [method, path] of [
      ['put', url],
      ['post', `${url}/publish`],
    ] as const) {
      const res = await server[method](path)
        .set('Origin', RESIDENT_ORIGIN)
        .set('Cookie', cookie)
        .send({ version: 0 });
      assert.ok([401, 403].includes(res.status), `${method} ${res.status}`);
    }
  }
});
