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
import { withMigratorClient, withRuntimeClient } from './helpers/db.js';
import { hashTestPassword, TEST_PASSWORD } from './helpers/fixtures.js';
import { requireTestDatabaseUrl } from './helpers/env.js';

// Property profiles on the disposable PostgreSQL. Synthetic data only.
process.env.APP_ENV = 'test';
process.env.WEB_ORIGIN = 'http://localhost:5173';
process.env.RESIDENT_WEB_ORIGIN = 'http://localhost:5174';
process.env.RESIDENT_OTP_SECRET = 'integration-test-otp-secret-0123456789abcdef';
process.env.RESIDENT_SMS_PROVIDER = 'mock';
process.env.TRUST_PROXY_HOPS = '1';
requireTestDatabaseUrl();

const OWNER_ORIGIN = 'http://localhost:5173';
let app: INestApplication;
let server: ReturnType<typeof request>;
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
});
test.after(async () => {
  await app.close();
});
test.beforeEach(async () => {
  await sql('DELETE FROM login_throttles');
});

let addresses = 0;
const address = () => `10.21.${Math.floor(++addresses / 250)}.${addresses % 250}`;
const cookiesOf = (res: request.Response): Record<string, string> =>
  Object.fromEntries(
    ((res.headers['set-cookie'] as unknown as string[]) ?? []).map(
      (c) => c.split(';')[0]!.split('=') as [string, string],
    ),
  );

async function makeProperty(organizationId: string) {
  const propertyId = randomUUID();
  await sql(
    `INSERT INTO properties (id, organization_id, code, name, updated_at) VALUES ($1,$2,$3,'P',now())`,
    [propertyId, organizationId, `R${propertyId.slice(0, 8)}`],
  );
  return propertyId;
}

async function makeHostel() {
  const id = randomUUID();
  await sql(`INSERT INTO organizations (id, name, updated_at) VALUES ($1,'Profile Hostel',now())`, [
    id,
  ]);
  const users: Record<string, { id: string; email: string }> = {};
  for (const role of ['OWNER', 'PROPERTY_MANAGER']) {
    const userId = randomUUID();
    users[role] = { id: userId, email: `${userId}@nook.test.invalid` };
    await sql(
      `INSERT INTO users (id, login_identifier, password_hash, display_name, updated_at) VALUES ($1,$2,$3,$4,now())`,
      [userId, users[role]!.email, passwordHash, role],
    );
    await sql(
      `INSERT INTO memberships (id, organization_id, user_id, role, status) VALUES ($1,$2,$3,$4,'ACTIVE')`,
      [randomUUID(), id, userId, role],
    );
  }
  return {
    id,
    propertyId: await makeProperty(id),
    owner: users.OWNER!,
    manager: users.PROPERTY_MANAGER!,
  };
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
  return {
    cookie,
    csrf: csrf as string,
    get: (path: string) => server.get(`/api/v1${path}`).set('Cookie', cookie),
    put: (path: string, body: object) =>
      server
        .put(`/api/v1${path}`)
        .set('Origin', OWNER_ORIGIN)
        .set('Cookie', cookie)
        .set('X-CSRF-Token', csrf)
        .send(body),
  };
}

const valid = {
  addressLine1: '12 Example Road',
  city: 'Pune',
  state: 'Maharashtra',
  pinCode: '411001',
  contactPhone: '02000001234',
};
const path = (propertyId: string) => `/properties/${propertyId}/profile`;
const stored = (organizationId: string) =>
  sql<{ city: string; updated_by_user_id: string }>(
    `SELECT * FROM property_profiles WHERE organization_id=$1`,
    [organizationId],
  );
const audits = (organizationId: string) =>
  sql<{ action: string; actor_user_id: string; target_id: string; metadata: unknown }>(
    `SELECT * FROM audit_events WHERE organization_id=$1 AND action LIKE 'property_profile.%' ORDER BY occurred_at, action`,
    [organizationId],
  );
const propertyRows = (organizationId: string) =>
  sql(`SELECT * FROM properties WHERE organization_id=$1 ORDER BY id`, [organizationId]);

