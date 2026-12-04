/* eslint-disable @typescript-eslint/no-explicit-any -- supertest response bodies are untyped */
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

// One organization (the victim) builds real records through the API. A second organization (the attacker), with its own
// owner session, then uses the victim's identifiers on every route. Three things must hold: each attempt is refused,
// no list or report mentions anything of the victim's, and the victim's rows are byte-for-byte unchanged.
// All data is synthetic.
process.env.APP_ENV = 'test';
process.env.WEB_ORIGIN = 'http://localhost:5173';
process.env.CORRECTION_RECEIPT_SECRET = 'integration-test-receipt-secret-0123456789';
// Resident accounts can only be provisioned while the portal is configured. The mock provider sends nothing.
process.env.RESIDENT_WEB_ORIGIN = 'http://localhost:5174';
process.env.RESIDENT_OTP_SECRET = 'integration-test-otp-secret-0123456789abcdef';
process.env.RESIDENT_SMS_PROVIDER = 'mock';
requireTestDatabaseUrl();
const ORIGIN = 'http://localhost:5173';
const MARK = `Victim${randomUUID().slice(0, 8)}`;

type Method = 'get' | 'post' | 'put' | 'patch' | 'delete';
interface Org {
  orgId: string;
  headers: Record<string, string>;
}

let app: any;
let server: ReturnType<typeof request>;
let victim: Org;
let attacker: Org;
/** Identifiers of the victim's records. */
const v: Record<string, string> = {};
/** Identifiers of the attacker's own records, used to try mixing own and foreign references. */
const own: Record<string, string> = {};

const day = (offset: number) =>
  new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);
const instant = (offset: number) => new Date(Date.now() + offset * 86_400_000).toISOString();
const month = () => day(0).slice(0, 7);

function call(org: Org, method: Method, path: string, body?: object) {
  const client = server as any;
  const r = client[method](`/api/v1${path}`).set(org.headers).set('Idempotency-Key', randomUUID());
  return body === undefined ? r : r.send(body);
}

async function ok(org: Org, method: Method, path: string, body?: object): Promise<any> {
  const res = await call(org, method, path, body);
  assert.ok(
    res.status >= 200 && res.status < 300,
    `setup ${method.toUpperCase()} ${path} -> ${res.status} ${JSON.stringify(res.body).slice(0, 200)}`,
  );
  return res.body?.data ?? res.body;
}

async function newOrg(label: string): Promise<Org> {
  const orgId = randomUUID();
  const userId = randomUUID();
  const email = `iso-${label}-${randomUUID()}@nook.test.invalid`;
  const passwordHash = await hashTestPassword();
  await withMigratorClient(async (c) => {
    await c.query('BEGIN');
    await c.query(`INSERT INTO organizations (id, name, updated_at) VALUES ($1,$2,now())`, [
      orgId,
      `Isolation ${label}`,
    ]);
    await c.query(
      `INSERT INTO users (id, login_identifier, password_hash, display_name, updated_at) VALUES ($1,$2,$3,$4,now())`,
      [userId, email, passwordHash, `Owner ${label}`],
    );
    await c.query(
      `INSERT INTO memberships (id, organization_id, user_id, role, status) VALUES ($1,$2,$3,'OWNER','ACTIVE')`,
      [randomUUID(), orgId, userId],
    );
    await c.query('COMMIT');
  });
  const res = await server
    .post('/api/v1/auth/login')
    .set('Origin', ORIGIN)
    .send({ email, password: TEST_PASSWORD })
    .expect(200);
  const set = res.headers['set-cookie'] as unknown as string[];
  const session = set.find((c) => c.startsWith('nook_session='))!.split(';')[0]!;
  const csrf = set.find((c) => c.startsWith('nook_csrf='))!.split(';')[0]!;
  return {
    orgId,
    headers: {
      Origin: ORIGIN,
      Cookie: `${session}; ${csrf}`,
      'x-csrf-token': csrf.slice('nook_csrf='.length),
    },
  };
}

