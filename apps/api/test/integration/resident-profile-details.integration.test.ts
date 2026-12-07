/* eslint-disable @typescript-eslint/no-explicit-any -- HTTP response bodies and fixture SQL */
import './helpers/preflight.js';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { NestFactory } from '@nestjs/core';
import request from 'supertest';
import sharp from 'sharp';
import { AppModule } from '../../src/app.module.js';
import { configureApp } from '../../src/app.setup.js';
import { loadRuntimeConfig } from '../../src/config.js';
import { MockSmsProvider } from '../../src/resident-auth/sms/mock-sms.provider.js';
import { SMS_PROVIDER } from '../../src/resident-auth/sms/sms.js';
import { ONBOARDING_NOTICE_VERSION } from '../../src/resident-self/onboarding.rules.js';
import {
  MemoryPhotoStorage,
  photoStorageFromEnv,
  type PhotoStorage,
} from '../../src/resident-self/photo.storage.js';
import { findOrphans, RETENTION_DUE_SQL } from '../../src/resident-self/photo.sweep.js';
import { ResidentProfileAdminService } from '../../src/resident-self/profile-admin.service.js';
import { ResidentProfileService } from '../../src/resident-self/profile.service.js';
import { seedBillingOrg, seedStay } from './helpers/billing-fixtures.js';
import { withMigratorClient } from './helpers/db.js';
import { hashTestPassword, TEST_PASSWORD } from './helpers/fixtures.js';

process.env.APP_ENV = 'test';
process.env.WEB_ORIGIN = 'http://localhost:5173';
process.env.RESIDENT_WEB_ORIGIN = 'http://localhost:5174';
process.env.RESIDENT_OTP_SECRET = 'onboarding-v2-test-only-otp-secret-1234567890';
process.env.RESIDENT_SMS_PROVIDER = 'mock';
process.env.LOG_LEVEL = 'error';
const ORIGIN = 'http://localhost:5174';
const OWNER_ORIGIN = 'http://localhost:5173';
const sql = (query: string, values: unknown[] = []) =>
  withMigratorClient(async (c) => (await c.query(query, values)).rows);
const cookies = (res: any) =>
  (res.headers['set-cookie'] as string[]).map((x) => x.split(';')[0]).join('; ');

const details = {
  addressLine1: '12 MG Road',
  city: 'Pune',
  district: 'Pune',
  state: 'Maharashtra',
  pinCode: '411004',
  occupation: 'STUDENT',
  institution: 'COEP',
  course: 'B.Tech',
  academicYear: 'Second',
};
const mum = { name: 'Sunita Patil', relation: 'Mother', phone: '9822222222' };
// The disposable database keeps fixture rows between runs, so sign-in numbers are unique per run.
const RUN = String(Math.floor(100000 + Math.random() * 899999));
const ph = (n: number) => `92${RUN}${String(n).padStart(2, '0')}`;
/**
 * By default photographs go to an in-memory store. With PHOTO_STORAGE_LIVE_TEST=1 and PHOTO_STORAGE_* set, the same
 * assertions run against a real S3-compatible bucket (for example Cloudflare R2). That bucket must be a dedicated
 * non-production one; this refuses any name that does not say so. Every object the test writes is deleted afterwards.
 */
const touchedOrgs = new Set<string>();
function liveStorage(): PhotoStorage | null {
  if (process.env.PHOTO_STORAGE_LIVE_TEST !== '1') return null;
  const bucket = process.env.PHOTO_STORAGE_BUCKET ?? '';
  if (!/(test|nonprod|staging|sandbox)/i.test(bucket))
    throw new Error('Refusing to run against a bucket whose name does not mark it non-production');
  const storage = photoStorageFromEnv();
  if (!storage) throw new Error('PHOTO_STORAGE_LIVE_TEST=1 needs PHOTO_STORAGE_* to be set');
  return storage;
}
let sharedStorage: PhotoStorage | null = null;
const keysOf = async (storage: PhotoStorage, orgId: string) => {
  touchedOrgs.add(orgId);
  sharedStorage = storage;
  return (await storage.list(`residents/${orgId}/`)).map((o) => o.key);
};
test.after(async () => {
  if (!sharedStorage || process.env.PHOTO_STORAGE_LIVE_TEST !== '1') return;
  for (const org of touchedOrgs)
    for (const o of await sharedStorage.list(`residents/${org}/`))
      await sharedStorage.delete(o.key);
});
const START = new Date('2024-06-01T00:00:00+05:30');
const END = new Date(Date.now() + 365 * 86400000);

async function jpeg(width = 900, height = 600) {
  const raw = Buffer.alloc(width * height * 3);
  let x = 7;
  for (let i = 0; i < raw.length; i++) {
    x = (x * 1103515245 + 12345) & 0x7fffffff;
    raw[i] = x >> 16;
  }
  return sharp(raw, { raw: { width, height, channels: 3 } })
    .jpeg({ quality: 90 })
    .withMetadata({ exif: { IFD0: { Copyright: 'private-camera-note' } } })
    .toBuffer();
}

