/* eslint-disable @typescript-eslint/no-explicit-any -- supertest response bodies and pg rows are untyped */
import './helpers/preflight.js';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import test from 'node:test';
import { NestFactory } from '@nestjs/core';
import request from 'supertest';
import { AgreementService } from '../../src/agreement/agreement.service.js';
import { AppModule } from '../../src/app.module.js';
import { configureApp } from '../../src/app.setup.js';
import { loadRuntimeConfig } from '../../src/config.js';
import { MockSmsProvider } from '../../src/resident-auth/sms/mock-sms.provider.js';
import { SMS_PROVIDER } from '../../src/resident-auth/sms/sms.js';
import {
  agreementsAreClean,
  compareAgreements,
  createSnapshot,
  unpackSnapshot,
} from '../../src/resident-self/photo.backup.js';
import { MemoryPhotoStorage } from '../../src/resident-self/photo.storage.js';
import { seedStay } from './helpers/billing-fixtures.js';
import { withMigratorClient } from './helpers/db.js';
import { requireTestDatabaseUrl } from './helpers/env.js';
import { hashTestPassword, TEST_PASSWORD } from './helpers/fixtures.js';

// Digital agreements over real HTTP against the disposable PostgreSQL. Synthetic data only; documents go to an in-memory store.
process.env.APP_ENV = 'test';
process.env.WEB_ORIGIN = 'http://localhost:5173';
process.env.RESIDENT_WEB_ORIGIN = 'http://localhost:5174';
process.env.RESIDENT_OTP_SECRET = 'integration-test-otp-secret-0123456789abcdef';
process.env.RESIDENT_SMS_PROVIDER = 'mock';
process.env.TRUST_PROXY_HOPS = '1';
requireTestDatabaseUrl();

const OWNER_ORIGIN = 'http://localhost:5173';
const RESIDENT_ORIGIN = 'http://localhost:5174';
let app: any;
let server: ReturnType<typeof request>;
let sms: MockSmsProvider;
let passwordHash: string;
const storage = new MemoryPhotoStorage();

const sql = <T = any>(query: string, params: unknown[] = []): Promise<T[]> =>
  withMigratorClient(async (c) => (await c.query(query, params as never[])).rows as T[]);
const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex');
const DAY = 86_400_000;
const ADULT_DOB = '2000-01-15T00:00:00Z';

interface Owner {
  orgId: string;
  userId: string;
  propertyId: string;
  roomId: string;
  cookie: string;
  csrf: string;
}
async function login(email: string): Promise<{ cookie: string; csrf: string }> {
  const res = await server
    .post('/api/v1/auth/login')
    .set('Origin', OWNER_ORIGIN)
    .send({ email, password: TEST_PASSWORD });
  assert.equal(res.status, 200);
  const c = Object.fromEntries(
    (res.headers['set-cookie'] as unknown as string[]).map((x) => x.split(';')[0]!.split('=')),
  );
  const cookie = `nook_session=${c.nook_session}; nook_csrf=${c.nook_csrf}`;
  const csrf = (await server.get('/api/v1/auth/csrf').set('Cookie', cookie)).body.data
    .csrfToken as string;
  return { cookie, csrf };
}
async function newOrg(name: string, role: 'OWNER' | 'PROPERTY_MANAGER' = 'OWNER') {
  const orgId = randomUUID(),
    propertyId = randomUUID(),
    floorId = randomUUID(),
    roomId = randomUUID();
  await sql(`INSERT INTO organizations (id, name, updated_at) VALUES ($1,$2,now())`, [
    orgId,
    `${name} ${orgId.slice(0, 6)}`,
  ]);
  await sql(
    `INSERT INTO properties (id, organization_id, code, name, updated_at) VALUES ($1,$2,$3,'Main House',now())`,
    [propertyId, orgId, `P-${propertyId.slice(0, 8)}`],
  );
  await sql(
    `INSERT INTO floors (id, organization_id, property_id, label, ordinal, updated_at) VALUES ($1,$2,$3,'F',0,now())`,
    [floorId, orgId, propertyId],
  );
  await sql(
    `INSERT INTO rooms (id, organization_id, property_id, floor_id, label, updated_at) VALUES ($1,$2,$3,$4,'R1',now())`,
    [roomId, orgId, propertyId, floorId],
  );
  const member = async (r: 'OWNER' | 'PROPERTY_MANAGER') => {
    const userId = randomUUID();
    const email = `agr-${randomUUID()}@nook.test.invalid`;
    await sql(
      `INSERT INTO users (id, login_identifier, password_hash, display_name, updated_at) VALUES ($1,$2,$3,$4,now())`,
      [userId, email, passwordHash, r === 'OWNER' ? 'Owner Person' : 'Manager Person'],
    );
    await sql(
      `INSERT INTO memberships (id, organization_id, user_id, role, status) VALUES ($1,$2,$3,$4,'ACTIVE')`,
      [randomUUID(), orgId, userId, r],
    );
    return { userId, ...(await login(email)) };
  };
  const o = await member('OWNER');
  const owner: Owner = { orgId, propertyId, roomId, ...o };
  const manager = role === 'OWNER' ? await member('PROPERTY_MANAGER') : null;
  return { owner, manager };
}
const oPost = (o: { cookie: string; csrf: string }, path: string, body: unknown = {}) =>
  server
    .post(`/api/v1${path}`)
    .set('Origin', OWNER_ORIGIN)
    .set('Cookie', o.cookie)
    .set('X-CSRF-Token', o.csrf)
    .send(body as object);