async function buildInventory(org: Org, into: Record<string, string>, name: string) {
  into.property = (
    await ok(org, 'post', '/properties', {
      code: `I-${randomUUID().slice(0, 8)}`,
      name: `${name} Property`,
    })
  ).id;
  into.floor = (
    await ok(org, 'post', `/properties/${into.property}/floors`, {
      label: `${name} F`,
      ordinal: 0,
    })
  ).id;
  into.room = (
    await ok(org, 'post', `/properties/${into.property}/rooms`, {
      label: `${name} R`,
      floorId: into.floor,
    })
  ).id;
  into.bed = (
    await ok(org, 'post', `/rooms/${into.room}/beds`, {
      label: `${name} B1`,
      operationalStatus: 'IN_SERVICE',
    })
  ).id;
  into.spareBed = (
    await ok(org, 'post', `/rooms/${into.room}/beds`, {
      label: `${name} B2`,
      operationalStatus: 'IN_SERVICE',
    })
  ).id;
  into.resident = (
    await ok(org, 'post', '/residents', { firstName: name, lastName: 'Synthetic' })
  ).id;
}

/** Every row of every tenant table that belongs to one organization, as one digest per table. */
async function snapshot(orgId: string): Promise<Record<string, string>> {
  return withMigratorClient(async (c) => {
    const tables = await c.query<{ table_name: string }>(
      `SELECT c.table_name FROM information_schema.columns c
       JOIN information_schema.tables t USING (table_schema, table_name)
       WHERE c.table_schema='public' AND c.column_name='organization_id' AND t.table_type='BASE TABLE'
       ORDER BY 1`,
    );
    const out: Record<string, string> = {};
    for (const { table_name } of tables.rows) {
      const r = await c.query<{ digest: string }>(
        `SELECT count(*)::text || ':' || coalesce(md5(string_agg(t::text, '|' ORDER BY t::text)),'') AS digest
         FROM "${table_name}" t WHERE organization_id = $1`,
        [orgId],
      );
      out[table_name] = r.rows[0]!.digest;
    }
    return out;
  });
}

/** Tables in which the attacker's own rows mention any identifier of the victim's. */
async function foreignReferences(): Promise<string[]> {
  const tables = Object.keys(await snapshot(attacker.orgId));
  const ids = Object.values(v);
  return withMigratorClient(async (c) => {
    const found: string[] = [];
    for (const table of tables) {
      // Audit events may record the identifier that was refused; they are the attacker's own trail.
      if (table === 'audit_events') continue;
      const r = await c.query(
        `SELECT 1 FROM "${table}" t WHERE organization_id = $1 AND t::text ~ $2 LIMIT 1`,
        [attacker.orgId, ids.join('|')],
      );
      if (r.rowCount) found.push(table);
    }
    return found;
  });
}

test.before(async () => {
  app = await NestFactory.create(AppModule, { abortOnError: true });
  app.setGlobalPrefix('api/v1');
  await app.init();
  await app.listen(0);
  server = request(`http://localhost:${app.getHttpServer().address().port}`);
  victim = await newOrg('victim');
  attacker = await newOrg('attacker');
  await buildInventory(victim, v, MARK);
  await buildInventory(attacker, own, 'Attacker');

  v.booking = (
    await ok(victim, 'post', '/bookings', {
      residentId: v.resident,
      bedId: v.bed,
      startDate: day(0),
      endDate: day(200),
      monthlyPrice: 6000,
    })
  ).id;
  await ok(victim, 'put', `/bookings/${v.booking}`, { status: 'CONFIRMED' });
  v.admission = (
    await ok(victim, 'post', '/admissions', { bookingId: v.booking, admissionDate: day(0) })
  ).id;
  await ok(victim, 'put', `/admissions/${v.admission}`, { status: 'ADMITTED' });
  v.checkIn = (await ok(victim, 'post', '/check-ins', { admissionId: v.admission })).id;
  const invoice = await ok(victim, 'post', '/finance/invoices', {
    residentId: v.resident,
    bookingId: v.booking,
    month: month(),
  });
  v.invoice = invoice.id;
  await ok(victim, 'post', `/finance/invoices/${v.invoice}/issue`, {});
  const paid = await ok(victim, 'post', '/finance/payments', {
    invoiceId: v.invoice,
    amount: '1000',
    method: 'UPI',
    reference: `${MARK}-UPI`,
    receivedAt: instant(0),
  });
  v.payment = paid.payment?.id ?? paid.id;
  const deposit = await ok(victim, 'put', `/bookings/${v.booking}/deposit`, {
    requiredAmount: '5000',
  });
  v.deposit = deposit.id ?? deposit.deposit?.id;
  v.enquiry = (
    await ok(victim, 'post', '/enquiries', {
      firstName: MARK,
      lastName: 'Lead',
      phone: '9800000011',
      source: 'WALK_IN',
    })
  ).id;
  await ok(victim, 'post', `/enquiries/${v.enquiry}/follow-ups`, {
    followUpAt: instant(1),
    notes: `${MARK} follow up`,
  });
  v.residentWithPhone = (
    await ok(victim, 'post', '/residents', {
      firstName: MARK,
      lastName: 'Portal',
      phone: '9800000012',
    })
  ).id;
  v.account = (
    await ok(victim, 'post', '/resident-accounts', { residentId: v.residentWithPhone })
  ).id;
  v.proposal = (
    await ok(victim, 'post', '/corrections', {
      targetType: 'RESIDENT',
      targetId: v.resident,
      fieldKey: 'firstName',
      proposedValue: `${MARK}x`,
      reason: 'Synthetic isolation fixture',
      effectiveAt: instant(0),
    })
  ).id;
  for (const [name, id] of Object.entries(v)) assert.match(String(id), /^[0-9a-f-]{36}$/, name);
});

