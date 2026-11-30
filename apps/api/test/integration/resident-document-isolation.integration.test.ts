import './helpers/preflight.js';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import test from 'node:test';
import { NestFactory } from '@nestjs/core';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { AppModule } from '../../src/app.module.js';
import { configureApp } from '../../src/app.setup.js';
import { loadRuntimeConfig } from '../../src/config.js';
import { PrismaService } from '../../src/database/prisma.service.js';
import { FinanceService } from '../../src/finance/finance.service.js';
import { MockSmsProvider } from '../../src/resident-auth/sms/mock-sms.provider.js';
import { SMS_PROVIDER } from '../../src/resident-auth/sms/sms.js';
import { seedBillingOrg, seedStay } from './helpers/billing-fixtures.js';
import { withMigratorClient } from './helpers/db.js';

// The preflight verifies both database roles, loopback identity, disposable marker and suite lock before any fixture write.
// This suite never clears global throttles or deletes application records. Its database/container is disposable.
process.env.APP_ENV = 'test';
process.env.WEB_ORIGIN = 'http://localhost:5173';
process.env.RESIDENT_WEB_ORIGIN = 'http://localhost:5174';
process.env.RESIDENT_OTP_SECRET = 'document-isolation-test-key-0123456789abcdef';
process.env.RESIDENT_SMS_PROVIDER = 'mock';

interface Tenant {
  label: string;
  organizationId: string;
  residentId: string;
  accountId: string;
  sessionId: string;
  bookingId: string;
  invoiceId: string;
  paymentId: string;
  residentName: string;
  paymentAmount: string;
  cookie: string;
}
interface QueryEvidence {
  model: string;
  operation: string;
  where: Record<string, unknown>;
}
const origin = 'http://localhost:5174';
const queries: QueryEvidence[] = [];
const checks: Array<{ name: string; status: number; body: unknown; queries: QueryEvidence[] }> = [];
let relationships: Array<{ table_name: string; definition: string }> = [];
let app: INestApplication;
let server: ReturnType<typeof request>;
let tenants: [Tenant, Tenant];

async function fixture(label: 'A' | 'B'): Promise<Tenant> {
  const org = await seedBillingOrg();
  const residentName = `Isolation${label}Only`;
  // Fixed dates and distinct amounts make ownership checks deterministic; there is no external payment adapter.
  const stay = await seedStay(org, {
    name: residentName,
    price: label === 'A' ? '3100.00' : '6200.00',
    checkInAt: new Date('2026-01-01T00:00:00.000Z'),
    bookingEnd: new Date('2035-01-01T00:00:00.000Z'),
  });
  const prisma = app.get(PrismaService);
  const finance = app.get(FinanceService);
  const invoice = await finance.createDraft(org.orgId, org.userId, {
    residentId: stay.resident,
    bookingId: stay.booking,
    month: '2026-01',
    dueDate: '2035-01-10',
    notes: `PRIVATE-INVOICE-${label}`,
  });
  await finance.issue(org.orgId, org.userId, invoice.id);
  const paymentAmount = label === 'A' ? '111.00' : '222.00';
  const paid = await finance.recordPayment(
    org.orgId,
    org.userId,
    {
      invoiceId: invoice.id,
      amount: paymentAmount,
      method: 'CASH',
      reference: `PRIVATE-REFERENCE-${label}-ABCD`,
      notes: `PRIVATE-PAYMENT-${label}`,
    },
    randomUUID(),
  );
  assert.ok('payment' in paid, 'the fresh idempotency key creates a payment');
  // UUID-derived phone avoids cross-file collisions without Math.random or global state resets.
  const phone = `+919${BigInt(`0x${org.orgId.replaceAll('-', '').slice(0, 12)}`)
    .toString()
    .slice(-9)
    .padStart(9, '0')}`;
  const account = await prisma.db.residentAccount.create({
    data: {
      organizationId: org.orgId,
      residentId: stay.resident,
      phoneE164: phone,
      createdByUserId: org.userId,
    },
  });
  const requested = await server
    .post('/api/v1/resident-auth/otp/request')
    .set('Origin', origin)
    .send({ phone });
  assert.equal(requested.status, 200);
  const sms = app.get<MockSmsProvider>(SMS_PROVIDER);
  assert.ok(sms instanceof MockSmsProvider);
  const code = sms.lastCodeFor(phone);
  assert.match(code ?? '', /^\d{6}$/);
  const verified = await server
    .post('/api/v1/resident-auth/otp/verify')
    .set('Origin', origin)
    .send({ phone, code });
  assert.equal(verified.status, 200);
  const cookie = (verified.headers['set-cookie'] as unknown as string[])
    .map((c) => c.split(';')[0])
    .join('; ');
  const session = await prisma.db.residentSession.findFirstOrThrow({
    where: { accountId: account.id, revokedAt: null },
  });
  assert.equal(session.organizationId, org.orgId);
  return {
    label,
    organizationId: org.orgId,
    residentId: stay.resident,
    accountId: account.id,
    sessionId: session.id,
    bookingId: stay.booking,
    invoiceId: invoice.id,
    paymentId: paid.payment.id,
    residentName: `${residentName} Resident`,
    paymentAmount,
    cookie,
  };
}