const oPut = (o: { cookie: string; csrf: string }, path: string, body: unknown) =>
  server
    .put(`/api/v1${path}`)
    .set('Origin', OWNER_ORIGIN)
    .set('Cookie', o.cookie)
    .set('X-CSRF-Token', o.csrf)
    .send(body as object);
const oGet = (o: { cookie: string }, path: string) =>
  server.get(`/api/v1${path}`).set('Cookie', o.cookie);

interface Res {
  cookie: string;
  csrf: string;
}
let phoneSeq = 0;
const newPhone = () =>
  `+9198${String(20000000 + Math.floor(Math.random() * 7999999) + phoneSeq++ * 17)
    .padStart(8, '0')
    .slice(-8)}`;
async function residentLogin(owner: Owner, residentId: string): Promise<Res> {
  const phone = newPhone();
  const created = await oPost(owner, '/resident-accounts', { residentId, phone });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  await sql('DELETE FROM resident_auth_throttles');
  const ip = `10.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}`;
  await server
    .post('/api/v1/resident-auth/otp/request')
    .set('Origin', RESIDENT_ORIGIN)
    .set('X-Forwarded-For', ip)
    .send({ phone });
  const res = await server
    .post('/api/v1/resident-auth/otp/verify')
    .set('Origin', RESIDENT_ORIGIN)
    .set('X-Forwarded-For', ip)
    .send({ phone, code: sms.lastCodeFor(phone) });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  const c = Object.fromEntries(
    (res.headers['set-cookie'] as unknown as string[]).map((x) => x.split(';')[0]!.split('=')),
  );
  const cookie = `nook_resident_session=${c.nook_resident_session}; nook_resident_csrf=${c.nook_resident_csrf}`;
  const csrf = (await server.get('/api/v1/resident-auth/csrf').set('Cookie', cookie)).body.data
    .csrfToken as string;
  return { cookie, csrf };
}
const rGet = (s: Res, path: string) => server.get(`/api/v1${path}`).set('Cookie', s.cookie);
const rAccept = (s: Res, id: string, body: unknown) =>
  server
    .post(`/api/v1/me/agreements/${id}/accept`)
    .set('Origin', RESIDENT_ORIGIN)
    .set('Cookie', s.cookie)
    .set('X-CSRF-Token', s.csrf)
    .send(body as object);