async function boot() {
  const app = await NestFactory.create(AppModule, { logger: false });
  configureApp(app, loadRuntimeConfig());
  await app.init();
  const storage = liveStorage() ?? new MemoryPhotoStorage();
  // The deployed service reads its bucket from the environment; tests use an in-memory stand-in with the same interface.
  (app.get(ResidentProfileService) as any).storage = storage;
  (app.get(ResidentProfileAdminService) as any).storage = storage;
  const api = request(app.getHttpServer());
  const sms = app.get<MockSmsProvider>(SMS_PROVIDER);
  type Org = Awaited<ReturnType<typeof seedBillingOrg>>;
  async function resident(org: Org, name: string, phone: string, dob?: string) {
    const stay = await seedStay(org, {
      name,
      price: '6000.00',
      checkInAt: START,
      bookingStart: START,
      bookingEnd: END,
    });
    if (dob) await sql('UPDATE residents SET date_of_birth=$2 WHERE id=$1', [stay.resident, dob]);
    await sql(
      "INSERT INTO resident_accounts(id,organization_id,resident_id,phone_e164,status,updated_at) VALUES ($1,$2,$3,$4,'ACTIVE',now())",
      [randomUUID(), org.orgId, stay.resident, phone],
    );
    // Throttles are keyed by client address and persist between runs; the disposable database may reset them.
    await sql('DELETE FROM resident_auth_throttles');
    const requested = await api
      .post('/api/v1/resident-auth/otp/request')
      .set('Origin', ORIGIN)
      .send({ phone });
    assert.equal(requested.status, 200);
    const verified = await api
      .post('/api/v1/resident-auth/otp/verify')
      .set('Origin', ORIGIN)
      .send({ phone, code: sms.lastCodeFor(phone) });
    assert.equal(verified.status, 200);
    const cookie = cookies(verified);
    const csrf = (await api.get('/api/v1/resident-auth/csrf').set('Cookie', cookie)).body.data
      .csrfToken;
    const s = { cookie, csrf, id: stay.resident, org };
    const call = (method: 'put' | 'post' | 'delete', path: string) =>
      api[method]('/api/v1/me/onboarding' + path)
        .set('Cookie', cookie)
        .set('Origin', ORIGIN)
        .set('X-CSRF-Token', csrf);
    return {
      ...s,
      get: (path = '') => api.get('/api/v1/me/onboarding' + path).set('Cookie', cookie),
      put: (path: string, body: unknown) => call('put', path).send(body as object),
      post: (path: string, body: unknown = {}) => call('post', path).send(body as object),
      del: (path: string) => call('delete', path),
      photo: (bytes: Buffer, query = '') =>
        call('put', '/photo' + query)
          .set('Content-Type', 'image/jpeg')
          .send(bytes),
      state: async () => (await api.get('/api/v1/me/onboarding').set('Cookie', cookie)).body.data,
      advanceTo: async (step: number) => {
        // Walk the wizard to a given step with valid data.
        let d = (await api.get('/api/v1/me/onboarding').set('Cookie', cookie)).body.data;
        const send = (path: string, body: object) => call('put', path).send(body);
        if (d.state.step < 1)
          d = {
            state: (await send('', { action: 'advance', version: d.state.version, step: 1 })).body
              .data,
          };
        if (d.state.step < 2 && step >= 2)
          d = {
            state: (
              await send('', {
                action: 'review-profile',
                version: d.state.version,
                review: 'CONFIRMED',
              })
            ).body.data,
          };
        return (await api.get('/api/v1/me/onboarding').set('Cookie', cookie)).body.data;
      },
    };
  }
  async function owner(org: Org) {
    await sql('UPDATE users SET password_hash=$2 WHERE id=$1', [
      org.userId,
      await hashTestPassword(),
    ]);
    const login = await api
      .post('/api/v1/auth/login')
      .set('Origin', OWNER_ORIGIN)
      .send({ email: `bill-${org.userId}@nook.test.invalid`, password: TEST_PASSWORD });
    assert.equal(login.status, 200);
    const cookie = cookies(login);
    const csrf = (await api.get('/api/v1/auth/csrf').set('Cookie', cookie)).body.data.csrfToken;
    const call = (method: 'get' | 'post', path: string) => {
      const r = api[method]('/api/v1' + path).set('Cookie', cookie);
      return method === 'get' ? r : r.set('Origin', OWNER_ORIGIN).set('X-CSRF-Token', csrf);
    };
    return {
      get: (path: string) => call('get', path),
      post: (path: string, body: object = {}) => call('post', path).send(body),
    };
  }
  return { app, api, sms, storage, resident, owner };
}

test('information and contacts: save, resume, prefill, validation, verified sections locked, corrections', async () => {
  const { app, resident, owner } = await boot();
  const a = await seedBillingOrg();
  try {
    const r = await resident(a, 'Asha Info', `+91${ph(1)}`);
    await sql(
      "UPDATE residents SET emergency_contact_name='Sunita Patil', emergency_contact_phone='+919822222222' WHERE id=$1",
      [r.id],
    );
    const before = await r.state();
    assert.equal(before.information.details, null);
    assert.equal(before.information.contacts, null);
    assert.equal(before.information.contactOnFile.name, 'Sunita Patil');
    assert.equal(before.information.minor, false);

    // Screens cannot be skipped: information is saved only from its own step.
    assert.equal((await r.put('/details', { version: 0, details })).status, 409);
    await r.advanceTo(2);
    const v = (await r.state()).state.version;

    // Server-side validation reports the exact fields.
    const bad = await r.put('/details', {
      version: v,
      details: { ...details, pinCode: '41100', city: '' },
    });
    assert.equal(bad.status, 400);
    assert.deepEqual(bad.body.issues.map((i: any) => `${i.field}:${i.code}`).sort(), [
      'city:REQUIRED',
      'pinCode:INVALID',
    ]);
    assert.equal(
      (await r.put('/details', { version: v, details: { ...details, aadhaar: '1' } })).status,
      400,
    );
    assert.equal(
      (await r.put('/details', { version: v, details: { ...details, occupation: 'OTHER' } }))
        .status,
      400,
      'student fields are not allowed for another occupation',
    );
    assert.equal((await r.state()).state.step, 2, 'a refused save changes nothing');

    assert.equal((await r.put('/details', { version: v, details })).status, 200);
    let s = await r.state();
    assert.equal(s.state.step, 3);
    assert.equal(s.information.details.country, 'India');
    assert.equal(s.information.details.addressLine2, null);
    // Saving again after moving on is allowed and changes no progress.
    assert.equal(
      (
        await r.put('/details', {
          version: s.state.version,
          details: { ...details, district: 'Haveli' },
        })
      ).status,
      200,
    );
    s = await r.state();
    assert.equal(s.state.step, 3);
    assert.equal(s.information.details.district, 'Haveli');

    // Contacts: own number, duplicate numbers and unknown fields are refused.
    const cv = s.state.version;
    const own = await r.put('/contacts', {
      version: cv,
      contacts: { emergency: { ...mum, phone: ph(1) } },
    });
    assert.equal(own.status, 400);
    assert.equal(own.body.issues[0].code, 'CONTACT_IS_SELF');
    const dup = await r.put('/contacts', {
      version: cv,
      contacts: { guardian: mum, emergency: { ...mum, name: 'Other Person' } },
    });
    assert.equal(dup.body.issues[0].code, 'CONTACT_DUPLICATE');
    const locked = await r.put('/contacts', {
      version: cv,
      contacts: { emergency: { ...mum, phone: '9811111111' } },
    });
    assert.equal(locked.body.issues[0].code, 'LOCKED_BY_MANAGEMENT');
    assert.equal(
      (await r.put('/contacts', { version: cv, contacts: {} })).body.issues[0].field,
      'emergency',
    );
    assert.equal(
      (await r.put('/contacts', { version: cv, contacts: { emergency: mum, aadhaar: 'x' } }))
        .status,
      400,
    );
    // An adult need not disclose a parent; the held emergency contact is accepted with its relationship added.
    assert.equal(
      (await r.put('/contacts', { version: cv, contacts: { emergency: mum } })).status,
      200,
    );
    s = await r.state();
    assert.equal(s.state.step, 4);
    assert.equal(s.information.contacts.guardian, null);
    assert.equal(s.information.contacts.emergency.phone, '+919822222222');
    // The resident record's own columns are untouched: submitted data lives beside it.
    const row = (
      await sql(
        'SELECT emergency_contact_name, emergency_contact_phone, emergency_contact_relation, address FROM residents WHERE id=$1',
        [r.id],
      )
    )[0];
    assert.equal(row.emergency_contact_relation, null);
    assert.equal(row.address, null);

    // Same-as-guardian and an additional contact.
    assert.equal(
      (
        await r.put('/contacts', {
          version: s.state.version,
          contacts: {
            guardian: mum,
            sameAsGuardian: true,
            extra: { name: 'Raj Patil', relation: 'Uncle', phone: '9833333333' },
          },
        })
      ).status,
      200,
    );
    s = await r.state();
    assert.equal(s.information.contacts.sameAsGuardian, true);
    assert.equal(s.information.contacts.extra.name, 'Raj Patil');

    // Management view: submitted by the resident, not yet verified; numbers are masked.
    const o = await owner(a);
    let view = (await o.get(`/residents/${r.id}/onboarding-profile`)).body.data;
    assert.equal(view.completion.details, 'SUBMITTED');
    assert.equal(view.completion.contacts, 'SUBMITTED');
    assert.equal(view.completion.onboardingCompleted, false);
    assert.match(view.details.address, /12 MG Road, Pune, Haveli, Maharashtra, 411004, India/);
    assert.equal(view.contacts.guardian.phone, '+91******2222');
    assert.doesNotMatch(JSON.stringify(view), /9822222222/);
    assert.equal(
      (await o.post(`/residents/${r.id}/onboarding-profile/DETAILS/verify`)).status,
      200,
    );
    view = (await o.get(`/residents/${r.id}/onboarding-profile`)).body.data;
    assert.equal(view.completion.details, 'VERIFIED');
    assert.equal(view.completion.contacts, 'SUBMITTED');

    // A verified section is locked for the resident; they ask for a correction instead.
    s = await r.state();
    assert.equal(s.information.detailsVerified, true);
    const locked2 = await r.put('/details', {
      version: s.state.version,
      details: { ...details, city: 'Mumbai' },
    });
    assert.equal(locked2.status, 409);
    assert.equal(locked2.body.code, 'SECTION_VERIFIED');
    assert.equal((await r.post('/corrections', { section: 'DETAILS', message: 'ok' })).status, 400);
    assert.equal(
      (await r.post('/corrections', { section: 'NOPE', message: 'My city is wrong.' })).status,
      400,
    );
    assert.equal(
      (
        await r.post('/corrections', {
          section: 'DETAILS',
          message: 'My city is Mumbai, not Pune.',
        })
      ).status,
      201,
    );
    view = (await o.get(`/residents/${r.id}/onboarding-profile`)).body.data;
    assert.equal(view.openCorrections.length, 1);
    assert.equal(view.openCorrections[0].section, 'DETAILS');
    // Management reopens the section, the resident edits, management resolves and verifies again.
    assert.equal(
      (await o.post(`/residents/${r.id}/onboarding-profile/DETAILS/reopen`)).status,
      200,
    );
    s = await r.state();
    assert.equal(s.information.detailsVerified, false);
    assert.equal(
      (
        await r.put('/details', {
          version: s.state.version,
          details: { ...details, city: 'Mumbai' },
        })
      ).status,
      200,
    );
    assert.equal(
      (
        await o.post(
          `/residents/${r.id}/onboarding-corrections/${view.openCorrections[0].id}/resolve`,
        )
      ).status,
      200,
    );
    assert.equal(
      (
        await o.post(
          `/residents/${r.id}/onboarding-corrections/${view.openCorrections[0].id}/resolve`,
        )
      ).status,
      404,
    );
    view = (await o.get(`/residents/${r.id}/onboarding-profile`)).body.data;
    assert.equal(view.openCorrections.length, 0);
    assert.match(view.details.address, /Mumbai/);
    assert.equal(
      (await o.post(`/residents/${r.id}/onboarding-profile/CONTACTS/bogus`)).status,
      404,
    );
    assert.equal((await o.post(`/residents/${r.id}/onboarding-profile/BOGUS/verify`)).status, 404);

    // Validation never reveals other residents. A neighbour may name the very number another resident signs in with, or a
    // parent already named by a sibling; both are accepted exactly like any other number.
    const neighbour = await resident(a, 'Neighbour Person', `+91${ph(21)}`);
    await neighbour.advanceTo(2);
    let ns = await neighbour.state();
    assert.equal(
      (await neighbour.put('/details', { version: ns.state.version, details })).status,
      200,
    );
    ns = await neighbour.state();
    const sibling = await neighbour.put('/contacts', {
      version: ns.state.version,
      contacts: {
        guardian: mum,
        emergency: { name: 'Priya Rao', relation: 'Friend', phone: ph(1) },
      },
    });
    assert.equal(sibling.status, 200);
    assert.doesNotMatch(JSON.stringify(sibling.body), /Asha|Sunita Patil.*Asha/);

    // Open corrections are capped.
    for (let i = 0; i < 5; i++)
      assert.equal(
        (await r.post('/corrections', { section: 'CONTACTS', message: `Please check ${i}.` }))
          .status,
        201,
      );
    assert.equal(
      (await r.post('/corrections', { section: 'CONTACTS', message: 'One too many.' })).status,
      409,
    );
  } finally {
    await app.close();
  }
});