test.before(async () => {
  app = await NestFactory.create(AppModule, { logger: false, abortOnError: false });
  configureApp(app, loadRuntimeConfig());
  await app.listen(0, '127.0.0.1');
  server = request(app.getHttpServer());
  const prisma = app.get(PrismaService);
  const observed = prisma.db.$extends({
    query: {
      $allModels: {
        async $allOperations({ model, operation, args, query }) {
          if (model === 'Invoice' || model === 'Payment') {
            queries.push({
              model,
              operation,
              where: structuredClone(('where' in args ? args.where : {}) ?? {}) as Record<
                string,
                unknown
              >,
            });
          }
          return query(args);
        },
      },
    },
  });
  // Observe the real database client's executed queries without replacing their results or changing production code.
  Object.defineProperty(prisma, 'db', { get: () => observed });
  tenants = [await fixture('A'), await fixture('B')];
  const ownership = await withMigratorClient(
    async (c) =>
      (
        await c.query(
          `SELECT i.id AS invoice_id, i.organization_id, i.resident_id, p.id AS payment_id, p.organization_id AS payment_tenant, p.resident_id AS payment_resident, p.invoice_id AS payment_invoice
     FROM invoices i JOIN payments p ON p.invoice_id=i.id WHERE i.id=ANY($1::uuid[]) ORDER BY i.id`,
          [tenants.map((t) => t.invoiceId)],
        )
      ).rows,
  );
  assert.equal(ownership.length, 2);
  for (const row of ownership) {
    const tenant = tenants.find((t) => t.invoiceId === row.invoice_id)!;
    assert.equal(row.organization_id, tenant.organizationId);
    assert.equal(row.resident_id, tenant.residentId);
    assert.equal(row.payment_tenant, tenant.organizationId);
    assert.equal(row.payment_resident, tenant.residentId);
    assert.equal(row.payment_id, tenant.paymentId);
    assert.equal(row.payment_invoice, tenant.invoiceId);
  }
  relationships = await withMigratorClient(
    async (c) =>
      (
        await c.query<{ table_name: string; definition: string }>(
          `SELECT conrelid::regclass::text AS table_name, pg_get_constraintdef(oid) AS definition
           FROM pg_constraint WHERE contype='f' AND conrelid IN ('payments'::regclass, 'invoices'::regclass, 'resident_sessions'::regclass)`,
        )
      ).rows,
  );
});