/** A confirmed stay with an adult resident, rent and a deposit record, unless told otherwise. */
async function stay(
  o: Owner,
  opts: {
    name?: string;
    dob?: string | null;
    pending?: boolean;
    deposit?: string | null;
    price?: string;
  } = {},
) {
  const s = await seedStay(o, {
    name: opts.name ?? 'Asha',
    price: opts.price ?? '8500.00',
    checkInAt: new Date(Date.now() - 10 * DAY),
  });
  await sql(`UPDATE residents SET last_name='Patil', date_of_birth=$2 WHERE id=$1`, [
    s.resident,
    opts.dob === undefined ? ADULT_DOB : opts.dob,
  ]);
  if (opts.pending)
    await sql(`UPDATE bookings SET financial_setup_pending=true, monthly_price=NULL WHERE id=$1`, [
      s.booking,
    ]);
  if (opts.deposit !== null)
    await sql(
      `INSERT INTO resident_deposits (id, organization_id, booking_id, required_amount) VALUES ($1,$2,$3,$4)`,
      [randomUUID(), o.orgId, s.booking, opts.deposit ?? '17000.00'],
    );
  return { residentId: s.resident, bookingId: s.booking };
}
async function approvedTemplate(
  o: Owner,
  clauses = ['You must be 18 or older.', 'Pay rent on time.'],
) {
  const draft = await oPost(o, '/agreements/templates/draft', { source: 'seed' });
  assert.equal(draft.status, 201, JSON.stringify(draft.body));
  const edit = await oPut(o, `/agreements/templates/${draft.body.id}`, {
    title: 'Hostel stay agreement',
    clauses,
    retentionMonths: null,
  });
  assert.equal(edit.status, 200, JSON.stringify(edit.body));
  const approved = await oPost(o, `/agreements/templates/${draft.body.id}/approve`);
  assert.equal(approved.status, 201, JSON.stringify(approved.body));
  return approved.body;
}
const issue = (o: Owner, bookingId: string, replacesAgreementId?: string) =>
  oPost(o, '/agreements/issue', {
    bookingId,
    ...(replacesAgreementId ? { replacesAgreementId } : {}),
  });

test.before(async () => {
  passwordHash = await hashTestPassword();
  app = await NestFactory.create(AppModule, { logger: false, abortOnError: true });
  configureApp(app, loadRuntimeConfig());
  await app.init();
  await app.listen(0);
  (app.get(AgreementService) as any).storage = storage;
  server = request(`http://localhost:${app.getHttpServer().address().port}`);
  sms = app.get(SMS_PROVIDER) as MockSmsProvider;
  await sql('DELETE FROM login_throttles');
});
test.after(async () => {
  await app?.close();
});

test('wording: owner-only, one draft, immutable once approved, one approved version', async () => {
  const { owner, manager } = await newOrg('Wording');
  // A manager can read but not change wording.
  assert.equal((await oGet(manager!, '/agreements/templates')).status, 200);
  assert.equal(
    (await oPost(manager!, '/agreements/templates/draft', { source: 'seed' })).status,
    403,
  );
  assert.equal((await oGet({ cookie: '' }, '/agreements/templates')).status, 401);

  const draft = await oPost(owner, '/agreements/templates/draft', { source: 'seed' });
  assert.equal(draft.status, 201);
  assert.equal(draft.body.status, 'DRAFT');
  assert.equal(draft.body.versionNo, 1);
  assert.equal(draft.body.clauses.length, 7);
  assert.equal((await oPost(owner, '/agreements/templates/draft', { source: 'seed' })).status, 409);
  assert.equal(
    (await oPost(manager!, `/agreements/templates/${draft.body.id}/approve`)).status,
    403,
  );

  const edited = await oPut(owner, `/agreements/templates/${draft.body.id}`, {
    title: 'Our house agreement',
    clauses: ['Be kind.', 'Pay on time.'],
    retentionMonths: 60,
  });
  assert.equal(edited.status, 200);
  const approved = await oPost(owner, `/agreements/templates/${draft.body.id}/approve`);
  assert.equal(approved.status, 201);
  assert.equal(approved.body.status, 'APPROVED');
  assert.match(approved.body.contentSha256, /^[0-9a-f]{64}$/);
  // Approving again changes nothing.
  const again = await oPost(owner, `/agreements/templates/${draft.body.id}/approve`);
  assert.equal(again.body.approvedAt, approved.body.approvedAt);
  // An approved version cannot be edited through the API ...
  assert.notEqual(
    (
      await oPut(owner, `/agreements/templates/${draft.body.id}`, {
        title: 'Changed',
        clauses: ['x y z'],
      })
    ).status,
    200,
  );
  // ... nor by the database, even as the table owner.
  await assert.rejects(
    sql(`UPDATE agreement_templates SET clauses='["tampered"]'::jsonb WHERE id=$1`, [
      draft.body.id,
    ]),
    /cannot be changed|immutable|23514|Agreement/i,
  );
  await assert.rejects(
    sql(`DELETE FROM agreement_templates WHERE id=$1`, [draft.body.id]),
    /deleted/i,
  );

  // A new version retires the old one.
  const next = await oPost(owner, '/agreements/templates/draft', { source: 'current' });
  assert.equal(next.status, 201);
  assert.equal(next.body.versionNo, 2);
  assert.deepEqual(next.body.clauses, ['Be kind.', 'Pay on time.']);
  assert.equal((await oPost(owner, `/agreements/templates/${next.body.id}/approve`)).status, 201);
  const list = await oGet(owner, '/agreements/templates');
  const by = Object.fromEntries(list.body.templates.map((t: any) => [t.versionNo, t.status]));
  assert.deepEqual(by, { 1: 'RETIRED', 2: 'APPROVED' });
  assert.equal(list.body.templates.filter((t: any) => t.status === 'APPROVED').length, 1);
  // Wording is per hostel: another organization sees none of it.
  const other = await newOrg('Other wording');
  assert.equal((await oGet(other.owner, '/agreements/templates')).body.templates.length, 0);
});