test.after(async () => {
  await app?.close();
});

type Attack = [Method, string, object?];

/** Every route that names a record, aimed at the victim's identifiers with an otherwise valid request. */
function attacks(): Attack[] {
  const reason = 'Synthetic cross organization attempt';
  return [
    // reads
    ['get', `/residents/${v.resident}`],
    ['get', `/residents/${v.resident}/history`],
    ['get', `/residents/${v.resident}/stay-summary`],
    ['get', `/properties/${v.property}`],
    ['get', `/properties/${v.property}/floors`],
    ['get', `/properties/${v.property}/rooms`],
    ['get', `/properties/${v.property}/dashboard`],
    ['get', `/rooms/${v.room}/beds`],
    ['get', `/bookings/${v.booking}`],
    ['get', `/bookings/${v.booking}/deposit`],
    ['get', `/residents/${v.resident}/deposits`],
    ['get', `/admissions/${v.admission}`],
    ['get', `/check-ins/${v.checkIn}`],
    ['get', `/enquiries/${v.enquiry}`],
    ['get', `/enquiries/${v.enquiry}/follow-ups`],
    ['get', `/finance/invoices/${v.invoice}`],
    ['get', `/finance/invoices/${v.invoice}/receipt`],
    ['get', `/corrections/${v.proposal}`],
    ['get', `/transfers/history?residentId=${v.resident}`],
    // updates
    ['put', `/residents/${v.resident}`, { firstName: 'Changed' }],
    ['patch', `/properties/${v.property}`, { name: 'Changed' }],
    ['patch', `/floors/${v.floor}`, { label: 'Changed' }],
    ['patch', `/rooms/${v.room}`, { label: 'Changed' }],
    ['patch', `/beds/${v.spareBed}`, { label: 'Changed' }],
    ['put', `/bookings/${v.booking}`, { notes: 'changed' }],
    ['post', `/bookings/${v.booking}/extend`, { newEndDate: day(250), reason }],
    ['put', `/bookings/${v.booking}/deposit`, { requiredAmount: '1' }],
    ['put', `/admissions/${v.admission}`, { notes: 'changed' }],
    ['put', `/check-ins/${v.checkIn}`, { notes: 'changed' }],
    ['put', `/enquiries/${v.enquiry}`, { notes: 'changed' }],
    // writes
    ['post', `/properties/${v.property}/floors`, { label: 'X', ordinal: 5 }],
    ['post', `/properties/${v.property}/rooms`, { label: 'X', floorId: v.floor }],
    [
      'post',
      `/properties/${v.property}/rooms/bulk`,
      {
        rooms: [
          {
            floorId: v.floor,
            label: 'X1',
            beds: [{ label: 'A', operationalStatus: 'IN_SERVICE' }],
          },
        ],
        dryRun: true,
      },
    ],
    ['post', `/rooms/${v.room}/beds`, { label: 'X', operationalStatus: 'IN_SERVICE' }],
    ['post', `/check-ins/${v.checkIn}/check-out`, {}],
    ['post', `/enquiries/${v.enquiry}/follow-ups`, { followUpAt: instant(2), notes: 'x' }],
    ['post', `/enquiries/${v.enquiry}/convert`, {}],
    ['post', `/finance/invoices/${v.invoice}/issue`, {}],
    ['post', `/finance/invoices/${v.invoice}/adjustments`, { amount: '-1', reason }],
    ['post', `/finance/invoices/${v.invoice}/void`, { reason }],
    ['post', `/finance/payments/${v.payment}/reverse`, { reason }],
    [
      'post',
      '/finance/payments',
      { invoiceId: v.invoice, amount: '1', method: 'CASH', receivedAt: instant(0) },
    ],
    ['post', `/deposits/${v.deposit}/collections`, { amount: '1', reason, method: 'CASH' }],
    ['post', `/deposits/${v.deposit}/deductions`, { amount: '1', reason }],
    ['post', `/deposits/${v.deposit}/refunds`, { amount: '1', reason, method: 'CASH' }],
    [
      'post',
      `/deposits/${v.deposit}/reversals`,
      { transactionId: v.deposit, reason, confirmNoMoneyMoved: true },
    ],
    [
      'post',
      `/deposits/${v.deposit}/opening-balance`,
      { collectedAmount: '1', heldBalance: '1', effectiveDate: '2026-01-01' },
    ],
    ['post', `/resident-accounts/${v.account}/suspend`, { reason }],
    ['post', `/resident-accounts/${v.account}/revoke`, { reason }],
    ['post', `/resident-accounts/${v.account}/reactivate`, { reason }],
    ['post', `/resident-accounts/${v.account}/phone`, { phone: '9800000099' }],
    ['post', '/resident-accounts', { residentId: v.residentWithPhone }],
    ['post', `/corrections/${v.proposal}/approve`, { decisionReason: reason }],
    ['post', `/corrections/${v.proposal}/reject`, { reason }],
    ['post', `/corrections/${v.proposal}/withdraw`, { reason }],
    [
      'post',
      '/corrections',
      {
        targetType: 'BOOKING',
        targetId: v.booking,
        fieldKey: 'monthlyPrice',
        proposedValue: '1',
        reason,
        effectiveAt: instant(0),
      },
    ],
    // references to a foreign record inside an otherwise own request
    [
      'post',
      '/bookings',
      {
        residentId: v.resident,
        bedId: own.bed,
        startDate: day(0),
        endDate: day(30),
        monthlyPrice: 1,
      },
    ],
    [
      'post',
      '/bookings',
      {
        residentId: own.resident,
        bedId: v.spareBed,
        startDate: day(0),
        endDate: day(30),
        monthlyPrice: 1,
      },
    ],
    ['post', '/admissions', { bookingId: v.booking, admissionDate: day(0) }],
    ['post', '/check-ins', { admissionId: v.admission }],
    ['post', '/finance/invoices', { residentId: v.resident, bookingId: v.booking, month: month() }],
    ['post', `/properties/${own.property}/rooms`, { label: 'Foreign floor', floorId: v.floor }],
    // deletes and archives
    ['delete', `/residents/${v.resident}`],
    ['delete', `/bookings/${v.booking}`],
    ['delete', `/admissions/${v.admission}`],
    ['delete', `/enquiries/${v.enquiry}`],
    ['post', `/beds/${v.spareBed}/archive`, {}],
    ['post', `/rooms/${v.room}/archive`, {}],
    ['post', `/floors/${v.floor}/archive`, {}],
    ['post', `/properties/${v.property}/archive`, {}],
  ];
}