test.after(async () => {
  const destination = process.env.NOOK_ISOLATION_EVIDENCE_FILE;
  if (destination && tenants) {
    assert.ok(destination.startsWith('/tmp/'), 'optional evidence stays outside the repository');
    writeFileSync(
      destination,
      JSON.stringify(
        {
          tenants: tenants.map((tenant) =>
            Object.fromEntries(Object.entries(tenant).filter(([key]) => key !== 'cookie')),
          ),
          relationships,
          checks,
        },
        null,
        2,
      ),
      { mode: 0o600 },
    );
  }
  await app?.close();
});

async function get(tenant: Tenant, path: string, body?: Record<string, unknown>) {
  queries.length = 0;
  let req = server.get(`/api/v1${path}`).set('Cookie', tenant.cookie).set('Origin', origin);
  if (body)
    req = req
      .set('X-Organization-Id', String(body.organizationId))
      .set('X-Resident-Id', String(body.residentId))
      .send(body);
  const res = await req;
  checks.push({
    name: `${tenant.label} GET ${path}`,
    status: res.status,
    body: res.body,
    queries: structuredClone(queries),
  });
  return res;
}
function noForeign(body: unknown, other: Tenant) {
  const text = JSON.stringify(body);
  for (const value of [
    other.organizationId,
    other.residentId,
    other.accountId,
    other.invoiceId,
    other.paymentId,
    other.residentName,
    other.paymentAmount,
    `PRIVATE-INVOICE-${other.label}`,
    `PRIVATE-PAYMENT-${other.label}`,
  ]) {
    assert.ok(!text.includes(value), `foreign ${other.label} data was returned`);
  }
}
function scoped(model: string, tenant: Tenant, id: string) {
  const found = queries.find((q) => q.model === model && q.operation === 'findFirst');
  assert.ok(found, `${model} query executed`);
  assert.equal(found.where.organizationId, tenant.organizationId);
  assert.equal(found.where.residentId, tenant.residentId);
  assert.equal(found.where.id, id);
}

test('database relationships bind nested payments and sessions to the same tenant and resident', () => {
  for (const [table, definition] of [
    [
      'payments',
      'FOREIGN KEY (invoice_id, organization_id, resident_id) REFERENCES invoices(id, organization_id, resident_id)',
    ],
    [
      'invoices',
      'FOREIGN KEY (resident_id, organization_id) REFERENCES residents(id, organization_id)',
    ],
    [
      'resident_sessions',
      'FOREIGN KEY (resident_account_id, organization_id) REFERENCES resident_accounts(id, organization_id)',
    ],
  ]) {
    assert.ok(
      relationships.some(
        (row) => row.table_name === table && row.definition.startsWith(definition!),
      ),
      `${table} composite ownership relationship exists`,
    );
  }
});