test('issuing is blocked until setup is complete; the database repeats the checks', async () => {
  const { owner } = await newOrg('Blocked');
  const ready = await stay(owner);
  // No approved wording yet.
  const none = await issue(owner, ready.bookingId);
  assert.equal(none.status, 409);
  assert.equal(none.body.code, 'AGREEMENT_NO_APPROVED_TEMPLATE');
  await approvedTemplate(owner);

  const cases: Array<[string, Awaited<ReturnType<typeof stay>>, string]> = [
    [
      'pending setup',
      await stay(owner, { pending: true, deposit: null }),
      'AGREEMENT_FINANCIAL_SETUP_INCOMPLETE',
    ],
    ['no deposit record', await stay(owner, { deposit: null }), 'AGREEMENT_DEPOSIT_MISSING'],
    ['unknown date of birth', await stay(owner, { dob: null }), 'AGREEMENT_RESIDENT_AGE_UNKNOWN'],
    [
      'minor',
      await stay(owner, { dob: new Date(Date.now() - 15 * 365 * DAY).toISOString() }),
      'AGREEMENT_GUARDIAN_WORKFLOW_REQUIRED',
    ],
  ];
  for (const [label, s, code] of cases) {
    const res = await issue(owner, s.bookingId);
    assert.equal(res.status, 409, label);
    assert.equal(res.body.code, code, label);
    const preview = await oGet(owner, `/agreements/preview?bookingId=${s.bookingId}`);
    assert.equal(preview.status, 200);
    assert.equal(preview.body.terms, null, `${label}: no terms are invented`);
    assert.ok(preview.body.blockers.length > 0);
  }
  // A deposit explicitly recorded as 0 is an amount; issuing works.
  const zero = await stay(owner, { deposit: '0.00' });
  assert.equal((await issue(owner, zero.bookingId)).status, 201);
  // The tracker reports the blockers instead of zeros.
  const tracker = await oGet(owner, '/agreements/tracker');
  assert.equal(tracker.status, 200);
  const pendingRow = tracker.body.rows.find((r: any) => r.bookingId === cases[0]![1].bookingId);
  assert.equal(pendingRow.state, 'NOT_ISSUED');
  assert.equal(pendingRow.blockers[0].code, 'AGREEMENT_FINANCIAL_SETUP_INCOMPLETE');
  // Backstop: even a direct insert cannot create an agreement for an incomplete booking.
  const [tpl] = await sql(
    `SELECT id FROM agreement_templates WHERE organization_id=$1 AND status='APPROVED'`,
    [owner.orgId],
  );
  const id = randomUUID();
  await assert.rejects(
    sql(
      `INSERT INTO resident_agreements (id, organization_id, resident_id, booking_id, template_id, agreement_no, status, terms,
         document_key, document_sha256, document_bytes, issued_by_user_id)
       VALUES ($1,$2,$3,$4,$5,1,'ISSUED','{"monthlyRent":"0.00","securityDeposit":"0.00","noticePeriodDays":30}'::jsonb,$6,$7,10,$8)`,
      [
        id,
        owner.orgId,
        cases[0]![1].residentId,
        cases[0]![1].bookingId,
        tpl.id,
        `agreements/${owner.orgId}/${id}.pdf`,
        'a'.repeat(64),
        owner.userId,
      ],
    ),
    /./,
  );
});