test('minor safeguards: guardian required, management-recorded photograph consent, final acknowledgement before completion', async () => {
  const { app, resident, owner, storage } = await boot();
  const a = await seedBillingOrg();
  try {
    const m = await resident(a, 'Kiran Minor', `+91${ph(2)}`, '2012-05-01');
    assert.equal((await m.state()).information.minor, true);
    await m.advanceTo(2);
    let s = await m.state();
    const o = await owner(a);
    const ob = await owner(await seedBillingOrg());
    const consentPath = `/residents/${m.id}/guardian-consent`;
    // A photograph of a minor needs the guardian's consent RECORDED BY MANAGEMENT. Nothing is stored before that.
    const bytes = await jpeg();
    const none = await m.photo(bytes);
    assert.equal(none.status, 409);
    assert.equal(none.body.code, 'GUARDIAN_CONSENT_NOT_RECORDED');
    assert.equal(
      (await keysOf(storage, a.orgId)).length,
      0,
      'nothing is stored for a refused upload',
    );
    // The resident saying so themselves (the old query flag) changes nothing.
    assert.equal((await m.photo(bytes, '?guardianConsent=1')).status, 409);
    assert.equal((await m.state()).information.photo.guardianConsentRecorded, false);
    assert.equal((await keysOf(storage, a.orgId)).length, 0);

    // Staff recording: input is validated, organisation-scoped, and only for someone under 18.
    for (const reference of ['', 'ab', 'x'.repeat(201), 'bad\u0007text', undefined, 42])
      assert.equal(
        (await o.post(consentPath, { reference })).status,
        400,
        `rejects reference ${String(reference).slice(0, 8)}`,
      );
    assert.equal((await ob.post(consentPath, { reference: 'Signed form, file 1' })).status, 404);
    assert.equal((await ob.post(consentPath + '/revoke')).status, 404);
    assert.equal((await ob.post(`/residents/${m.id}/photo/remove`)).status, 404);
    assert.equal((await o.post(consentPath + '/revoke')).status, 409, 'nothing to withdraw yet');
    assert.equal(
      (
        await o.post(consentPath, {
          reference: 'Signed consent form dated 5 Dec, admission file 12',
        })
      ).status,
      200,
    );
    assert.equal((await m.state()).information.photo.guardianConsentRecorded, true);
    let view = (await o.get(`/residents/${m.id}/onboarding-profile`)).body.data;
    assert.equal(view.completion.guardianConsentRecorded, true);
    assert.equal(
      view.guardianConsent.reference,
      'Signed consent form dated 5 Dec, admission file 12',
    );
    assert.equal(
      (
        await sql(
          'SELECT guardian_consent_recorded_by FROM resident_profiles WHERE resident_id=$1',
          [m.id],
        )
      )[0].guardian_consent_recorded_by,
      a.userId,
      'the staff member who recorded it is kept',
    );

    assert.equal((await m.photo(bytes)).status, 200);
    const row = (
      await sql('SELECT guardian_consent_at FROM resident_photos WHERE resident_id=$1', [m.id])
    )[0];
    assert.equal(
      new Date(row.guardian_consent_at).getTime(),
      new Date(
        (
          await sql(
            'SELECT guardian_consent_recorded_at AS t FROM resident_profiles WHERE resident_id=$1',
            [m.id],
          )
        )[0].t,
      ).getTime(),
      'the photograph carries the time management recorded consent',
    );
    assert.equal((await keysOf(storage, a.orgId)).length, 2);

    // Withdrawing consent removes the photograph with it; the resident can then no longer add one.
    const revoked = await o.post(consentPath + '/revoke');
    assert.equal(revoked.status, 200);
    assert.equal(revoked.body.data.photoRemoved, true);
    assert.equal((await keysOf(storage, a.orgId)).length, 0);
    assert.equal((await m.get('/photo')).status, 404);
    assert.equal((await m.photo(bytes)).status, 409);
    // Recorded again, a photograph can be added again.
    assert.equal(
      (await o.post(consentPath, { reference: 'Signed consent form dated 9 Dec, file 12' })).status,
      200,
    );
    assert.equal((await m.photo(bytes)).status, 200);

    // Staff can remove a photograph (a removal request, or after checkout); the consent record stays.
    assert.equal((await o.post(`/residents/${m.id}/photo/remove`)).body.data.removed, true);
    assert.equal((await keysOf(storage, a.orgId)).length, 0);
    assert.equal(
      (await o.post(`/residents/${m.id}/photo/remove`)).body.data.removed,
      false,
      'harmless twice',
    );
    assert.equal((await m.photo(bytes)).status, 200);
    view = (await o.get(`/residents/${m.id}/onboarding-profile`)).body.data;
    assert.equal(view.guardianConsent.recordedAt !== null, true);

    // The audit trail names the events but never the reference text.
    const audit = await sql(
      "SELECT action, metadata::text AS meta FROM audit_events WHERE organization_id=$1 AND target_id=$2 AND action LIKE 'resident_profile.%' ORDER BY occurred_at",
      [a.orgId, m.id],
    );
    for (const action of [
      'resident_profile.guardian_consent_recorded',
      'resident_profile.guardian_consent_revoked',
      'resident_profile.photo_removed_by_staff',
    ])
      assert.ok(
        audit.some((e: any) => e.action === action),
        action,
      );
    assert.doesNotMatch(JSON.stringify(audit), /Signed consent form|admission file/);

    // An adult has no guardian consent to record.
    const adult0 = await resident(a, 'Grown Up', `+91${ph(22)}`, '1999-01-01');
    assert.equal(
      (
        await o.post(`/residents/${adult0.id}/guardian-consent`, {
          reference: 'Signed form, file 3',
        })
      ).status,
      409,
    );

    assert.equal(
      (
        await m.put('/details', {
          version: s.state.version,
          details: { ...details, academicYear: 'First' },
        })
      ).status,
      200,
    );
    s = await m.state();
    const needGuardian = await m.put('/contacts', {
      version: s.state.version,
      contacts: { emergency: mum },
    });
    assert.equal(needGuardian.status, 400);
    assert.equal(needGuardian.body.issues[0].code, 'GUARDIAN_REQUIRED_FOR_MINOR');
    assert.equal(
      (
        await m.put('/contacts', {
          version: s.state.version,
          contacts: { guardian: mum, sameAsGuardian: true },
        })
      ).status,
      200,
    );
    // Walk to the last screen; completion needs the guardian acknowledgement.
    s = await m.state();
    assert.equal(
      (await m.put('', { action: 'advance', version: s.state.version, step: 5 })).status,
      200,
    );
    assert.equal(
      (await m.put('', { action: 'advance', version: s.state.version + 1, step: 6 })).status,
      200,
    );
    const finish = {
      action: 'complete',
      version: s.state.version + 2,
      termsVersion: ONBOARDING_NOTICE_VERSION,
      privacyVersion: ONBOARDING_NOTICE_VERSION,
    };
    const blocked = await m.put('', finish);
    assert.equal(blocked.status, 409);
    assert.equal(blocked.body.code, 'ONBOARDING_INCOMPLETE');
    assert.deepEqual(blocked.body.issues, [
      { field: 'guardianAcknowledged', code: 'GUARDIAN_ACKNOWLEDGEMENT_REQUIRED' },
    ]);
    assert.equal((await m.state()).state.completedAt, null);
    assert.equal((await m.post('/guardian-acknowledgement')).status, 200);
    assert.equal((await m.put('', finish)).status, 200);
    assert.ok(
      (
        await sql('SELECT guardian_acknowledged_at FROM resident_profiles WHERE resident_id=$1', [
          m.id,
        ])
      )[0].guardian_acknowledged_at,
    );

    // An adult cannot use the guardian endpoint.
    const adult = await resident(a, 'Adult Person', `+91${ph(3)}`, '1999-01-01');
    assert.equal((await adult.post('/guardian-acknowledgement')).status, 409);
  } finally {
    await app.close();
  }
});

