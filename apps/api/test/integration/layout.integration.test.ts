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
import { withMigratorClient } from './helpers/db.js';
import { hashTestPassword, TEST_PASSWORD } from './helpers/fixtures.js';
import { requireTestDatabaseUrl } from './helpers/env.js';

// Floor drawings on the disposable PostgreSQL. Synthetic data only.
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
const address = () => `10.20.${Math.floor(++addresses / 250)}.${addresses % 250}`;
const cookiesOf = (res: request.Response): Record<string, string> =>
  Object.fromEntries(
    ((res.headers['set-cookie'] as unknown as string[]) ?? []).map(
      (c) => c.split(';')[0]!.split('=') as [string, string],
    ),
  );

async function makeHostel() {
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
  const publicId = (
    await sql<{ public_id: string }>(`SELECT public_id FROM organizations WHERE id=$1`, [id])
  )[0]!.public_id;
  return {
    id,
    propertyId,
    floorId,
    roomId,
    publicId,
    beds,
    owner: logins.OWNER!,
    manager: logins.PROPERTY_MANAGER!,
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

const item = (kind: string, extra: object = {}) => ({
  id: randomUUID(),
  kind,
  name: kind,
  x: 2,
  y: 2,
  w: 1,
  d: 2,
  h: 0.5,
  rotation: 0,
  ...extra,
});
const layout = (...items: object[]) => ({
  schemaVersion: 1,
  width: 20,
  depth: 14,
  wallHeight: 3,
  items,
});
type Hostel = Awaited<ReturnType<typeof makeHostel>>;
const path = (h: Hostel) => `/properties/${h.propertyId}/floors/${h.floorId}/layout`;
const inventory = async (h: Hostel) =>
  JSON.stringify(
    await sql(
      `SELECT (SELECT json_agg(r ORDER BY r.id) FROM rooms r WHERE organization_id=$1) rooms,
              (SELECT json_agg(b ORDER BY b.id) FROM beds b WHERE organization_id=$1) beds`,
      [h.id],
    ),
  );

test('save, reload, publish; stale saves are refused and inventory is never changed', async () => {
  const hostel = await makeHostel();
  const owner = await staff(hostel.owner);
  const before = await inventory(hostel);
  const empty = (await owner.get(path(hostel))).body.data;
  assert.equal(empty.draft, null);
  assert.equal(empty.version, 0);
  assert.deepEqual(
    empty.beds.map((b: { state: string }) => b.state),
    ['AVAILABLE', 'AVAILABLE', 'AVAILABLE'],
  );
  const drawing = layout(
    item('room', { roomId: hostel.roomId }),
    item('singleBed', { bedId: hostel.beds[0] }),
  );
  assert.equal((await owner.put(path(hostel), { layout: drawing, version: 0 })).status, 200);
  assert.equal((await owner.put(path(hostel), { layout: drawing, version: 0 })).status, 409);
  const loaded = (await owner.get(path(hostel))).body.data;
  assert.deepEqual(loaded.draft, drawing);
  assert.equal(loaded.published, null);
  assert.equal((await owner.post(`${path(hostel)}/publish`, { version: 9 })).status, 409);
  assert.equal((await owner.post(`${path(hostel)}/publish`, { version: 1 })).status, 200);
  assert.equal((await owner.put(path(hostel), { layout: layout(), version: 1 })).status, 200);
  const after = (await owner.get(path(hostel))).body.data;
  assert.equal(after.draft.items.length, 0);
  assert.equal(after.published.items.length, 2, 'a new draft leaves the published drawing alone');
  assert.equal(await inventory(hostel), before);
});

test('invalid drawings and foreign records are refused; other hostels see nothing', async () => {
  const hostel = await makeHostel();
  const other = await makeHostel();
  const owner = await staff(hostel.owner);
  const stranger = await staff(other.owner);
  for (const bad of [
    layout(item('spaceship')),
    layout(item('room', { w: -1 })),
    layout(item('table', { bedId: hostel.beds[0] })),
    layout(
      item('singleBed', { bedId: hostel.beds[0] }),
      item('singleBed', { bedId: hostel.beds[0] }),
    ),
    layout(item('room', { roomId: hostel.roomId }), item('room', { roomId: hostel.roomId })),
  ])
    assert.equal((await owner.put(path(hostel), { layout: bad, version: 0 })).status, 400);
  const foreign = layout(item('singleBed', { bedId: other.beds[0] }));
  assert.equal((await owner.put(path(hostel), { layout: foreign, version: 0 })).status, 200);
  const refused = await owner.post(`${path(hostel)}/publish`, { version: 1 });
  assert.equal(refused.body.code, 'BED_NOT_ON_THIS_FLOOR', JSON.stringify(refused.body));
  assert.equal((await stranger.get(path(hostel))).status, 404);
  assert.equal((await stranger.put(path(hostel), { layout: layout(), version: 1 })).status, 404);
  assert.equal((await stranger.post(`${path(hostel)}/publish`, { version: 1 })).status, 404);
  assert.equal((await server.get(`/api/v1${path(hostel)}`)).status, 401);
});

test('occupancy: occupied with the name, reserved, maintenance and free', async () => {
  const hostel = await makeHostel();
  const owner = await staff(hostel.owner);
  const [a, b, c] = hostel.beds as [string, string, string];
  const day = (n: number) => new Date(Date.now() + n * 86400000).toISOString().slice(0, 10);
  const book = async (bedId: string, start: number) => {
    const resident = await owner.post('/residents', { firstName: 'Syn', lastName: 'Thetic' });
    const residentId = resident.body.data?.id ?? resident.body.id;
    const booking = await owner.post('/bookings', {
      residentId,
      bedId,
      startDate: day(start),
      endDate: day(200),
      monthlyPrice: '5000',
    });
    assert.ok(booking.status < 300, JSON.stringify(booking.body));
    return (booking.body.data ?? booking.body) as { id: string };
  };
  const booking = await book(a, 0);
  const admission = await owner.post('/admissions', {
    bookingId: booking.id,
    admissionDate: day(0),
  });
  assert.ok(admission.status < 300, JSON.stringify(admission.body));
  const admissionId = (admission.body.data ?? admission.body).id;
  const admitted = await owner.put(`/admissions/${admissionId}`, { status: 'ADMITTED' });
  assert.equal(admitted.status, 200, JSON.stringify(admitted.body));
  const checkIn = await owner.post('/check-ins', { admissionId });
  assert.ok(checkIn.status < 300, JSON.stringify(checkIn.body));
  await book(b, 30);
  await sql(
    `UPDATE beds SET operational_status='OUT_OF_SERVICE', out_of_service_reason='Repair' WHERE id=$1`,
    [c],
  );
  const beds = (await owner.get(path(hostel))).body.data.beds as Array<{
    id: string;
    state: string;
    person: { name: string } | null;
  }>;
  const by = (id: string) => beds.find((x) => x.id === id)!;
  assert.equal(by(a).state, 'OCCUPIED');
  assert.equal(by(a).person?.name, 'Syn Thetic');
  assert.equal(by(b).state, 'RESERVED');
  assert.equal(by(b).person, null);
  assert.equal(by(c).state, 'UNAVAILABLE');

  // Publishing a drawing of lived-in beds, and publishing one that no longer shows them, changes no records.
  const records = async () =>
    JSON.stringify(
      await sql(
        `SELECT (SELECT json_agg(t ORDER BY t.id) FROM beds t WHERE organization_id=$1) beds,
                (SELECT json_agg(t ORDER BY t.id) FROM residents t WHERE organization_id=$1) residents,
                (SELECT json_agg(t ORDER BY t.id) FROM bookings t WHERE organization_id=$1) bookings,
                (SELECT json_agg(t ORDER BY t.id) FROM admissions t WHERE organization_id=$1) admissions,
                (SELECT json_agg(t ORDER BY t.id) FROM check_ins t WHERE organization_id=$1) check_ins,
                (SELECT json_agg(t ORDER BY t.id) FROM invoices t WHERE organization_id=$1) invoices`,
        [hostel.id],
      ),
    );
  const before = await records();
  const drawings = [
    layout(item('singleBed', { bedId: a }), item('singleBed', { bedId: b })),
    layout(),
  ];
  for (const [version, drawing] of drawings.entries()) {
    assert.equal((await owner.put(path(hostel), { layout: drawing, version })).status, 200);
    const published = await owner.post(`${path(hostel)}/publish`, { version: version + 1 });
    assert.equal(published.status, 200);
  }
  assert.equal(await records(), before);
});

test('two editors saving at the same moment: one wins, the other is told, nothing is merged', async () => {
  const hostel = await makeHostel();
  const [owner, manager] = [await staff(hostel.owner), await staff(hostel.manager)];
  assert.equal((await owner.put(path(hostel), { layout: layout(), version: 0 })).status, 200);
  const mine = layout(item('table', { name: 'owner' }));
  const theirs = layout(item('table', { name: 'manager' }));
  const results = await Promise.all([
    owner.put(path(hostel), { layout: mine, version: 1 }),
    manager.put(path(hostel), { layout: theirs, version: 1 }),
  ]);
  assert.deepEqual(results.map((r) => r.status).sort(), [200, 409]);
  const kept = (await owner.get(path(hostel))).body.data;
  assert.equal(kept.version, 2);
  assert.deepEqual(kept.draft, results[0]!.status === 200 ? mine : theirs);
  // Publishing from the stale screen is refused too.
  assert.equal((await manager.post(`${path(hostel)}/publish`, { version: 1 })).status, 409);
  // Without the CSRF token a signed-in browser cannot be made to write.
  const forged = await server
    .put(`/api/v1${path(hostel)}`)
    .set('Origin', 'https://attacker.example')
    .send({ layout: layout(), version: 2 });
  assert.ok([401, 403].includes(forged.status), String(forged.status));
});