test('a property without a profile keeps working; the owner creates and then changes one', async () => {
  const hostel = await makeHostel();
  const owner = await staff(hostel.owner.email);
  const before = await propertyRows(hostel.id);

  const empty = await owner.get(path(hostel.propertyId));
  assert.equal(empty.status, 200);
  assert.equal(empty.headers['cache-control'], 'no-store');
  assert.deepEqual(empty.body.data, {
    propertyId: hostel.propertyId,
    propertyName: 'P',
    complete: false,
    profile: null,
  });
  assert.equal((await owner.get(`/properties/${hostel.propertyId}`)).status, 200);

  const created = await owner.put(path(hostel.propertyId), {
    ...valid,
    addressLine2: 'Near the park',
  });
  assert.equal(created.status, 200);
  assert.equal(created.body.data.complete, true);
  assert.equal(created.body.data.profile.addressLine2, 'Near the park');
  assert.equal(created.body.data.profile.displayName, null);
  assert.ok(!('logoObjectKey' in created.body.data.profile));
  assert.ok(!JSON.stringify(created.body).includes(hostel.id), 'no organisation id in the answer');

  // A full replacement: the omitted second line is cleared.
  const changed = await owner.put(path(hostel.propertyId), { ...valid, city: 'Pimpri' });
  assert.equal(changed.body.data.profile.city, 'Pimpri');
  assert.equal(changed.body.data.profile.addressLine2, null);
  assert.deepEqual((await owner.get(path(hostel.propertyId))).body.data, changed.body.data);

  // Saving the same values again writes nothing.
  const again = await owner.put(path(hostel.propertyId), { ...valid, city: 'Pimpri' });
  assert.equal(again.status, 200);
  assert.equal(again.body.data.profile.updatedAt, changed.body.data.profile.updatedAt);

  const rows = await stored(hostel.id);
  assert.equal(rows.length, 1);
  assert.equal(rows[0]!.updated_by_user_id, hostel.owner.id);
  const events = await audits(hostel.id);
  assert.deepEqual(
    events.map((e) => e.action),
    ['property_profile.created', 'property_profile.updated'],
  );
  assert.deepEqual(events[1]!.metadata, { changed: ['addressLine2', 'city'] });
  assert.equal(events[0]!.actor_user_id, hostel.owner.id);
  assert.equal(events[0]!.target_id, hostel.propertyId);
  assert.ok(!JSON.stringify(events.map((e) => e.metadata)).includes('Example Road'));
  assert.deepEqual(await propertyRows(hostel.id), before, 'the property row is untouched');
});

test('a manager can neither read nor write, and learns nothing from an invalid body', async () => {
  const hostel = await makeHostel();
  const owner = await staff(hostel.owner.email);
  const manager = await staff(hostel.manager.email);
  const refused = await manager.get(path(hostel.propertyId));
  assert.equal(refused.status, 403);
  assert.equal(refused.body.code, 'INSUFFICIENT_ROLE');
  for (const body of [valid, {}, { organizationId: hostel.id }]) {
    const res = await manager.put(path(hostel.propertyId), body);
    assert.equal(res.status, 403);
    assert.equal(res.body.code, 'INSUFFICIENT_ROLE');
  }
  assert.deepEqual(await stored(hostel.id), []);
  assert.equal((await owner.put(path(hostel.propertyId), valid)).status, 200);
  const afterSave = await manager.get(path(hostel.propertyId));
  assert.equal(afterSave.status, 403);
  assert.ok(!JSON.stringify(afterSave.body).includes('Pune'), 'a saved profile is not disclosed');
});

test('no session, a foreign origin or a missing CSRF token is refused', async () => {
  const hostel = await makeHostel();
  const owner = await staff(hostel.owner.email);
  const url = `/api/v1${path(hostel.propertyId)}`;
  assert.equal((await server.get(url)).status, 401);
  assert.equal((await server.put(url).set('Origin', OWNER_ORIGIN).send(valid)).status, 401);
  const foreign = await server
    .put(url)
    .set('Origin', 'http://evil.test.invalid')
    .set('Cookie', owner.cookie)
    .set('X-CSRF-Token', owner.csrf)
    .send(valid);
  assert.equal(foreign.status, 403);
  const tokenless = await server
    .put(url)
    .set('Origin', OWNER_ORIGIN)
    .set('Cookie', owner.cookie)
    .send(valid);
  assert.equal(tokenless.status, 403);
  assert.deepEqual(await stored(hostel.id), []);
});