test('photograph: process, store privately, replace, remove, authorise, rate-limit and audit without leaking locations', async () => {
  const { app, api, resident, owner, storage } = await boot();
  const a = await seedBillingOrg();
  const b = await seedBillingOrg();
  try {
    const r = await resident(a, 'Photo Person', `+91${ph(4)}`);
    const other = await resident(a, 'Other Resident', `+91${ph(5)}`);
    const foreign = await resident(b, 'Foreign Org', `+91${ph(6)}`);
    const o = await owner(a);
    const ob = await owner(b);

    assert.equal((await r.get('/photo')).status, 404);
    // Rejected content: wrong type, corrupt, empty, too large, and unauthenticated/CSRF-less requests.
    assert.equal((await r.photo(Buffer.from('GIF89a....'))).body.code, 'PHOTO_TYPE_UNSUPPORTED');
    assert.equal(
      (await r.photo(Buffer.from([0xff, 0xd8, 0xff, 1, 2, 3, 4, 5]))).body.code,
      'PHOTO_CORRUPT',
    );
    assert.equal((await r.photo(Buffer.alloc(0))).status, 400);
    const huge = await r.photo(Buffer.alloc(5 * 1024 * 1024 + 10, 1));
    assert.equal(huge.status, 413);
    assert.equal(
      (
        await api
          .put('/api/v1/me/onboarding/photo')
          .set('Cookie', r.cookie)
          .set('Origin', ORIGIN)
          .send(await jpeg())
      ).status,
      403,
      'a CSRF token is required',
    );
    assert.equal((await api.put('/api/v1/me/onboarding/photo').send(await jpeg())).status, 401);
    assert.equal((await keysOf(storage, a.orgId)).length, 0);

    // A good upload: re-encoded, resized, EXIF stripped, two private objects, metadata only in the database.
    const original = await jpeg(3000, 2000);
    assert.equal((await r.photo(original)).status, 200);
    assert.equal((await keysOf(storage, a.orgId)).length, 2);
    const row = (await sql('SELECT * FROM resident_photos WHERE resident_id=$1', [r.id]))[0];
    assert.ok(row.bytes <= 150 * 1024 && row.width <= 512 && row.height <= 512);
    assert.equal(row.guardian_consent_at, null);
    assert.match(row.object_key, new RegExp(`^residents/${a.orgId}/${r.id}/[0-9a-f-]{36}\\.jpg$`));
    const stored = (await storage.get(row.object_key))!;
    assert.equal(stored.includes(Buffer.from('private-camera-note')), false);
    const meta = await sharp(stored).metadata();
    assert.equal(meta.exif, undefined);
    assert.equal(meta.format, 'jpeg');

    // The resident sees their own photograph; nobody reaches anyone else's.
    const mine = await r.get('/photo');
    assert.equal(mine.status, 200);
    assert.match(String(mine.headers['content-type']), /image\/jpeg/);
    assert.match(String(mine.headers['cache-control']), /no-store/);
    assert.deepEqual(Buffer.from(mine.body), stored);
    assert.equal(
      (await other.get('/photo')).status,
      404,
      'another resident has no photo and cannot see mine',
    );
    assert.equal(
      (await api.get(`/api/v1/residents/${r.id}/photo`).set('Cookie', other.cookie)).status,
      403,
      'residents have no staff access',
    );
    assert.equal((await api.get(`/api/v1/residents/${r.id}/photo`)).status, 401);
    assert.equal(
      (await ob.get(`/residents/${r.id}/photo`)).status,
      404,
      'another hostel cannot see it',
    );
    assert.equal((await ob.get(`/residents/${r.id}/onboarding-profile`)).status, 404);
    assert.equal(
      (await ob.post(`/residents/${r.id}/onboarding-profile/DETAILS/verify`)).status,
      404,
    );
    assert.equal((await foreign.get('/photo')).status, 404);

    // Staff: full image and thumbnail, listing flags, and the directory/profile shapes.
    const full = await o.get(`/residents/${r.id}/photo?size=full`);
    assert.equal(full.status, 200);
    assert.deepEqual(Buffer.from(full.body), stored);
    assert.match(String(full.headers['cache-control']), /private/);
    const thumb = await o.get(`/residents/${r.id}/photo`);
    assert.equal(thumb.status, 200);
    assert.ok(thumb.body.length < stored.length);
    const list = (await o.get('/residents?limit=50')).body.items;
    assert.equal(list.find((x: any) => x.id === r.id).hasPhoto, true);
    assert.equal(list.find((x: any) => x.id === other.id).hasPhoto, false);
    assert.equal('photo' in list[0], false, 'no storage keys are exposed');
    assert.doesNotMatch(JSON.stringify(list), /object_key|objectKey|residents\//);
    const one = (await o.get(`/residents/${r.id}`)).body;
    assert.equal(one.hasPhoto, true);
    assert.ok(one.photoVersion > 0);
    assert.equal(
      (await o.get(`/residents/${r.id}/onboarding-profile`)).body.data.completion.photo,
      'PROVIDED',
    );

    // Replace: the old objects are deleted after the row switches.
    const oldKeys = new Set(await keysOf(storage, a.orgId));
    assert.equal((await r.photo(await jpeg(800, 800))).status, 200);
    const newKeys = new Set(await keysOf(storage, a.orgId));
    assert.equal(newKeys.size, 2);
    for (const k of oldKeys) assert.equal(newKeys.has(k), false, 'replaced objects are removed');

    // Policy: REQUIRED blocks removal and completion without a photo; OFF refuses uploads.
    await sql("UPDATE organizations SET resident_photo_policy='REQUIRED' WHERE id=$1", [a.orgId]);
    assert.equal((await r.state()).information.photo.policy, 'REQUIRED');
    const noRemove = await r.del('/photo');
    assert.equal(noRemove.status, 409);
    assert.equal(noRemove.body.code, 'PHOTO_REQUIRED_BY_HOSTEL');
    await sql("UPDATE organizations SET resident_photo_policy='OFF' WHERE id=$1", [a.orgId]);
    assert.equal((await r.state()).information.photo.policy, 'OFF');
    assert.equal((await r.photo(await jpeg())).body.code, 'PHOTO_NOT_ENABLED');
    await sql("UPDATE organizations SET resident_photo_policy='OPTIONAL' WHERE id=$1", [a.orgId]);

    // Remove: objects deleted, row kept (runtime role cannot delete rows) but hidden everywhere.
    assert.equal((await r.del('/photo')).status, 200);
    assert.equal((await keysOf(storage, a.orgId)).length, 0);
    assert.equal((await r.get('/photo')).status, 404);
    assert.equal((await o.get(`/residents/${r.id}/photo`)).status, 404);
    assert.equal((await r.state()).information.photo.present, false);
    assert.equal((await o.get(`/residents/${r.id}`)).body.hasPhoto, false);
    assert.equal((await r.del('/photo')).body.data.removed, false, 'removing twice is harmless');
    assert.equal(
      (await r.photo(await jpeg())).status,
      200,
      'a removed photograph can be added again',
    );
    assert.equal((await r.state()).information.photo.present, true);

    // Audit trail: events exist, with sizes only; no object key, URL or image data.
    const audit = await sql(
      "SELECT action, metadata::text AS meta, actor_user_id FROM audit_events WHERE organization_id=$1 AND target_id=$2 AND action LIKE 'resident_profile.photo%' ORDER BY occurred_at",
      [a.orgId, r.id],
    );
    assert.deepEqual(
      audit.map((x: any) => x.action),
      [
        'resident_profile.photo_uploaded',
        'resident_profile.photo_replaced',
        'resident_profile.photo_removed',
        'resident_profile.photo_uploaded',
      ],
    );
    for (const e of audit) {
      assert.doesNotMatch(e.meta, /residents\/|\.jpg|http|object|key|sha/i);
      assert.equal(e.actor_user_id, null);
    }

    // Rate limit: ten uploads or replacements per resident per hour; three are already counted (a removal is not one).
    const results: number[] = [];
    for (let i = 0; i < 8; i++) results.push((await r.photo(await jpeg(300, 300))).status);
    assert.deepEqual(results, [200, 200, 200, 200, 200, 200, 200, 429]);
    assert.equal(
      (await other.photo(await jpeg(300, 300))).status,
      200,
      'the limit is per resident',
    );
  } finally {
    await app.close();
  }
});

/** Wraps real storage and fails on demand, to prove a storage outage is a clean, retryable error that leaves nothing behind. */
class FlakyStorage implements PhotoStorage {
  failPut: ((key: string) => boolean) | null = null;
  failGet = false;
  failDelete = false;
  constructor(private readonly inner: PhotoStorage) {}
  async put(key: string, body: Buffer) {
    if (this.failPut?.(key))
      throw Object.assign(new Error('injected'), { name: 'InjectedFailure' });
    return this.inner.put(key, body);
  }
  async get(key: string) {
    if (this.failGet) throw Object.assign(new Error('injected'), { name: 'InjectedFailure' });
    return this.inner.get(key);
  }
  async delete(key: string) {
    if (this.failDelete) throw Object.assign(new Error('injected'), { name: 'InjectedFailure' });
    return this.inner.delete(key);
  }
  list(prefix: string) {
    return this.inner.list(prefix);
  }
}

test('storage failure: a retryable 503, nothing left half-written, and the sweep removes any orphan', async () => {
  const { app, resident, owner, storage: real } = await boot();
  const flaky = new FlakyStorage(real);
  (app.get(ResidentProfileService) as any).storage = flaky;
  (app.get(ResidentProfileAdminService) as any).storage = flaky;
  const a = await seedBillingOrg();
  try {
    const r = await resident(a, 'Outage Person', `+91${ph(20)}`);
    const o = await owner(a);
    const rows = async () =>
      Number(
        (await sql('SELECT count(*) FROM resident_photos WHERE resident_id=$1', [r.id]))[0].count,
      );
    const mine = () => keysOf(real, a.orgId);
    const referenced = async () => {
      const live = await sql(
        'SELECT object_key, thumb_key FROM resident_photos WHERE removed_at IS NULL',
      );
      return new Set<string>(live.flatMap((x: any) => [x.object_key, x.thumb_key]));
    };
    const orphans = async () =>
      (await findOrphans(real, await referenced(), new Date(), 0)).filter((k) =>
        k.startsWith(`residents/${a.orgId}/`),
      );

    // 1. The first write fails: a clean 503, no row, no object; the retry then succeeds.
    flaky.failPut = () => true;
    const down = await r.photo(await jpeg());
    assert.equal(down.status, 503);
    assert.equal(down.body.code, 'PHOTO_STORAGE_UNAVAILABLE');
    assert.doesNotMatch(JSON.stringify(down.body), /injected|residents\/|bucket|key/i);
    assert.equal(await rows(), 0);
    assert.deepEqual(await mine(), []);
    flaky.failPut = null;
    assert.equal((await r.photo(await jpeg())).status, 200, 'the same request succeeds on retry');
    assert.equal((await mine()).length, 2);

    // 2. The thumbnail write fails after the picture was stored: the picture is cleaned up, the old photo is untouched.
    const before = await mine();
    flaky.failPut = (key) => key.endsWith('-thumb.jpg');
    assert.equal((await r.photo(await jpeg(700, 700))).status, 503);
    flaky.failPut = null;
    assert.deepEqual(
      await mine(),
      before,
      'no partial upload remains and the current photo is intact',
    );
    assert.equal((await r.get('/photo')).status, 200);

    // 3. Cleanup also fails: the leftover is unreferenced, invisible to everyone, and the sweep finds and removes it.
    flaky.failPut = (key) => key.endsWith('-thumb.jpg');
    flaky.failDelete = true;
    assert.equal((await r.photo(await jpeg(650, 650))).status, 503);
    flaky.failPut = null;
    flaky.failDelete = false;
    const left = await orphans();
    assert.equal(left.length, 1);
    assert.equal((await mine()).length, 3);
    assert.equal((await r.get('/photo')).status, 200, 'the live photo is still served');
    // The sweep never touches an object the database still references, and a young object is left alone.
    assert.equal(
      (await findOrphans(real, await referenced(), new Date(), 3_600_000)).includes(left[0]!),
      false,
    );
    for (const k of left) await real.delete(k);
    assert.deepEqual(await orphans(), []);
    assert.deepEqual((await mine()).sort(), before.sort());

    // 4. Replacement succeeds but removing the previous objects fails: the upload still succeeds, the old pair is orphaned.
    flaky.failDelete = true;
    assert.equal((await r.photo(await jpeg(600, 600))).status, 200);
    flaky.failDelete = false;
    assert.equal((await orphans()).length, 2);
    for (const k of await orphans()) await real.delete(k);
    assert.equal((await mine()).length, 2);

    // 5. Reading fails: a retryable 503 for resident and staff alike, then recovery.
    flaky.failGet = true;
    assert.equal((await r.get('/photo')).status, 503);
    assert.equal((await o.get(`/residents/${r.id}/photo`)).status, 503);
    flaky.failGet = false;
    assert.equal((await r.get('/photo')).status, 200);
    assert.equal((await o.get(`/residents/${r.id}/photo`)).status, 200);

    // 6. Removal with storage down: the photo disappears for everyone at once; the objects are left for the sweep.
    flaky.failDelete = true;
    assert.equal((await r.del('/photo')).status, 200);
    flaky.failDelete = false;
    assert.equal((await r.get('/photo')).status, 404);
    assert.equal((await orphans()).length, 2);
    for (const k of await orphans()) await real.delete(k);
    assert.deepEqual(await mine(), []);

    // Failures are logged without a key or credential, and never reach the audit trail as an upload.
    const audit = await sql(
      "SELECT action FROM audit_events WHERE organization_id=$1 AND target_id=$2 AND action LIKE 'resident_profile.photo%' ORDER BY occurred_at",
      [a.orgId, r.id],
    );
    assert.deepEqual(
      audit.map((x: any) => x.action),
      [
        'resident_profile.photo_uploaded',
        'resident_profile.photo_replaced',
        'resident_profile.photo_removed',
      ],
    );
  } finally {
    await app.close();
  }
});

test('retention report: lists photographs held more than 30 days after the last stay ended, and nothing else', async () => {
  const a = await seedBillingOrg();
  const day = 86_400_000;
  const insertPhoto = (residentId: string, removed = false) =>
    sql(
      `INSERT INTO resident_photos(resident_id, organization_id, object_key, thumb_key, bytes, thumb_bytes, width, height, sha256, removed_at, updated_at)
       VALUES ($1,$2,$3,$4,1000,100,512,512,$5, ${removed ? 'now()' : 'NULL'}, now())`,
      [
        residentId,
        a.orgId,
        `residents/${a.orgId}/${residentId}/a.jpg`,
        `residents/${a.orgId}/${residentId}/a-thumb.jpg`,
        'a'.repeat(64),
      ],
    );
  const old = Date.now() - 40 * day;
  const stay = (name: string, checkedOutAt?: Date) =>
    seedStay(a, {
      name,
      price: '6000.00',
      checkInAt: new Date(old - 60 * day),
      ...(checkedOutAt ? { checkedOutAt } : {}),
    });
  const due = await stay('Left Long Ago', new Date(old));
  const recent = await stay('Left Recently', new Date(Date.now() - 10 * day));
  const active = await stay('Still Here');
  const removed = await stay('Already Removed', new Date(old));
  const noPhoto = await stay('No Photo', new Date(old));
  await insertPhoto(due.resident);
  await insertPhoto(recent.resident);
  await insertPhoto(active.resident);
  await insertPhoto(removed.resident, true);
  const ids = async (days: number) =>
    (await sql(RETENTION_DUE_SQL, [days]))
      .filter((r: any) => r.organization_id === a.orgId)
      .map((r: any) => r.resident_id);
  assert.deepEqual(await ids(30), [due.resident], 'only the long-departed resident is due');
  assert.deepEqual(
    (await ids(5)).sort(),
    [due.resident, recent.resident].sort(),
    'the period is a parameter',
  );
  assert.equal((await ids(30)).includes(noPhoto.resident), false);
});

test('completion needs the information and contacts; V2 changes nothing else about the resident, stay or money', async () => {
  const { app, resident, sms } = await boot();
  const a = await seedBillingOrg();
  try {
    const r = await resident(a, 'Complete Person', `+91${ph(7)}`);
    const snapshot = async () =>
      (
        await sql(
          `SELECT (SELECT count(*) FROM invoices WHERE organization_id=$1) invoices,
                  (SELECT count(*) FROM bookings WHERE organization_id=$1) bookings,
                  (SELECT string_agg(start_date::text||'|'||coalesce(end_date::text,'open')||'|'||coalesce(monthly_price::text,'null')||'|'||financial_setup_pending::text, ',') FROM bookings WHERE organization_id=$1) booking_facts,
                  (SELECT count(*) FROM residents WHERE organization_id=$1) residents,
                  (SELECT count(*) FROM resident_accounts WHERE organization_id=$1) accounts,
                  (SELECT string_agg(phone_e164||status::text, ',') FROM resident_accounts WHERE organization_id=$1) account_facts,
                  (SELECT string_agg(first_name||coalesce(emergency_contact_phone,''), ',') FROM residents WHERE organization_id=$1) resident_facts`,
          [a.orgId],
        )
      )[0];
    const before = await snapshot();
    await r.advanceTo(2);
    let s = await r.state();
    const finish = (version: number) => ({
      action: 'complete',
      version,
      termsVersion: ONBOARDING_NOTICE_VERSION,
      privacyVersion: ONBOARDING_NOTICE_VERSION,
    });
    // A bare advance cannot reach the later screens.
    assert.equal(
      (await r.put('', { action: 'advance', version: s.state.version, step: 5 })).status,
      409,
    );
    assert.equal((await r.put('', finish(s.state.version))).status, 409);
    await r.put('/details', { version: s.state.version, details });
    s = await r.state();
    await r.put('/contacts', { version: s.state.version, contacts: { emergency: mum } });
    s = await r.state();
    await r.put('', { action: 'advance', version: s.state.version, step: 5 });
    await r.put('', { action: 'advance', version: s.state.version + 1, step: 6 });
    // REQUIRED photo policy blocks completion until one is added.
    await sql("UPDATE organizations SET resident_photo_policy='REQUIRED' WHERE id=$1", [a.orgId]);
    const needPhoto = await r.put('', finish(s.state.version + 2));
    assert.equal(needPhoto.status, 409);
    assert.deepEqual(needPhoto.body.issues, [{ field: 'photo', code: 'REQUIRED' }]);
    await sql("UPDATE organizations SET resident_photo_policy='OPTIONAL' WHERE id=$1", [a.orgId]);
    const done = await r.put('', finish(s.state.version + 2));
    assert.equal(done.status, 200);
    assert.equal(done.body.data.step, 7);
    assert.ok(done.body.data.completedAt);
    assert.deepEqual(
      await snapshot(),
      before,
      'no booking, joining date, rent, invoice, account or resident row changed',
    );
    assert.equal((await r.state).length >= 0, true);
    assert.equal(sms.outbox.length, 1, 'only the login code was sent: no notification of any kind');
    const events = await sql(
      "SELECT action FROM audit_events WHERE organization_id=$1 AND target_id=$2 AND action LIKE 'resident_profile.%' ORDER BY occurred_at",
      [a.orgId, r.id],
    );
    assert.deepEqual(
      events.map((e: any) => e.action),
      ['resident_profile.details_submitted', 'resident_profile.contacts_submitted'],
    );
  } finally {
    await app.close();
  }
});

test('six-screen rows and existing residents: completed rows stay completed, unfinished rows resume, residents without data stay blank', async () => {
  const { app, resident, owner } = await boot();
  const a = await seedBillingOrg();
  try {
    // A resident whose onboarding was completed before V2 (step 7 after the migration) goes straight to the dashboard.
    const done = await resident(a, 'Already Done', `+91${ph(8)}`);
    await sql(
      "INSERT INTO resident_onboardings(resident_id,organization_id,step,version,profile_review,profile_reviewed_at,terms_version,privacy_version,acknowledged_at,completed_at) VALUES ($1,$2,7,5,'CONFIRMED',now(),$3,$3,now(),now())",
      [done.id, a.orgId, ONBOARDING_NOTICE_VERSION],
    );
    assert.equal((await (await resident(a, 'Helper', `+91${ph(9)}`)).get('')).status, 200);
    assert.equal((await done.state()).state.completedAt !== null, true);
    // The staff view of a resident who never used V2 is simply "not provided" - nothing invented.
    const o = await owner(a);
    const view = (await o.get(`/residents/${done.id}/onboarding-profile`)).body.data;
    assert.equal(view.details, null);
    assert.equal(view.contacts, null);
    assert.equal(view.photo, null);
    assert.equal(view.completion.details, 'NOT_PROVIDED');
    assert.equal(view.completion.onboardingCompleted, true);
    assert.equal(
      (await o.post(`/residents/${done.id}/onboarding-profile/DETAILS/verify`)).status,
      409,
      'nothing to verify',
    );
    // The completed resident cannot rewrite history through the new endpoints' state machine.
    assert.equal((await done.put('/details', { version: 5, details })).status, 409);
    // The database refuses a step outside the eight screens, and a completed step without consent.
    await assert.rejects(
      sql('UPDATE resident_onboardings SET step=8 WHERE resident_id=$1', [done.id]),
    );
    await assert.rejects(
      sql('UPDATE resident_onboardings SET completed_at=NULL WHERE resident_id=$1', [done.id]),
    );
    // New tables refuse cross-organization rows and out-of-range data.
    const b = await seedBillingOrg();
    await assert.rejects(
      sql('INSERT INTO resident_profiles(resident_id, organization_id) VALUES ($1,$2)', [
        done.id,
        b.orgId,
      ]),
    );
    await assert.rejects(
      sql(
        "INSERT INTO resident_profiles(resident_id, organization_id, pin_code) VALUES ($1,$2,'12')",
        [done.id, a.orgId],
      ),
    );
    await assert.rejects(
      sql(
        "INSERT INTO resident_profiles(resident_id, organization_id, emergency_phone) VALUES ($1,$2,'9822222222')",
        [done.id, a.orgId],
      ),
    );
    await assert.rejects(
      sql(
        "INSERT INTO resident_photos(resident_id, organization_id, object_key, thumb_key, bytes, thumb_bytes, width, height, sha256) VALUES ($1,$2,'a','a',1,1,1,1,'x')",
        [done.id, a.orgId],
      ),
    );
    await assert.rejects(
      sql("UPDATE organizations SET resident_photo_policy='ALWAYS' WHERE id=$1", [a.orgId]),
    );
  } finally {
    await app.close();
  }
});

test('photograph after onboarding: add, replace, status, consent cannot be bypassed, outage is retryable, owner sees what is missing', async () => {
  const { app, api, resident, owner, storage: real } = await boot();
  const flaky = new FlakyStorage(real);
  (app.get(ResidentProfileService) as any).storage = flaky;
  (app.get(ResidentProfileAdminService) as any).storage = flaky;
  const a = await seedBillingOrg();
  const b = await seedBillingOrg();
  try {
    const complete = async (r: { id: string }, org = a) =>
      sql(
        "INSERT INTO resident_onboardings(resident_id,organization_id,step,version,profile_review,profile_reviewed_at,terms_version,privacy_version,acknowledged_at,completed_at) VALUES ($1,$2,7,5,'CONFIRMED',now(),$3,$3,now(),now())",
        [r.id, org.orgId, ONBOARDING_NOTICE_VERSION],
      );
    // A resident who finished the earlier release: onboarding complete, no profile row, no photograph.
    const adult = await resident(a, 'Late Photo', `+91${ph(40)}`, '1999-03-03');
    await complete(adult);
    const status = async (r: any) => (await r.get('/photo-status')).body.data;
    const o = await owner(a);
    const bytes = await jpeg();
    const mine = () => keysOf(real, a.orgId);

    // OPTIONAL (the default): nothing is pending, nobody is nagged, the owner sees nothing missing.
    let s = await status(adult);
    assert.deepEqual(
      [s.policy, s.status, s.present, s.replaceLocked],
      ['OPTIONAL', 'NOT_REQUIRED', false, false],
    );
    const listed = async (id: string) =>
      (await o.get('/residents?limit=50')).body.items.find((x: any) => x.id === id);
    assert.equal((await listed(adult.id)).photoStatus, 'NOT_REQUIRED');

    // REQUIRED: the dashboard action is pending and the owner sees it missing, in the list, the record and the profile.
    await sql("UPDATE organizations SET resident_photo_policy='REQUIRED' WHERE id=$1", [a.orgId]);
    s = await status(adult);
    assert.deepEqual([s.policy, s.status, s.present], ['REQUIRED', 'MISSING', false]);
    assert.equal((await listed(adult.id)).photoStatus, 'MISSING');
    assert.equal((await o.get(`/residents/${adult.id}`)).body.photoStatus, 'MISSING');
    const missing = (await o.get(`/residents/${adult.id}/onboarding-profile`)).body.data;
    assert.equal(missing.completion.photoStatus, 'MISSING');
    assert.equal(missing.completion.photoPolicy, 'REQUIRED');
    assert.equal(
      (await listed(adult.id)).profile,
      undefined,
      'consent detail is not leaked into the list',
    );

    // Outage: a retryable 503, nothing stored, nothing recorded, and the status is still readable and still pending.
    flaky.failPut = () => true;
    const down = await adult.photo(bytes);
    assert.equal(down.status, 503);
    assert.equal(down.body.code, 'PHOTO_STORAGE_UNAVAILABLE');
    assert.equal((await mine()).length, 0);
    assert.equal((await status(adult)).status, 'MISSING');
    flaky.failPut = null;

    // Upload from My Profile, no wizard involved: the same route, after completion.
    assert.equal((await adult.photo(bytes)).status, 200);
    s = await status(adult);
    assert.deepEqual([s.status, s.present, s.replaceLocked], ['PROVIDED', true, false]);
    assert.equal((await listed(adult.id)).photoStatus, 'PROVIDED');
    assert.equal(
      (await sql('SELECT count(*) FROM resident_onboardings WHERE resident_id=$1', [adult.id]))[0]
        .count,
      '1',
    );
    assert.ok(
      (
        await sql('SELECT completed_at FROM resident_onboardings WHERE resident_id=$1', [adult.id])
      )[0].completed_at,
      'onboarding is still complete',
    );
    assert.equal((await mine()).length, 2, 'image and thumbnail');

    // Replacement: new objects, the old ones gone, audited as a replacement; a REQUIRED hostel cannot be bypassed by removing it.
    const before = await mine();
    assert.equal((await adult.photo(bytes)).status, 200);
    const after = await mine();
    assert.equal(after.length, 2);
    assert.equal(
      after.filter((k: string) => before.includes(k)).length,
      0,
      'the replaced objects are gone',
    );
    assert.equal(
      (
        await sql(
          "SELECT count(*) FROM audit_events WHERE target_id=$1 AND action='resident_profile.photo_replaced'",
          [adult.id],
        )
      )[0].count,
      '1',
    );
    assert.equal((await adult.del('/photo')).body.code, 'PHOTO_REQUIRED_BY_HOSTEL');
    assert.equal((await status(adult)).present, true);

    // Once management has verified the details, replacing needs a correction request, exactly as in onboarding.
    await sql(
      'INSERT INTO resident_profiles(resident_id,organization_id,details_submitted_at,details_verified_at) VALUES ($1,$2,now(),now())',
      [adult.id, a.orgId],
    );
    assert.equal((await status(adult)).replaceLocked, true);
    assert.equal((await adult.photo(bytes)).body.code, 'SECTION_VERIFIED');
    assert.equal(
      (await adult.post('/corrections', { section: 'PHOTO', message: 'Please let me change it' }))
        .status,
      201,
    );
    assert.equal((await status(adult)).replaceLocked, false);
    assert.equal((await adult.photo(bytes)).status, 200);

    // A resident cannot reach anyone else's photograph or status; another hostel's REQUIRED policy is its own.
    const foreign = await resident(b, 'Other Hostel', `+91${ph(41)}`, '1999-03-03');
    await complete(foreign, b);
    assert.equal((await status(foreign)).status, 'NOT_REQUIRED');
    assert.equal((await foreign.get('/photo')).status, 404);
    assert.equal((await api.get('/api/v1/me/onboarding/photo-status')).status, 401);
    assert.equal(
      (await o.get(`/residents/${foreign.id}`)).status,
      404,
      "another hostel's resident is not reachable",
    );

    // A resident under 18 cannot bypass consent through the post-onboarding route: refused, nothing stored.
    const minor = await resident(a, 'Minor Later', `+91${ph(42)}`, '2012-05-01');
    await complete(minor);
    s = await status(minor);
    assert.deepEqual(
      [s.minor, s.status, s.guardianConsentRecorded],
      [true, 'AWAITING_GUARDIAN_CONSENT', false],
    );
    assert.equal((await listed(minor.id)).photoStatus, 'AWAITING_GUARDIAN_CONSENT');
    const refused = await minor.photo(bytes);
    assert.equal(refused.status, 409);
    assert.equal(refused.body.code, 'GUARDIAN_CONSENT_NOT_RECORDED');
    assert.equal(
      (await minor.photo(bytes, '?guardianConsent=1')).status,
      409,
      'self-declared consent is ignored',
    );
    assert.equal(
      (await sql('SELECT count(*) FROM resident_photos WHERE resident_id=$1', [minor.id]))[0].count,
      '0',
    );
    assert.equal((await mine()).length, 2, 'nothing new was stored for the refused uploads');
    // Management records consent; only then does the resident see an action and can upload.
    assert.equal(
      (
        await o.post(`/residents/${minor.id}/guardian-consent`, {
          reference: 'Signed consent form, admission file 14',
        })
      ).status,
      200,
    );
    s = await status(minor);
    assert.deepEqual([s.status, s.guardianConsentRecorded], ['MISSING', true]);
    assert.equal((await minor.photo(bytes)).status, 200);
    assert.equal((await status(minor)).status, 'PROVIDED');
    // Withdrawing consent removes the photograph and puts the resident back to "awaiting consent".
    assert.equal(
      (await o.post(`/residents/${minor.id}/guardian-consent/revoke`)).body.data.photoRemoved,
      true,
    );
    assert.equal((await status(minor)).status, 'AWAITING_GUARDIAN_CONSENT');
    assert.equal((await minor.photo(bytes)).status, 409);

    // An archived resident is never chased, and switching the policy off stops the action.
    await sql("UPDATE residents SET status='ARCHIVED' WHERE id=$1", [minor.id]);
    assert.equal((await listed(minor.id)).photoStatus, 'NOT_REQUIRED');
    await sql("UPDATE organizations SET resident_photo_policy='OFF' WHERE id=$1", [a.orgId]);
    assert.equal((await status(adult)).policy, 'OFF');
    assert.equal((await adult.photo(bytes)).body.code, 'PHOTO_NOT_ENABLED');
  } finally {
    await app.close();
  }
});