for (const index of [0, 1] as const) {
  const label = index === 0 ? 'A' : 'B';
  test(`${label}: own invoice and nested payment are returned without foreign data`, async () => {
    const own = tenants[index],
      other = tenants[1 - index]!;
    const res = await get(own, `/me/invoices/${own.invoiceId}`);
    assert.equal(res.status, 200);
    assert.equal(res.body.data.id, own.invoiceId);
    assert.deepEqual(
      res.body.data.payments.map((p: { id: string }) => p.id),
      [own.paymentId],
    );
    assert.equal(res.body.data.payments[0].amount, own.paymentAmount);
    noForeign(res.body, other);
    scoped('Invoice', own, own.invoiceId);
  });
  test(`${label}: own receipt is returned and its builder uses the authorized payment's invoice`, async () => {
    const own = tenants[index],
      other = tenants[1 - index]!;
    const res = await get(own, `/me/receipts/${own.paymentId}`);
    assert.equal(res.status, 200);
    assert.equal(res.body.data.receiptNumber, `RCPT-${own.paymentId}`);
    assert.equal(res.body.data.payment.id, own.paymentId);
    assert.equal(res.body.data.payment.amount, own.paymentAmount);
    assert.equal(res.body.data.issuedTo, own.residentName);
    noForeign(res.body, other);
    scoped('Payment', own, own.paymentId);
    const builder = queries.find((q) => q.model === 'Invoice' && q.operation === 'findFirst');
    assert.equal(builder?.where.organizationId, own.organizationId);
    assert.equal(builder?.where.id, own.invoiceId);
  });
  for (const kind of ['invoice', 'receipt'] as const) {
    test(`${label}: foreign ${kind} matches unknown-resource response with no disclosure`, async () => {
      const own = tenants[index],
        other = tenants[1 - index]!;
      const id = kind === 'invoice' ? other.invoiceId : other.paymentId;
      const base = kind === 'invoice' ? '/me/invoices' : '/me/receipts';
      const res = await get(own, `${base}/${id}`);
      assert.equal(res.status, 404);
      assert.deepEqual(res.body, { code: 'NOT_FOUND' });
      assert.equal(res.headers['cache-control'], 'no-store');
      noForeign(res.body, other);
      scoped(kind === 'invoice' ? 'Invoice' : 'Payment', own, id);
      if (kind === 'receipt')
        assert.ok(
          !queries.some((q) => q.model === 'Invoice'),
          'denied payment never reaches receipt builder',
        );
      const unknown = await get(own, `${base}/${randomUUID()}`);
      assert.equal(unknown.status, res.status);
      assert.deepEqual(unknown.body, res.body);
    });
  }
  test(`${label}: query, JSON body and identity headers cannot replace session ownership`, async () => {
    const own = tenants[index],
      other = tenants[1 - index]!;
    const injection = {
      organizationId: other.organizationId,
      tenantId: other.organizationId,
      residentId: other.residentId,
      accountId: other.accountId,
      invoiceId: other.invoiceId,
      paymentId: other.paymentId,
    };
    const query = new URLSearchParams(injection).toString();
    for (const path of [`/me/invoices/${own.invoiceId}`, `/me/receipts/${own.paymentId}`]) {
      const baseline = await get(own, path);
      for (const body of [undefined, injection]) {
        const res = await get(own, `${path}?${query}`, body);
        assert.equal(res.status, 200);
        assert.deepEqual(res.body, baseline.body);
        noForeign(res.body, other);
        scoped(
          path.includes('/invoices/') ? 'Invoice' : 'Payment',
          own,
          path.includes('/invoices/') ? own.invoiceId : own.paymentId,
        );
      }
    }
    for (const [path, id] of [
      [`/me/invoices/${other.invoiceId}`, other.invoiceId],
      [`/me/receipts/${other.paymentId}`, other.paymentId],
    ]) {
      const res = await get(own, `${path}?${query}`, injection);
      assert.equal(res.status, 404);
      assert.deepEqual(res.body, { code: 'NOT_FOUND' });
      noForeign(res.body, other);
      scoped(path!.includes('/invoices/') ? 'Invoice' : 'Payment', own, id!);
    }
    for (const [path, expectedId] of [
      ['/me/invoices', own.invoiceId],
      ['/me/payments', own.paymentId],
    ]) {
      const res = await get(own, `${path}?${query}`, injection);
      assert.equal(res.status, 200);
      assert.deepEqual(
        res.body.data.items.map((item: { id: string }) => item.id),
        [expectedId],
      );
      noForeign(res.body, other);
      for (const q of queries) {
        assert.equal(q.where.organizationId, own.organizationId);
        assert.equal(q.where.residentId, own.residentId);
      }
    }
    const baselineSummary = await get(own, '/me/rent-summary');
    assert.equal(baselineSummary.status, 200);
    const injectedSummary = await get(own, `/me/rent-summary?${query}`, injection);
    assert.equal(injectedSummary.status, 200);
    assert.deepEqual(injectedSummary.body, baselineSummary.body);
    assert.equal(injectedSummary.body.data.invoiceCount, 1);
    assert.equal(injectedSummary.body.data.totalPaid, own.paymentAmount);
    noForeign(injectedSummary.body, other);
    for (const q of queries) {
      assert.equal(q.where.organizationId, own.organizationId);
      assert.equal(q.where.residentId, own.residentId);
    }
  });
  test(`${label}: swapped, malformed and receipt-number identifiers do not return document data`, async () => {
    const own = tenants[index],
      other = tenants[1 - index]!;
    for (const path of [
      `/me/invoices/${other.paymentId}`,
      `/me/receipts/${other.invoiceId}`,
      `/me/invoices/${own.paymentId}`,
      `/me/receipts/${own.invoiceId}`,
    ]) {
      const res = await get(own, path);
      assert.equal(res.status, 404);
      assert.deepEqual(res.body, { code: 'NOT_FOUND' });
      noForeign(res.body, other);
    }
    for (const path of ['/me/invoices/not-a-uuid', `/me/receipts/RCPT-${other.paymentId}`]) {
      const res = await get(own, path);
      assert.equal(res.status, 400);
      assert.deepEqual(res.body, { code: 'INVALID_ID' });
      noForeign(res.body, other);
      assert.equal(queries.length, 0);
    }
  });
  test(`${label}: staff finance and indirect receipt routes cannot bypass resident access`, async () => {
    const own = tenants[index],
      other = tenants[1 - index]!;
    for (const path of [
      '/finance/invoices',
      `/finance/invoices/${other.invoiceId}`,
      `/finance/invoices/${own.invoiceId}/receipt?paymentId=${other.paymentId}`,
      `/finance/invoices/${other.invoiceId}/receipt?paymentId=${own.paymentId}`,
      '/finance/outstanding',
      '/finance/corrections',
      '/finance/reports/monthly',
    ]) {
      const res = await get(own, path);
      assert.equal(res.status, 403);
      assert.deepEqual(res.body, { code: 'INSUFFICIENT_ROLE' });
      noForeign(res.body, other);
      assert.equal(queries.length, 0, 'staff refusal occurs before financial queries');
    }
    const denied = await server
      .post('/api/v1/finance/payments')
      .set('Cookie', own.cookie)
      .set('Origin', origin)
      .send({
        organizationId: other.organizationId,
        invoiceId: other.invoiceId,
        amount: '1.00',
        method: 'CASH',
      });
    assert.equal(denied.status, 403);
    assert.deepEqual(denied.body, { code: 'INSUFFICIENT_ROLE' });
    noForeign(denied.body, other);
    assert.equal(queries.length, 0);
    checks.push({
      name: `${own.label} POST /finance/payments`,
      status: denied.status,
      body: denied.body,
      queries: structuredClone(queries),
    });
  });
  test(`${label}: nonexistent nested and download aliases return no document or attachment`, async () => {
    const own = tenants[index],
      other = tenants[1 - index]!;
    for (const path of [
      `/me/invoices/${other.invoiceId}/receipt`,
      `/me/invoices/${other.invoiceId}/payments`,
      `/me/invoices/${other.invoiceId}/download`,
      `/me/receipts/${other.paymentId}/download`,
      `/me/payments/${other.paymentId}`,
      `/finance/invoices/${other.invoiceId}/download`,
    ]) {
      const res = await get(own, path);
      assert.equal(res.status, 404);
      // Express echoes the requested URL for unknown routes; that is attacker input, not database data.
      assert.deepEqual(res.body, {
        message: `Cannot GET /api/v1${path}`,
        error: 'Not Found',
        statusCode: 404,
      });
      assert.equal(res.headers['content-disposition'], undefined);
      assert.equal(queries.length, 0);
      assert.ok(!JSON.stringify(res.body).includes(other.residentName));
      assert.ok(!JSON.stringify(res.body).includes(other.paymentAmount));
    }
  });
}