test('every cross-organization read, write, update and delete is refused as not found', async () => {
  const before = await snapshot(victim.orgId);
  const failures: string[] = [];
  for (const [method, path, body] of attacks()) {
    const res = await call(attacker, method, path, body);
    const text = JSON.stringify(res.body);
    // A mistyped route also answers 404 ("Cannot GET ..."); that would prove nothing.
    if (text.includes('Cannot ')) failures.push(`${method.toUpperCase()} ${path} is not a route`);
    else if (res.status !== 404)
      failures.push(`${method.toUpperCase()} ${path} -> ${res.status} ${text.slice(0, 140)}`);
    else if (text.includes(MARK)) failures.push(`${method.toUpperCase()} ${path} leaked data`);
  }
  assert.deepEqual(failures, []);
  // A bulk operation of the attacker's own must not reach across either.
  await ok(attacker, 'post', '/finance/invoices/generate-monthly', { month: month() });
  assert.deepEqual(await snapshot(victim.orgId), before, 'the victim organization changed');
  assert.deepEqual(await foreignReferences(), [], 'attacker rows now point at victim records');
});

test('lists, filters, searches and reports never contain another organization', async () => {
  const paths = [
    '/residents',
    `/residents?search=${MARK}`,
    '/properties',
    '/inventory/summary',
    '/bookings',
    `/bookings?residentId=${v.resident}`,
    `/bookings?bedId=${v.bed}`,
    `/bookings/beds/available?startDate=${day(0)}&endDate=${day(30)}`,
    `/bookings/beds/available?startDate=${day(0)}&endDate=${day(30)}&propertyId=${v.property}`,
    '/admissions',
    `/admissions?residentId=${v.resident}`,
    `/admissions?bookingId=${v.booking}`,
    '/check-ins',
    '/check-ins/occupancy',
    `/check-ins?residentId=${v.resident}`,
    '/enquiries',
    `/enquiries?propertyId=${v.property}`,
    `/enquiries?search=${MARK}`,
    '/enquiries/follow-ups/overdue',
    '/enquiries/follow-ups/upcoming',
    '/finance/invoices',
    `/finance/invoices?residentId=${v.resident}`,
    `/finance/invoices?search=${MARK}`,
    '/finance/outstanding',
    `/finance/outstanding?residentId=${v.resident}`,
    `/finance/reports/monthly?month=${month()}`,
    '/finance/corrections',
    '/corrections',
    `/corrections?targetType=RESIDENT&targetId=${v.resident}`,
    `/corrections/history?targetType=RESIDENT&targetId=${v.resident}`,
    '/corrections/finance-reviews',
    '/resident-accounts',
    '/transfers/finance-reviews',
    `/transfers/finance-reviews?residentId=${v.resident}`,
  ];
  const failures: string[] = [];
  let answered = 0;
  for (const path of paths) {
    const res = await call(attacker, 'get', path);
    const text = JSON.stringify(res.body);
    // A list may legitimately answer 404 for a foreign filter; it may never answer with foreign records.
    if (res.status === 200) answered += 1;
    else if (res.status !== 404)
      failures.push(`GET ${path} -> ${res.status} ${text.slice(0, 140)}`);
    if (text.includes(MARK)) failures.push(`GET ${path} leaked a name`);
    for (const [name, id] of Object.entries(v)) {
      // The request's own filter value may be echoed back; any other victim identifier is a leak.
      if (!path.includes(id) && text.includes(id)) failures.push(`GET ${path} leaked ${name}`);
    }
  }
  assert.deepEqual(failures, []);
  assert.ok(answered > 20, `only ${answered} lists answered`);
});

// Characterization, not an endorsement: one mobile number can sign in to only one organization, so provisioning a number
// already in use elsewhere reveals that it is registered somewhere. It names no organization or person.
test('a phone number used by another organization is refused without identifying it', async () => {
  const resident = await ok(attacker, 'post', '/residents', {
    firstName: 'Attacker',
    lastName: 'Phone',
    phone: '9800000012',
  });
  const res = await call(attacker, 'post', '/resident-accounts', { residentId: resident.id });
  assert.equal(res.status, 409);
  const text = JSON.stringify(res.body);
  assert.ok(text.includes('PHONE_NOT_AVAILABLE'));
  for (const secret of [MARK, victim.orgId, v.account!, v.residentWithPhone!])
    assert.ok(!text.includes(secret));
});