test('issue, accept and keep: stored PDF, frozen terms, rent revisions never invalidate', async () => {
  const { owner, manager } = await newOrg('Lifecycle');
  await approvedTemplate(owner);
  const s = await stay(owner);
  const session = await residentLogin(owner, s.residentId);

  // Five simultaneous issue requests produce exactly one agreement.
  const burst = await Promise.all(Array.from({ length: 5 }, () => issue(owner, s.bookingId)));
  assert.ok(
    burst.every((r) => r.status === 201),
    JSON.stringify(burst.map((r) => [r.status, r.body.code, r.body.message])),
  );
  const ids = new Set(burst.map((r) => r.body.id));
  assert.equal(ids.size, 1);
  const agreement = burst[0]!.body;
  assert.equal(agreement.status, 'ISSUED');
  assert.equal(agreement.agreementNo, 1);
  assert.equal(agreement.terms.monthlyRent, '8500.00');
  assert.equal(agreement.terms.securityDeposit, '17000.00');
  assert.equal(agreement.terms.residentName, 'Asha Patil');
  assert.equal(
    (
      await sql(`SELECT count(*)::int AS n FROM resident_agreements WHERE booking_id=$1`, [
        s.bookingId,
      ])
    )[0].n,
    1,
  );
  // Repeating returns the same agreement and stores nothing new.
  assert.equal((await issue(owner, s.bookingId)).body.id, agreement.id);
  const keys = (await storage.list(`agreements/${owner.orgId}/`)).map((o) => o.key);
  assert.deepEqual(keys, [`agreements/${owner.orgId}/${agreement.id}.pdf`]);
  assert.equal(storage.types.get(keys[0]!), 'application/pdf');

  // Staff download: private, PDF, hash matches the recorded fingerprint.
  const doc = await oGet(manager!, `/agreements/${agreement.id}/document`)
    .buffer(true)
    .parse((res, cb) => {
      const chunks: Buffer[] = [];
      res.on('data', (c: Buffer) => chunks.push(c));
      res.on('end', () => cb(null, Buffer.concat(chunks)));
    });
  assert.equal(doc.status, 200);
  assert.match(String(doc.headers['content-type']), /application\/pdf/);
  assert.match(String(doc.headers['cache-control']), /no-store/);
  assert.equal(sha(doc.body as Buffer), agreement.documentSha256);
  assert.equal((doc.body as Buffer).subarray(0, 5).toString(), '%PDF-');
  assert.equal((await server.get(`/api/v1/agreements/${agreement.id}/document`)).status, 401);

  // Resident reading.
  const list = await rGet(session, '/me/agreements');
  assert.equal(list.status, 200);
  assert.equal(list.body.data.length, 1);
  const detail = await rGet(session, `/me/agreements/${agreement.id}`);
  assert.equal(detail.body.data.canAccept, true);
  assert.ok(detail.body.data.clauses.length >= 1);

  // Wrong name, missing confirmation, staff session, unauthenticated: all refused.
  const wrong = await rAccept(session, agreement.id, { typedName: 'Someone Else', confirm: true });
  assert.equal(wrong.status, 400);
  assert.equal(wrong.body.code, 'AGREEMENT_NAME_MISMATCH');
  assert.equal((await rAccept(session, agreement.id, { typedName: 'Asha Patil' })).status, 400);
  assert.equal(
    (
      await rAccept({ cookie: '', csrf: '' }, agreement.id, {
        typedName: 'Asha Patil',
        confirm: true,
      })
    ).status,
    401,
  );
  assert.equal(
    (
      await rAccept({ ...session, csrf: 'wrong' }, agreement.id, {
        typedName: 'Asha Patil',
        confirm: true,
      })
    ).status,
    403,
  );
  assert.equal(
    (await sql(`SELECT status FROM resident_agreements WHERE id=$1`, [agreement.id]))[0].status,
    'ISSUED',
  );

  // Simultaneous acceptance: one acceptance, one audit event.
  const accepts = await Promise.all(
    Array.from({ length: 5 }, () =>
      rAccept(session, agreement.id, { typedName: '  asha   PATIL ', confirm: true }),
    ),
  );
  assert.ok(
    accepts.every((r) => r.status === 201 || r.status === 200),
    JSON.stringify(accepts.map((r) => r.body)),
  );
  assert.equal(new Set(accepts.map((r) => r.body.data.acceptedAt)).size, 1);
  const [row] = await sql(`SELECT * FROM resident_agreements WHERE id=$1`, [agreement.id]);
  assert.equal(row.status, 'ACCEPTED');
  assert.equal(row.accepted_name, 'asha PATIL'); // as typed, spaces tidied
  assert.ok(row.accepted_by_account_id);
  const audits = await sql(
    `SELECT metadata FROM audit_events WHERE target_id=$1 AND action='agreement.accepted'`,
    [agreement.id],
  );
  assert.equal(audits.length, 1);
  const auditText = JSON.stringify(audits[0].metadata) + JSON.stringify(row);
  assert.doesNotMatch(auditText, /ip_address|ipAddress|user.?agent|fingerprint|"ip"/i);
  assert.equal(audits[0].metadata.documentSha256, agreement.documentSha256);

  // Accepted evidence and frozen terms cannot be changed, even by the table owner.
  for (const stmt of [
    `UPDATE resident_agreements SET status='ISSUED' WHERE id=$1`,
    `UPDATE resident_agreements SET accepted_name='Forged Name' WHERE id=$1`,
    `UPDATE resident_agreements SET document_sha256='${'b'.repeat(64)}' WHERE id=$1`,
    `UPDATE resident_agreements SET terms='{"monthlyRent":"1.00","securityDeposit":"1.00","noticePeriodDays":1}'::jsonb WHERE id=$1`,
    `DELETE FROM resident_agreements WHERE id=$1`,
  ])
    await assert.rejects(sql(stmt, [agreement.id]), /./, stmt);

  // A rent revision never changes or invalidates the accepted agreement; it raises a review hint.
  await sql(`UPDATE bookings SET monthly_price='9500.00' WHERE id=$1`, [s.bookingId]);
  const after = await oGet(owner, `/agreements/booking/${s.bookingId}`);
  assert.equal(after.body.agreements[0].status, 'ACCEPTED');
  assert.equal(after.body.agreements[0].terms.monthlyRent, '8500.00');
  assert.ok(after.body.needsReview.length >= 1);
  assert.equal((await oGet(owner, '/agreements/tracker')).body.summary.needsReview, 1);
  // Issuing the same stay again does not silently replace it.
  const clash = await issue(owner, s.bookingId);
  assert.equal(clash.status, 409);
  assert.equal(clash.body.code, 'AGREEMENT_ALREADY_CURRENT');
  assert.equal(
    (await oPost(owner, `/agreements/${agreement.id}/withdraw`, { reason: 'No longer needed' }))
      .status,
    409,
  );
  // A deliberate new version supersedes it and keeps the original document and evidence.
  const v2 = await issue(owner, s.bookingId, agreement.id);
  assert.equal(v2.status, 201, JSON.stringify(v2.body));
  assert.equal(v2.body.agreementNo, 2);
  assert.equal(v2.body.terms.monthlyRent, '9500.00');
  const hist = await oGet(owner, `/agreements/booking/${s.bookingId}`);
  assert.deepEqual(
    hist.body.agreements.map((a: any) => a.status),
    ['ISSUED', 'SUPERSEDED'],
  );
  assert.equal(hist.body.agreements[1].acceptedName, row.accepted_name);
  assert.equal((await storage.list(`agreements/${owner.orgId}/`)).length, 2);
  const residentHistory = await rGet(session, '/me/agreements');
  assert.deepEqual(
    residentHistory.body.data.map((a: any) => a.status),
    ['ISSUED', 'SUPERSEDED'],
  );
  // The replaced agreement cannot be accepted any more.
  const stale = await rAccept(session, agreement.id, { typedName: 'Asha Patil', confirm: true });
  assert.equal(stale.status, 409);
  assert.equal(stale.body.code, 'AGREEMENT_NOT_OPEN');
  // Tracker counts.
  const t = await oGet(owner, '/agreements/tracker');
  assert.equal(t.body.rows.find((r: any) => r.bookingId === s.bookingId).state, 'WAITING');
  assert.equal(t.body.hasApprovedTemplate, true);
});

