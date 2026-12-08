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
import { seedBillingOrg, seedStay, type BillingOrg } from './helpers/billing-fixtures.js';
import { withMigratorClient } from './helpers/db.js';
import { hashTestPassword, TEST_PASSWORD } from './helpers/fixtures.js';

process.env.APP_ENV = 'test';
process.env.WEB_ORIGIN = 'http://localhost:5173';
process.env.LOG_LEVEL = 'error';
const OWNER_ORIGIN = 'http://localhost:5173';
const sql = (query: string, values: unknown[] = []) =>
  withMigratorClient(async (c) => (await c.query(query, values)).rows);
const cookies = (res: any) =>
  (res.headers['set-cookie'] as string[]).map((x) => x.split(';')[0]).join('; ');
const start = new Date('2024-06-01T00:00:00+05:30');

test('onboarding tracker: statuses, eligibility, scope, photo filter and tenant isolation', async () => {
  const app = await NestFactory.create(AppModule, { logger: false });
  configureApp(app, loadRuntimeConfig());
  await app.init();
  const api = request(app.getHttpServer());
  try {
    const a = await seedBillingOrg();
    const b = await seedBillingOrg();
    // A second property, floor and room in organization A.
    const p2 = randomUUID(),
      f2 = randomUUID(),
      room2 = randomUUID();
    await sql(
      `INSERT INTO properties (id, organization_id, code, name, updated_at) VALUES ($1,$2,$3,'P2',now())`,
      [p2, a.orgId, `P2-${p2.slice(0, 8)}`],
    );
    await sql(
      `INSERT INTO floors (id, organization_id, property_id, label, ordinal, updated_at) VALUES ($1,$2,$3,'F2',1,now())`,
      [f2, a.orgId, p2],
    );
    await sql(
      `INSERT INTO rooms (id, organization_id, property_id, floor_id, label, updated_at) VALUES ($1,$2,$3,$4,'R2',now())`,
      [room2, a.orgId, p2, f2],
    );
    const aSecond: BillingOrg = { ...a, propertyId: p2, roomId: room2 };

    const stay = (org: BillingOrg, name: string) =>
      seedStay(org, { name, price: '5000.00', checkInAt: start });
    const done = await stay(a, 'Done');
    const half = await stay(a, 'Half');
    const fresh = await stay(a, 'Fresh');
    await stay(a, 'NoAccount'); // no portal account: not applicable
    const far = await stay(aSecond, 'Far');
    const foreign = await stay(b, 'Foreign');
    const account = (org: BillingOrg, residentId: string) =>
      sql(
        `INSERT INTO resident_accounts(id,organization_id,resident_id,phone_e164,status,updated_at) VALUES ($1,$2,$3,$4,'ACTIVE',now())`,
        [
          randomUUID(),
          org.orgId,
          residentId,
          `+91${9000000000 + Math.floor(Math.random() * 999999999)}`,
        ],
      );
    await account(a, done.resident);
    await account(a, half.resident);
    await account(a, fresh.resident);
    await account(aSecond, far.resident);
    await account(b, foreign.resident);
    await sql(
      "INSERT INTO resident_onboardings(resident_id,organization_id,step,profile_review,profile_reviewed_at,terms_version,privacy_version,acknowledged_at,completed_at) VALUES ($1,$2,7,'CONFIRMED',now(),'v','v',now(),now())",
      [done.resident, a.orgId],
    ); // the database allows a completed row only at the last step
    await sql(
      "INSERT INTO resident_onboardings(resident_id,organization_id,step,profile_review,profile_reviewed_at) VALUES ($1,$2,3,'CONFIRMED',now())",
      [half.resident, a.orgId],
    );
    await sql(
      `INSERT INTO resident_photos(resident_id,organization_id,object_key,thumb_key,bytes,thumb_bytes,width,height,sha256) VALUES ($1,$2,'k','t',1,1,1,1,repeat('a',64))`,
      [done.resident, a.orgId],
    );

    await sql('UPDATE users SET password_hash=$2 WHERE id=$1', [
      a.userId,
      await hashTestPassword(),
    ]);
    const login = await api
      .post('/api/v1/auth/login')
      .set('Origin', OWNER_ORIGIN)
      .send({ email: `bill-${a.userId}@nook.test.invalid`, password: TEST_PASSWORD });
    assert.equal(login.status, 200);
    const cookie = cookies(login);
    const list = async (query: Record<string, string> = {}) => {
      const res = await api
        .get('/api/v1/residents')
        .set('Cookie', cookie)
        .query({ limit: '50', ...query });
      assert.equal(res.status, 200);
      return res.body.data ?? res.body;
    };
    const names = (data: any) => data.items.map((r: any) => r.firstName).sort();
    const summary = async (query: Record<string, string> = {}) => {
      const res = await api
        .get('/api/v1/residents/onboarding-summary')
        .set('Cookie', cookie)
        .query(query);
      assert.equal(res.status, 200);
      return res.body.data ?? res.body;
    };

    // Default list is unchanged: every resident of this organization, none of the other one.
    const all = await list();
    assert.deepEqual(names(all), ['Done', 'Far', 'Fresh', 'Half', 'NoAccount']);
    const by = Object.fromEntries(all.items.map((r: any) => [r.firstName, r]));
    assert.equal(by.Done.onboardingStatus, 'COMPLETED');
    assert.ok(by.Done.onboardingCompletedAt);
    assert.equal(by.Done.onboardingStep, null);
    assert.equal(by.Half.onboardingStatus, 'IN_PROGRESS');
    assert.equal(by.Half.onboardingStep, 3);
    assert.equal(by.Fresh.onboardingStatus, 'NOT_STARTED');
    assert.equal(by.NoAccount.onboardingStatus, 'NOT_APPLICABLE');
    assert.equal(by.Far.propertyName, 'P2');
    assert.equal(by.Far.floorLabel, 'F2');
    assert.equal(by.Done.propertyName, 'P');
    // Photograph status is separate from onboarding completion.
    assert.equal(by.Done.hasPhoto, true);
    assert.equal(by.Half.hasPhoto, false);

    // Eligible-only and status filters.
    assert.deepEqual(names(await list({ eligible: 'true' })), ['Done', 'Far', 'Fresh', 'Half']);
    assert.deepEqual(names(await list({ onboardingStatus: 'NOT_APPLICABLE' })), ['NoAccount']);
    assert.deepEqual(names(await list({ onboardingStatus: 'NOT_STARTED' })), ['Far', 'Fresh']);
    assert.deepEqual(names(await list({ onboardingStatus: 'IN_PROGRESS' })), ['Half']);
    assert.deepEqual(names(await list({ onboardingStatus: 'COMPLETED' })), ['Done']);
    assert.deepEqual(
      names(await list({ onboardingStatus: 'NOT_APPLICABLE', eligible: 'true' })),
      [],
    );
    // Search still works together with the new filters (they use AND, search keeps its OR).
    assert.deepEqual(names(await list({ search: 'Fre', eligible: 'true' })), ['Fresh']);
    assert.deepEqual(names(await list({ missingPhoto: 'true', eligible: 'true' })), [
      'Far',
      'Fresh',
      'Half',
    ]);

    // Property and floor scope.
    assert.deepEqual(names(await list({ propertyId: p2 })), ['Far']);
    assert.deepEqual(names(await list({ floorId: f2 })), ['Far']);
    assert.deepEqual(names(await list({ propertyId: a.propertyId })), [
      'Done',
      'Fresh',
      'Half',
      'NoAccount',
    ]);
    // Another organization's property matches nothing here, and a malformed id is a 400.
    assert.deepEqual(names(await list({ propertyId: b.propertyId })), []);
    assert.equal(
      (await api.get('/api/v1/residents').set('Cookie', cookie).query({ propertyId: 'nope' }))
        .status,
      400,
    );
    assert.equal(
      (await api.get('/api/v1/residents').set('Cookie', cookie).query({ onboardingStatus: 'DONE' }))
        .status,
      400,
    );

    // Summary counts eligible residents only; the four numbers always add up.
    assert.deepEqual(await summary(), {
      eligible: 4,
      notStarted: 2,
      inProgress: 1,
      completed: 1,
      completionPercent: 25,
    });
    assert.deepEqual(await summary({ propertyId: p2 }), {
      eligible: 1,
      notStarted: 1,
      inProgress: 0,
      completed: 0,
      completionPercent: 0,
    });
    assert.deepEqual(await summary({ propertyId: b.propertyId }), {
      eligible: 0,
      notStarted: 0,
      inProgress: 0,
      completed: 0,
      completionPercent: 0,
    });

    // The other organization is untouched by all of the above, and signed-out callers get nothing.
    assert.equal((await api.get('/api/v1/residents/onboarding-summary')).status, 401);
    assert.equal(
      (
        await sql('SELECT count(*)::int c FROM resident_onboardings WHERE organization_id=$1', [
          b.orgId,
        ])
      )[0].c,
      0,
    );
  } finally {
    await app.close();
  }
});