test('another organisation can neither read nor write, and an archived property is not found', async () => {
  const hostel = await makeHostel();
  const other = await makeHostel();
  const owner = await staff(hostel.owner.email);
  const stranger = await staff(other.owner.email);
  assert.equal((await owner.put(path(hostel.propertyId), valid)).status, 200);
  for (const res of [
    await stranger.get(path(hostel.propertyId)),
    await stranger.put(path(hostel.propertyId), { ...valid, city: 'Nagpur' }),
    await owner.get(path(randomUUID())),
    await owner.put(path(randomUUID()), valid),
  ]) {
    assert.equal(res.status, 404);
    assert.equal(res.body.code, 'NOT_FOUND');
  }
  assert.equal((await owner.get('/properties/not-a-uuid/profile')).status, 400);
  assert.deepEqual(await stored(other.id), []);
  assert.equal((await stored(hostel.id))[0]!.city, 'Pune');
  assert.deepEqual(await audits(other.id), []);

  await sql(`UPDATE properties SET archived_at = now() WHERE id=$1`, [hostel.propertyId]);
  assert.equal((await owner.get(path(hostel.propertyId))).status, 404);
  assert.equal((await owner.put(path(hostel.propertyId), valid)).status, 404);
  assert.equal((await stored(hostel.id)).length, 1, 'archiving keeps the profile');
});

test('invalid input is refused and nothing is written', async () => {
  const hostel = await makeHostel();
  const owner = await staff(hostel.owner.email);
  for (const body of [
    {},
    { ...valid, contactPhone: undefined },
    { ...valid, pinCode: '000000' },
    { ...valid, organizationId: hostel.id },
    { ...valid, logoObjectKey: 'someone/else.png' },
  ]) {
    const res = await owner.put(path(hostel.propertyId), body);
    assert.equal(res.status, 400);
    assert.equal(res.body.code, 'INVALID_INPUT');
  }
  assert.deepEqual(await stored(hostel.id), []);
  assert.deepEqual(await audits(hostel.id), []);
});

test('concurrent first saves leave exactly one profile', async () => {
  const hostel = await makeHostel();
  const owner = await staff(hostel.owner.email);
  const results = await Promise.all(
    ['Pune', 'Nagpur', 'Nashik', 'Satara'].map((city) =>
      owner.put(path(hostel.propertyId), { ...valid, city }),
    ),
  );
  assert.deepEqual(
    results.map((r) => r.status),
    [200, 200, 200, 200],
  );
  assert.equal((await stored(hostel.id)).length, 1);
  const actions = (await audits(hostel.id)).map((e) => e.action);
  assert.equal(actions.filter((a) => a === 'property_profile.created').length, 1);
  assert.equal(actions.length, 4);
});

test('each property has its own profile', async () => {
  const hostel = await makeHostel();
  const second = await makeProperty(hostel.id);
  const owner = await staff(hostel.owner.email);
  assert.equal((await owner.put(path(hostel.propertyId), valid)).status, 200);
  assert.equal((await owner.get(path(second))).body.data.profile, null);
  assert.equal((await owner.put(path(second), { ...valid, city: 'Nashik' })).status, 200);
  assert.equal((await owner.get(path(hostel.propertyId))).body.data.profile.city, 'Pune');
  assert.equal((await stored(hostel.id)).length, 2);
});

test('the database itself keeps one profile per property, inside one organisation, never deleted', async () => {
  const hostel = await makeHostel();
  const other = await makeHostel();
  const insert = (propertyId: string, organizationId: string, extra: object = {}) => {
    const row = {
      property_id: propertyId,
      organization_id: organizationId,
      address_line1: '12 Example Road',
      city: 'Pune',
      state: 'Maharashtra',
      pin_code: '411001',
      contact_phone: '02000001234',
      updated_by_user_id: hostel.owner.id,
      ...extra,
    };
    const keys = Object.keys(row);
    return sql(
      `INSERT INTO property_profiles (${keys.join(',')}) VALUES (${keys.map((_, i) => `$${i + 1}`)})`,
      Object.values(row),
    );
  };
  await assert.rejects(insert(hostel.propertyId, other.id), /_property_id_organization_id_fkey/);
  await assert.rejects(insert(hostel.propertyId, hostel.id, { pin_code: '1' }), /pin_code_check/);
  await assert.rejects(
    insert(hostel.propertyId, hostel.id, { contact_phone: 'none' }),
    /contact_phone_check/,
  );
  await assert.rejects(insert(hostel.propertyId, hostel.id, { city: '  ' }), /city_check/);
  await insert(hostel.propertyId, hostel.id);
  await assert.rejects(insert(hostel.propertyId, hostel.id), /property_profiles_pkey/);
  await assert.rejects(sql(`DELETE FROM properties WHERE id=$1`, [hostel.propertyId]), /fkey/);
  await assert.rejects(
    withRuntimeClient((c) => c.query('DELETE FROM property_profiles')),
    /permission denied/,
  );
});