test('withdrawing: only an open agreement, and residents no longer see it', async () => {
  const { owner } = await newOrg('Withdraw');
  await approvedTemplate(owner);
  const s = await stay(owner);
  const session = await residentLogin(owner, s.residentId);
  const a = (await issue(owner, s.bookingId)).body;
  assert.equal((await oPost(owner, `/agreements/${a.id}/withdraw`, { reason: 'x' })).status, 400);
  const w = await oPost(owner, `/agreements/${a.id}/withdraw`, { reason: 'Issued by mistake' });
  assert.equal(w.status, 201, JSON.stringify(w.body));
  assert.equal(w.body.status, 'WITHDRAWN');
  assert.equal((await rGet(session, '/me/agreements')).body.data.length, 0);
  assert.equal((await rGet(session, `/me/agreements/${a.id}`)).status, 404);
  assert.equal(
    (await rAccept(session, a.id, { typedName: 'Asha Patil', confirm: true })).status,
    404,
  );
  // A fresh agreement can be issued afterwards (the withdrawn one is history).
  const b = await issue(owner, s.bookingId);
  assert.equal(b.status, 201);
  assert.equal(b.body.agreementNo, 2);
});

test('tenant isolation and document access', async () => {
  const A = await newOrg('Isolation A');
  const B = await newOrg('Isolation B');
  await approvedTemplate(A.owner);
  await approvedTemplate(B.owner);
  const sa = await stay(A.owner, { name: 'Alice' });
  const sb = await stay(B.owner, { name: 'Bela' });
  const sessionA = await residentLogin(A.owner, sa.residentId);
  const sessionB = await residentLogin(B.owner, sb.residentId);
  const agA = (await issue(A.owner, sa.bookingId)).body;
  const agB = (await issue(B.owner, sb.bookingId)).body;

  // Staff of B cannot see, preview, issue for or download anything of A.
  assert.equal((await oGet(B.owner, `/agreements/${agA.id}`)).status, 404);
  assert.equal((await oGet(B.owner, `/agreements/${agA.id}/document`)).status, 404);
  assert.equal((await oGet(B.owner, `/agreements/booking/${sa.bookingId}`)).status, 404);
  assert.equal((await oGet(B.owner, `/agreements/preview?bookingId=${sa.bookingId}`)).status, 404);
  assert.equal((await issue(B.owner, sa.bookingId)).status, 404);
  assert.equal(
    (await oPost(B.owner, `/agreements/${agA.id}/withdraw`, { reason: 'Hostile attempt' })).status,
    404,
  );
  const trackerB = await oGet(B.owner, '/agreements/tracker');
  assert.ok(trackerB.body.rows.every((r: any) => r.bookingId !== sa.bookingId));
  // Residents see only their own.
  assert.equal((await rGet(sessionB, `/me/agreements/${agA.id}`)).status, 404);
  assert.equal((await rGet(sessionB, `/me/agreements/${agA.id}/document`)).status, 404);
  assert.equal(
    (await rAccept(sessionB, agA.id, { typedName: 'Alice Patil', confirm: true })).status,
    404,
  );
  assert.equal((await rGet(sessionA, `/me/agreements/${agB.id}`)).status, 404);
  assert.deepEqual(
    (await rGet(sessionA, '/me/agreements')).body.data.map((x: any) => x.id),
    [agA.id],
  );
  // A staff cookie is not a resident session and the other way round.
  assert.equal(
    (await server.get('/api/v1/me/agreements').set('Cookie', A.owner.cookie)).status,
    401,
  );
  assert.ok(
    [401, 403].includes((await oGet({ cookie: sessionA.cookie }, '/agreements/tracker')).status),
  );
  // Another hostel's resident record cannot be named in an issue request even with a real id.
  assert.equal(
    (await oPost(A.owner, '/agreements/issue', { bookingId: sb.bookingId })).status,
    404,
  );

  // Resident download works and is integrity-checked.
  const ok = await rGet(sessionA, `/me/agreements/${agA.id}/document`);
  assert.equal(ok.status, 200);
  assert.match(String(ok.headers['content-type']), /application\/pdf/);
  const key = `agreements/${A.owner.orgId}/${agA.id}.pdf`;
  const original = (await storage.get(key))!;
  await storage.put(key, Buffer.concat([original, Buffer.from('tampered')]), 'application/pdf');
  const corrupt = await rGet(sessionA, `/me/agreements/${agA.id}/document`);
  assert.equal(corrupt.status, 500);
  assert.doesNotMatch(JSON.stringify(corrupt.body), /tampered|sha256|agreements\//);
  await storage.delete(key);
  assert.equal((await oGet(A.owner, `/agreements/${agA.id}/document`)).status, 404);
  await storage.put(key, original, 'application/pdf');
  assert.equal((await oGet(A.owner, `/agreements/${agA.id}/document`)).status, 200);
  // The database blocks cross-tenant references too.
  await assert.rejects(
    sql(`UPDATE resident_agreements SET resident_id=$2 WHERE id=$1`, [agA.id, sb.residentId]),
    /./,
  );
});

test('existing records are untouched and no document key can leave the agreements prefix', async () => {
  const { owner } = await newOrg('Prefix');
  await approvedTemplate(owner);
  const s = await stay(owner);
  const a = (await issue(owner, s.bookingId)).body;
  const [row] = await sql(`SELECT document_key FROM resident_agreements WHERE id=$1`, [a.id]);
  assert.equal(row.document_key, `agreements/${owner.orgId}/${a.id}.pdf`);
  const [tpl] = await sql(
    `SELECT id FROM agreement_templates WHERE organization_id=$1 AND status='APPROVED'`,
    [owner.orgId],
  );
  const s2 = await stay(owner);
  const id = randomUUID();
  await assert.rejects(
    sql(
      `INSERT INTO resident_agreements (id, organization_id, resident_id, booking_id, template_id, agreement_no, status, terms,
         document_key, document_sha256, document_bytes, issued_by_user_id)
       VALUES ($1,$2,$3,$4,$5,1,'ISSUED','{"monthlyRent":"1.00","securityDeposit":"1.00","noticePeriodDays":30}'::jsonb,$6,$7,10,$8)`,
      [
        id,
        owner.orgId,
        s2.residentId,
        s2.bookingId,
        tpl.id,
        `residents/${owner.orgId}/${id}.jpg`,
        'a'.repeat(64),
        owner.userId,
      ],
    ),
    /document|check/i,
  );
});

test('backup recovery: every recorded agreement document is restored and its hash verifies', async () => {
  const { owner } = await newOrg('Recovery');
  await approvedTemplate(owner);
  const a = await stay(owner, { name: 'Dev' });
  const b = await stay(owner, { name: 'Esha' });
  const first = (await issue(owner, a.bookingId)).body;
  const second = (await issue(owner, b.bookingId)).body;
  // A replaced agreement is still recorded, so its document must be backed up too.
  await sql(`UPDATE bookings SET monthly_price='9100.00' WHERE id=$1`, [a.bookingId]);
  const replacement = (await issue(owner, a.bookingId, first.id)).body;

  const backup = new MemoryPhotoStorage();
  const encrypt = async (bytes: Buffer) => Buffer.from(bytes).reverse(); // stands in for age in this logic test
  const result = await createSnapshot(storage, backup, encrypt);
  const sealed = (await backup.get(result.snapshotKey))!;
  const restored = unpackSnapshot(Buffer.from(sealed).reverse());
  const rows = await sql(
    `SELECT document_key, document_sha256 FROM resident_agreements WHERE organization_id=$1`,
    [owner.orgId],
  );
  assert.equal(rows.length, 3);
  const clean = compareAgreements(restored, rows);
  assert.equal(clean.matching, 3, JSON.stringify(clean));
  assert.equal(agreementsAreClean(clean), true);
  for (const id of [first.id, second.id, replacement.id])
    assert.ok(restored.some((e) => e.key === `agreements/${owner.orgId}/${id}.pdf`));
  // Recovery that loses or alters a document is reported, not ignored.
  const lost = restored.filter((e) => !e.key.endsWith(`${second.id}.pdf`));
  assert.equal(agreementsAreClean(compareAgreements(lost, rows)), false);
  const altered = restored.map((e) =>
    e.key.endsWith(`${first.id}.pdf`) ? { ...e, bytes: Buffer.from('not the document') } : e,
  );
  assert.equal(agreementsAreClean(compareAgreements(altered, rows)), false);
});
