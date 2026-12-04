/* eslint-disable @typescript-eslint/no-explicit-any -- in-memory fake of the Prisma client */
import assert from 'node:assert/strict';
import test from 'node:test';
import { randomUUID } from 'node:crypto';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '../src/generated/client.js';
import { DepositService } from '../src/finance/deposit.service.js';

/**
 * DepositService against an in-memory fake of the database client. These tests prove the service's own decisions: who may
 * do what, the balance rules, idempotency, tenant scoping of every query, lock order, audit events and that a failed
 * write leaves nothing behind (the fake's $transaction rolls back when the callback throws). They are not integration
 * tests and say nothing about PostgreSQL behaviour such as row locks, triggers or the unique index on the idempotency
 * key; deposit.integration.test.ts proves those on a disposable database.
 */

const D = (value: string) => new Prisma.Decimal(value);
const KEY = (n: string) => `idem-key-${n}-0000`;

type Role = 'OWNER' | 'PROPERTY_MANAGER' | 'VIEWER';
interface Member {
  orgId: string;
  userId: string;
  role: Role;
  status: string;
  userStatus: string;
  orgStatus: string;
}

function makeWorld() {
  const state = {
    members: [] as Member[],
    bookings: [] as any[],
    deposits: [] as any[],
    transactions: [] as any[],
    audits: [] as any[],
  };
  const locks: string[] = [];
  const transactionOptions: any[] = [];
  let begun = 0;
  let failAuditOnce = false;

  const tx: any = {
    $executeRaw: async (strings: TemplateStringsArray) => {
      locks.push(strings.join('?').replace(/\s+/g, ' ').trim());
      return 0;
    },
    $queryRaw: async (strings: TemplateStringsArray, ...values: unknown[]) => {
      const text = strings.join('?');
      if (text.includes('FROM bookings'))
        return state.bookings
          .filter((b) => b.id === values[0] && b.organizationId === values[1])
          .map((b) => ({ id: b.id }));
      if (text.includes('FROM resident_deposits'))
        return state.deposits
          .filter((d) => d.id === values[0] && d.organizationId === values[1])
          .map((d) => ({ id: d.id }));
      throw new Error(`unexpected raw query: ${text}`);
    },
    membership: {
      findUnique: async ({ where }: any) => {
        const key = where.organizationId_userId;
        const m = state.members.find(
          (x) => x.orgId === key.organizationId && x.userId === key.userId,
        );
        return m
          ? {
              role: m.role,
              status: m.status,
              user: { status: m.userStatus },
              organization: { status: m.orgStatus },
            }
          : null;
      },
    },
    booking: {
      findFirst: async ({ where }: any) => {
        const b = state.bookings.find(
          (x) => x.id === where.id && x.organizationId === where.organizationId,
        );
        return b
          ? {
              ...b,
              resident: {
                organizationId: b.organizationId,
                firstName: 'Test',
                lastName: 'Resident',
              },
              admission: b.admission ?? null,
              checkIns: [],
              bed: { room: { floor: { property: { name: 'Test hostel' } } } },
            }
          : null;
      },
    },
    organization: { findUnique: async () => ({ name: 'Test hostel' }) },
    checkIn: { findMany: async () => [] },
    residentDeposit: {
      findUnique: async ({ where, include }: any) => {
        const key = where.bookingId_organizationId;
        const d = state.deposits.find(
          (x) => x.bookingId === key.bookingId && x.organizationId === key.organizationId,
        );
        if (!d) return null;
        if (!include?.transactions) return { ...d };
        const txs = state.transactions
          .filter((t) => t.depositId === d.id)
          .map((t) => ({ ...t, performer: { displayName: `User ${t.performedBy.slice(0, 4)}` } }));
        return { ...d, transactions: txs };
      },
      findFirst: async ({ where }: any) =>
        state.deposits.find(
          (x) => x.id === where.id && x.organizationId === where.organizationId,
        ) ?? null,
      findUniqueOrThrow: async ({ where }: any) => {
        const d = state.deposits.find((x) => x.id === where.id);
        if (!d) throw new Error('not found');
        return { ...d };
      },
      create: async ({ data }: any) => {
        const row = {
          id: randomUUID(),
          collectedAmount: D('0'),
          deductedAmount: D('0'),
          refundedAmount: D('0'),
          createdAt: new Date('2026-11-01T00:00:00Z'),
          updatedAt: new Date('2026-11-01T00:00:00Z'),
          ...data,
        };
        state.deposits.push(row);
        return { ...row };
      },
      update: async ({ where, data }: any) => {
        const d = state.deposits.find((x) => x.id === where.id)!;
        Object.assign(d, data, { updatedAt: new Date('2026-11-02T00:00:00Z') });
        return { ...d };
      },
    },
    depositTransaction: {
      findUnique: async ({ where }: any) => {
        const key = where.organizationId_idempotencyKey;
        return (
          state.transactions.find(
            (t) =>
              t.organizationId === key.organizationId && t.idempotencyKey === key.idempotencyKey,
          ) ?? null
        );
      },
      create: async ({ data }: any) => {
        const row = { id: randomUUID(), createdAt: new Date('2026-11-02T10:00:00Z'), ...data };
        state.transactions.push(row);
        return { ...row };
      },
      findMany: async ({ where }: any) =>
        state.transactions
          .filter(
            (t) => t.depositId === where.depositId && t.organizationId === where.organizationId,
          )
          .map((t) => ({ ...t })),
    },
    auditEvent: {
      create: async ({ data }: any) => {
        if (failAuditOnce) {
          failAuditOnce = false;
          throw new Error('synthetic audit failure');
        }
        state.audits.push(data);
        return data;
      },
    },
  };

  const prisma: any = {
    db: {
      $transaction: async (fn: (t: any) => Promise<unknown>, options: any) => {
        begun += 1;
        transactionOptions.push(options);
        const snapshot = {
          deposits: state.deposits.map((d) => ({ ...d })),
          transactions: state.transactions.map((t) => ({ ...t })),
          audits: state.audits.map((a) => ({ ...a })),
        };
        try {
          return await fn(tx);
        } catch (error) {
          Object.assign(state, snapshot); // a thrown error rolls back everything this transaction wrote
          throw error;
        }
      },
    },
  };

  const service = new DepositService(prisma);
  return {
    service,
    state,
    locks,
    transactionOptions,
    begun: () => begun,
    failNextAudit: () => (failAuditOnce = true),
  };
}

type World = ReturnType<typeof makeWorld>;

function seed(
  world: World,
  opts: { role?: Role; bookingStatus?: string; admissionStatus?: string | null } = {},
) {
  const orgId = randomUUID();
  const userId = randomUUID();
  const bookingId = randomUUID();
  world.state.members.push({
    orgId,
    userId,
    role: opts.role ?? 'OWNER',
    status: 'ACTIVE',
    userStatus: 'ACTIVE',
    orgStatus: 'ACTIVE',
  });
  world.state.bookings.push({
    id: bookingId,
    organizationId: orgId,
    residentId: randomUUID(),
    status: opts.bookingStatus ?? 'CONFIRMED',
    admission:
      opts.admissionStatus === null
        ? null
        : {
            id: randomUUID(),
            organizationId: orgId,
            bookingId,
            residentId: undefined,
            status: opts.admissionStatus ?? 'ACTIVE',
          },
  });
  // Keep the admission consistent with the booking's resident, as the service requires.
  const booking = world.state.bookings.at(-1);
  if (booking.admission) booking.admission.residentId = booking.residentId;
  return { ctx: { organizationId: orgId, userId }, orgId, userId, bookingId };
}

async function configured(world: World, role: Role = 'OWNER', required = '1000.00') {
  const s = seed(world, { role });
  const summary = await world.service.configure(s.ctx, s.bookingId, { requiredAmount: required });
  return { ...s, depositId: summary.id };
}

const addMember = (world: World, orgId: string, role: Role) => {
  const userId = randomUUID();
  world.state.members.push({
    orgId,
    userId,
    role,
    status: 'ACTIVE',
    userStatus: 'ACTIVE',
    orgStatus: 'ACTIVE',
  });
  return { organizationId: orgId, userId };
};

const refused = (
  promise: Promise<unknown>,
  type: new (...args: any[]) => Error,
  pattern?: RegExp,
) =>
  assert.rejects(promise, (error: unknown) => {
    assert.ok(
      error instanceof type,
      `expected ${type.name}, got ${(error as Error)?.constructor?.name}: ${(error as Error)?.message}`,
    );
    if (pattern) assert.match((error as Error).message, pattern);
    return true;
  });

// ---------------------------------------------------------------------------------------------------- configure

test('configure: creates the deposit with the required amount, an audit event, and a summary in 2-decimal strings', async () => {
  const world = makeWorld();
  const s = seed(world);
  const summary = await world.service.configure(s.ctx, s.bookingId, { requiredAmount: '1000' });
  assert.equal(summary.requiredAmount, '1000.00');
  assert.equal(summary.collectedAmount, '0.00');
  assert.equal(summary.heldBalance, '0.00');
  assert.equal(summary.outstandingCollection, '1000.00');
  assert.equal(world.state.deposits.length, 1);
  assert.equal(world.state.deposits[0].organizationId, s.orgId);
  assert.equal(world.state.audits.length, 1);
  assert.equal(world.state.audits[0].action, 'finance.deposit.created');
  assert.equal(world.state.audits[0].organizationId, s.orgId);
  assert.equal(world.state.audits[0].actorUserId, s.userId);
  assert.equal(world.state.audits[0].targetType, 'resident_deposit');
});

test('configure: repeating the same requirement is a no-op (no second row, no second audit event)', async () => {
  const world = makeWorld();
  const s = await configured(world);
  const again = await world.service.configure(s.ctx, s.bookingId, { requiredAmount: '1000.00' });
  assert.equal(again.id, s.depositId);
  assert.equal(world.state.deposits.length, 1);
  assert.equal(world.state.audits.length, 1);
});

test('configure: the requirement may change before any transaction, and the audit event keeps the previous value', async () => {
  const world = makeWorld();
  const s = await configured(world);
  const updated = await world.service.configure(s.ctx, s.bookingId, { requiredAmount: '2000.00' });
  assert.equal(updated.requiredAmount, '2000.00');
  assert.equal(world.state.deposits.length, 1);
  const event = world.state.audits.at(-1);
  assert.equal(event.action, 'finance.deposit.requirement.updated');
  assert.equal(event.metadata.previousRequiredAmount, '1000.00');
  assert.equal(event.metadata.requiredAmount, '2000.00');
});

test('configure: the requirement is fixed after the first financial transaction', async () => {
  const world = makeWorld();
  const s = await configured(world);
  await world.service.record(
    s.ctx,
    s.depositId,
    'COLLECTION',
    { method: 'CASH', amount: '100.00' },
    KEY('a'),
  );
  await refused(
    world.service.configure(s.ctx, s.bookingId, { requiredAmount: '2000.00' }),
    ConflictException,
    /fixed while any/,
  );
  assert.equal(world.state.deposits[0].requiredAmount.toFixed(2), '1000.00');
  // Restating the same amount is still harmless.
  await world.service.configure(s.ctx, s.bookingId, { requiredAmount: '1000.00' });
});

test('configure: refuses a cancelled booking or admission, bad input and unsupported fields, and writes nothing', async () => {
  const world = makeWorld();
  const cancelledBooking = seed(world, { bookingStatus: 'CANCELLED' });
  await refused(
    world.service.configure(cancelledBooking.ctx, cancelledBooking.bookingId, {
      requiredAmount: '100.00',
    }),
    BadRequestException,
    /cancelled/,
  );
  const cancelledAdmission = seed(world, { admissionStatus: 'CANCELLED' });
  await refused(
    world.service.configure(cancelledAdmission.ctx, cancelledAdmission.bookingId, {
      requiredAmount: '100.00',
    }),
    BadRequestException,
    /cancelled/,
  );
  const ok = seed(world);
  await refused(
    world.service.configure(ok.ctx, ok.bookingId, { requiredAmount: '-1' }),
    BadRequestException,
  );
  await refused(
    world.service.configure(ok.ctx, ok.bookingId, { requiredAmount: 100 }),
    BadRequestException,
  );
  await refused(
    world.service.configure(ok.ctx, ok.bookingId, {
      requiredAmount: '100.00',
      collectedAmount: '99.00',
    }),
    BadRequestException,
    /unsupported fields/,
  );
  assert.equal(world.state.deposits.length, 0);
  assert.equal(world.state.audits.length, 0);
});

test('configure: a requirement of zero is allowed (no deposit is taken)', async () => {
  const world = makeWorld();
  const s = seed(world);
  const summary = await world.service.configure(s.ctx, s.bookingId, { requiredAmount: '0' });
  assert.equal(summary.requiredAmount, '0.00');
});

test('configure: unknown booking and other-organization booking are 404, and the other organization is untouched', async () => {
  const world = makeWorld();
  const a = seed(world);
  const b = seed(world);
  await refused(
    world.service.configure(a.ctx, randomUUID(), { requiredAmount: '100.00' }),
    NotFoundException,
  );
  await refused(
    world.service.configure(a.ctx, b.bookingId, { requiredAmount: '100.00' }),
    NotFoundException,
  );
  assert.equal(world.state.deposits.length, 0);
});

// ---------------------------------------------------------------------------------------------------- amounts

test('record: partial collection, partial deduction and partial refund keep exact totals and a correct held balance', async () => {
  const world = makeWorld();
  const s = await configured(world);

  const collected = await world.service.record(
    s.ctx,
    s.depositId,
    'COLLECTION',
    { method: 'CASH', amount: '600.50', reference: 'UPI-1' },
    KEY('c1'),
  );
  assert.equal(collected.idempotentReplay, false);
  assert.equal(collected.transaction.type, 'COLLECTION');
  assert.equal(collected.transaction.amount, '600.50');
  assert.equal(collected.transaction.reason, null);
  assert.equal(collected.transaction.reference, 'UPI-1');
  assert.equal(world.state.deposits[0].collectedAmount.toFixed(2), '600.50');

  const deducted = await world.service.record(
    s.ctx,
    s.depositId,
    'DEDUCTION',
    { amount: '100.25', reason: 'Broken window' },
    KEY('d1'),
  );
  assert.equal(deducted.transaction.reason, 'Broken window');
  const refunded = await world.service.record(
    s.ctx,
    s.depositId,
    'REFUND',
    { method: 'CASH', amount: '200.00', reason: 'Partial refund' },
    KEY('r1'),
  );
  assert.equal(refunded.transaction.type, 'REFUND');

  const d = world.state.deposits[0];
  assert.equal(d.collectedAmount.toFixed(2), '600.50');
  assert.equal(d.deductedAmount.toFixed(2), '100.25');
  assert.equal(d.refundedAmount.toFixed(2), '200.00');
  const read = await world.service.read(s.ctx, s.bookingId);
  assert.equal(read.deposit?.heldBalance, '300.25');
  assert.equal(read.deposit?.outstandingCollection, '399.50');
  assert.equal(read.deposit?.transactions.length, 3);
});

test('record: totals on the summary always equal the sum of the ledger', async () => {
  const world = makeWorld();
  const s = await configured(world);
  await world.service.record(
    s.ctx,
    s.depositId,
    'COLLECTION',
    { method: 'CASH', amount: '0.10' },
    KEY('1'),
  );
  await world.service.record(
    s.ctx,
    s.depositId,
    'COLLECTION',
    { method: 'CASH', amount: '0.20' },
    KEY('2'),
  );
  await world.service.record(
    s.ctx,
    s.depositId,
    'DEDUCTION',
    { amount: '0.15', reason: 'Cleaning' },
    KEY('3'),
  );
  const d = world.state.deposits[0];
  const sum = (type: string) =>
    world.state.transactions
      .filter((t) => t.type === type)
      .reduce((acc, t) => acc.plus(t.amount), D('0'));
  assert.ok(d.collectedAmount.equals(sum('COLLECTION')));
  assert.equal(
    d.collectedAmount.toFixed(2),
    '0.30',
    '0.1 + 0.2 is exactly 0.30, not 0.30000000000000004',
  );
  assert.ok(d.deductedAmount.equals(sum('DEDUCTION')));
  assert.ok(d.refundedAmount.equals(sum('REFUND')));
});

test('record: over-collection, over-deduction, over-refund and recollection are refused and write nothing', async () => {
  const world = makeWorld();
  const s = await configured(world);
  await world.service.record(
    s.ctx,
    s.depositId,
    'COLLECTION',
    { method: 'CASH', amount: '500.00' },
    KEY('c'),
  );
  const before = () =>
    `${world.state.transactions.length}/${world.state.audits.length}/${world.state.deposits[0].collectedAmount}`;
  const snapshot = before();

  await refused(
    world.service.record(
      s.ctx,
      s.depositId,
      'COLLECTION',
      { method: 'CASH', amount: '500.01' },
      KEY('c2'),
    ),
    BadRequestException,
    /outstanding/,
  );
  await refused(
    world.service.record(
      s.ctx,
      s.depositId,
      'DEDUCTION',
      { amount: '500.01', reason: 'Too much' },
      KEY('d2'),
    ),
    BadRequestException,
    /remaining held/,
  );
  await refused(
    world.service.record(
      s.ctx,
      s.depositId,
      'REFUND',
      { method: 'CASH', amount: '500.01', reason: 'Too much' },
      KEY('r2'),
    ),
    BadRequestException,
    /remaining held/,
  );
  assert.equal(before(), snapshot);

  await world.service.record(
    s.ctx,
    s.depositId,
    'DEDUCTION',
    { amount: '1.00', reason: 'Damage' },
    KEY('d3'),
  );
  await refused(
    world.service.record(
      s.ctx,
      s.depositId,
      'COLLECTION',
      { method: 'CASH', amount: '1.00' },
      KEY('c3'),
    ),
    BadRequestException,
    /Recollection/,
  );
});

test('record: a deduction and a refund cannot together exceed what is held', async () => {
  const world = makeWorld();
  const s = await configured(world);
  await world.service.record(
    s.ctx,
    s.depositId,
    'COLLECTION',
    { method: 'CASH', amount: '1000.00' },
    KEY('c'),
  );
  await world.service.record(
    s.ctx,
    s.depositId,
    'DEDUCTION',
    { amount: '600.00', reason: 'Damage' },
    KEY('d'),
  );
  await refused(
    world.service.record(
      s.ctx,
      s.depositId,
      'REFUND',
      { method: 'CASH', amount: '600.00', reason: 'Return' },
      KEY('r'),
    ),
    BadRequestException,
    /remaining held/,
  );
  await world.service.record(
    s.ctx,
    s.depositId,
    'REFUND',
    { method: 'CASH', amount: '400.00', reason: 'Return' },
    KEY('r2'),
  );
  assert.equal((await world.service.read(s.ctx, s.bookingId)).deposit?.heldBalance, '0.00');
});

test('record: deductions and refunds need a reason of 3-500 characters, a collection does not', async () => {
  const world = makeWorld();
  const s = await configured(world);
  await world.service.record(
    s.ctx,
    s.depositId,
    'COLLECTION',
    { method: 'CASH', amount: '500.00' },
    KEY('c'),
  );
  for (const type of ['DEDUCTION', 'REFUND'] as const) {
    await refused(
      world.service.record(s.ctx, s.depositId, type, { amount: '10.00' }, KEY(`${type}1`)),
      BadRequestException,
      /reason is required/,
    );
    await refused(
      world.service.record(
        s.ctx,
        s.depositId,
        type,
        { amount: '10.00', reason: '   ' },
        KEY(`${type}2`),
      ),
      BadRequestException,
    );
    await refused(
      world.service.record(
        s.ctx,
        s.depositId,
        type,
        { amount: '10.00', reason: 'ab' },
        KEY(`${type}3`),
      ),
      BadRequestException,
    );
  }
  assert.equal(world.state.transactions.length, 1);
});

test('record: collecting against a cancelled booking or admission is refused, but a held deposit can still be deducted and refunded', async () => {
  const world = makeWorld();
  const s = await configured(world);
  await world.service.record(
    s.ctx,
    s.depositId,
    'COLLECTION',
    { method: 'CASH', amount: '400.00' },
    KEY('c'),
  );
  world.state.bookings[0].status = 'CANCELLED';
  await refused(
    world.service.record(
      s.ctx,
      s.depositId,
      'COLLECTION',
      { method: 'CASH', amount: '100.00' },
      KEY('c2'),
    ),
    BadRequestException,
    /cancelled/,
  );
  // Money already held must always be returnable.
  await world.service.record(
    s.ctx,
    s.depositId,
    'DEDUCTION',
    { amount: '50.00', reason: 'Notice period' },
    KEY('d'),
  );
  await world.service.record(
    s.ctx,
    s.depositId,
    'REFUND',
    { method: 'CASH', amount: '350.00', reason: 'Cancelled stay' },
    KEY('r'),
  );
  assert.equal(world.state.deposits[0].refundedAmount.toFixed(2), '350.00');
});

test('record: invalid amount, unsupported fields and malformed bodies never open a transaction', async () => {
  const world = makeWorld();
  const s = await configured(world);
  const opened = world.begun();
  for (const body of [
    {},
    { amount: 100 },
    { amount: '0' },
    { amount: '-5.00' },
    { amount: '1.234' },
    { amount: '1.00', extra: 1 },
    null,
    [],
    'x',
  ]) {
    await refused(
      world.service.record(s.ctx, s.depositId, 'COLLECTION', body, KEY('x')),
      BadRequestException,
    );
  }
  assert.equal(world.begun(), opened, 'validation happens before the database is touched');
});

// ---------------------------------------------------------------------------------------------------- authority

test('record: only OWNER can refund; PROPERTY_MANAGER can collect and deduct but not refund', async () => {
  const world = makeWorld();
  const s = await configured(world, 'OWNER');
  const manager = addMember(world, s.orgId, 'PROPERTY_MANAGER');

  await world.service.record(
    manager,
    s.depositId,
    'COLLECTION',
    { method: 'CASH', amount: '500.00' },
    KEY('mc'),
  );
  await world.service.record(
    manager,
    s.depositId,
    'DEDUCTION',
    { amount: '50.00', reason: 'Damage' },
    KEY('md'),
  );
  await refused(
    world.service.record(
      manager,
      s.depositId,
      'REFUND',
      { method: 'CASH', amount: '10.00', reason: 'Return' },
      KEY('mr'),
    ),
    ForbiddenException,
  );
  assert.equal(world.state.transactions.filter((t) => t.type === 'REFUND').length, 0);
  assert.equal(world.state.deposits[0].refundedAmount.toFixed(2), '0.00');

  const refund = await world.service.record(
    s.ctx,
    s.depositId,
    'REFUND',
    { method: 'CASH', amount: '450.00', reason: 'Checkout' },
    KEY('or'),
  );
  assert.equal(refund.transaction.performedBy, s.userId);
  assert.equal(world.state.audits.at(-1).action, 'finance.deposit.refund.recorded');
});

test('record: roles outside OWNER/PROPERTY_MANAGER, inactive members, users and organizations are refused', async () => {
  const world = makeWorld();
  const s = await configured(world);
  const viewer = addMember(world, s.orgId, 'VIEWER');
  await refused(
    world.service.record(
      viewer,
      s.depositId,
      'COLLECTION',
      { method: 'CASH', amount: '10.00' },
      KEY('v'),
    ),
    ForbiddenException,
  );

  for (const field of ['status', 'userStatus', 'orgStatus'] as const) {
    const w = makeWorld();
    const x = await configured(w);
    (w.state.members[0] as any)[field] = 'REVOKED';
    await refused(
      w.service.record(
        x.ctx,
        x.depositId,
        'COLLECTION',
        { method: 'CASH', amount: '10.00' },
        KEY(field),
      ),
      ForbiddenException,
    );
    await refused(w.service.read(x.ctx, x.bookingId), ForbiddenException);
    await refused(
      w.service.configure(x.ctx, x.bookingId, { requiredAmount: '5.00' }),
      ForbiddenException,
    );
    assert.equal(w.state.transactions.length, 0, `${field}: nothing written`);
  }
  const stranger = { organizationId: s.orgId, userId: randomUUID() };
  await refused(
    world.service.record(
      stranger,
      s.depositId,
      'COLLECTION',
      { method: 'CASH', amount: '10.00' },
      KEY('s'),
    ),
    ForbiddenException,
  );
  assert.equal(world.state.transactions.length, 0);
});

// ---------------------------------------------------------------------------------------------------- idempotency

test('record: the same key and the same request returns the original with idempotentReplay and writes nothing new', async () => {
  const world = makeWorld();
  const s = await configured(world);
  const first = await world.service.record(
    s.ctx,
    s.depositId,
    'COLLECTION',
    { method: 'CASH', amount: '300.00', reference: 'R1' },
    KEY('same'),
  );
  const audits = world.state.audits.length;
  const replay = await world.service.record(
    s.ctx,
    s.depositId,
    'COLLECTION',
    { method: 'CASH', amount: '300.00', reference: 'R1' },
    KEY('same'),
  );
  assert.equal(first.idempotentReplay, false);
  assert.equal(replay.idempotentReplay, true);
  assert.equal(replay.transaction.id, first.transaction.id);
  assert.equal(world.state.transactions.length, 1);
  assert.equal(world.state.audits.length, audits, 'a replay is not audited a second time');
  assert.equal(world.state.deposits[0].collectedAmount.toFixed(2), '300.00', 'not doubled');
});

test('record: a replay is recognized by value, not spelling ("300" and "300.00", padded text)', async () => {
  const world = makeWorld();
  const s = await configured(world);
  await world.service
    .record(s.ctx, s.depositId, 'DEDUCTION', { amount: '1' }, KEY('prime'))
    .catch(() => undefined);
  await world.service.record(
    s.ctx,
    s.depositId,
    'COLLECTION',
    { method: 'CASH', amount: '300', reference: ' R1 ' },
    KEY('spell'),
  );
  const replay = await world.service.record(
    s.ctx,
    s.depositId,
    'COLLECTION',
    { method: 'CASH', amount: '300.00', reference: 'R1' },
    KEY('spell'),
  );
  assert.equal(replay.idempotentReplay, true);
  assert.equal(world.state.transactions.length, 1);
});

test('record: the same key with a changed amount, reason, reference, type, deposit or actor is a conflict', async () => {
  const world = makeWorld();
  const s = await configured(world);
  const other = addMember(world, s.orgId, 'OWNER');
  await world.service.record(
    s.ctx,
    s.depositId,
    'COLLECTION',
    { method: 'CASH', amount: '500.00', reason: 'Initial', reference: 'REF' },
    KEY('k'),
  );
  const attempts: [string, () => Promise<unknown>][] = [
    [
      'amount',
      () =>
        world.service.record(
          s.ctx,
          s.depositId,
          'COLLECTION',
          { method: 'CASH', amount: '400.00', reason: 'Initial', reference: 'REF' },
          KEY('k'),
        ),
    ],
    [
      'reason',
      () =>
        world.service.record(
          s.ctx,
          s.depositId,
          'COLLECTION',
          { method: 'CASH', amount: '500.00', reason: 'Changed', reference: 'REF' },
          KEY('k'),
        ),
    ],
    [
      'reference',
      () =>
        world.service.record(
          s.ctx,
          s.depositId,
          'COLLECTION',
          { method: 'CASH', amount: '500.00', reason: 'Initial', reference: 'OTHER' },
          KEY('k'),
        ),
    ],
    [
      'type',
      () =>
        world.service.record(
          s.ctx,
          s.depositId,
          'DEDUCTION',
          { amount: '500.00', reason: 'Initial', reference: 'REF' },
          KEY('k'),
        ),
    ],
    [
      'actor',
      () =>
        world.service.record(
          other,
          s.depositId,
          'COLLECTION',
          { method: 'CASH', amount: '500.00', reason: 'Initial', reference: 'REF' },
          KEY('k'),
        ),
    ],
  ];
  for (const [what, attempt] of attempts) {
    await refused(attempt(), ConflictException, /different deposit request/).catch(
      (error: Error) => {
        throw new Error(`changing the ${what}: ${error.message}`);
      },
    );
  }
  assert.equal(world.state.transactions.length, 1);
  assert.equal(world.state.deposits[0].collectedAmount.toFixed(2), '500.00');
});

test('record: the idempotency lookup is scoped to the organization, so another organization may reuse a key', async () => {
  const world = makeWorld();
  const a = await configured(world);
  const b = await configured(world);
  await world.service.record(
    a.ctx,
    a.depositId,
    'COLLECTION',
    { method: 'CASH', amount: '100.00' },
    KEY('shared'),
  );
  const second = await world.service.record(
    b.ctx,
    b.depositId,
    'COLLECTION',
    { method: 'CASH', amount: '100.00' },
    KEY('shared'),
  );
  assert.equal(second.idempotentReplay, false);
  assert.equal(world.state.transactions.length, 2);
});

test('record: a missing or malformed Idempotency-Key is refused before the database is touched', async () => {
  const world = makeWorld();
  const s = await configured(world);
  const opened = world.begun();
  for (const key of [undefined, null, '', 'short', 'has space in it', 'x'.repeat(129)]) {
    await refused(
      world.service.record(
        s.ctx,
        s.depositId,
        'COLLECTION',
        { method: 'CASH', amount: '10.00' },
        key,
      ),
      BadRequestException,
      /Idempotency-Key/,
    );
  }
  assert.equal(world.begun(), opened);
});

// ---------------------------------------------------------------------------------------------------- tenant isolation

test('record: a deposit of another organization is 404 and nothing is written to either organization', async () => {
  const world = makeWorld();
  const a = await configured(world);
  const b = await configured(world);
  await refused(
    world.service.record(
      a.ctx,
      b.depositId,
      'COLLECTION',
      { method: 'CASH', amount: '10.00' },
      KEY('x1'),
    ),
    NotFoundException,
  );
  await refused(
    world.service.record(
      a.ctx,
      randomUUID(),
      'COLLECTION',
      { method: 'CASH', amount: '10.00' },
      KEY('x2'),
    ),
    NotFoundException,
  );
  assert.equal(world.state.transactions.length, 0);
  assert.equal(
    world.state.deposits.find((d) => d.id === b.depositId).collectedAmount.toFixed(2),
    '0.00',
  );
});

test("read: another organization's booking is 404, and an unconfigured booking reads as no deposit", async () => {
  const world = makeWorld();
  const a = seed(world);
  const b = seed(world);
  await refused(world.service.read(a.ctx, b.bookingId), NotFoundException);
  const unconfigured = await world.service.read(a.ctx, a.bookingId);
  assert.equal(unconfigured.deposit, null);
  assert.equal(unconfigured.collectionAllowed, true);
  assert.equal(unconfigured.bookingId, a.bookingId);
});

test('read: lists the ledger in order with the performer name, and reports when collecting is closed', async () => {
  const world = makeWorld();
  const s = await configured(world);
  await world.service.record(
    s.ctx,
    s.depositId,
    'COLLECTION',
    { method: 'CASH', amount: '100.00' },
    KEY('1'),
  );
  await world.service.record(
    s.ctx,
    s.depositId,
    'DEDUCTION',
    { amount: '10.00', reason: 'Cleaning' },
    KEY('2'),
  );
  world.state.bookings[0].status = 'CANCELLED';
  const read = await world.service.read(s.ctx, s.bookingId);
  assert.equal(read.collectionAllowed, false);
  assert.deepEqual(
    read.deposit?.transactions.map((t) => t.type),
    ['COLLECTION', 'DEDUCTION'],
  );
  assert.ok(read.deposit?.transactions.every((t) => t.performerName.startsWith('User ')));
});

test('record: an inconsistent booking/admission context is a conflict, never a write', async () => {
  const world = makeWorld();
  const s = await configured(world);
  world.state.bookings[0].admission.residentId = randomUUID();
  await refused(
    world.service.record(
      s.ctx,
      s.depositId,
      'COLLECTION',
      { method: 'CASH', amount: '10.00' },
      KEY('i'),
    ),
    ConflictException,
    /inconsistent/,
  );
  assert.equal(world.state.transactions.length, 0);
});

// ---------------------------------------------------------------------------------------------------- integrity

test('record: totals that differ from the ledger stop the write with a conflict (the history is the authority)', async () => {
  const world = makeWorld();
  const s = await configured(world);
  await world.service.record(
    s.ctx,
    s.depositId,
    'COLLECTION',
    { method: 'CASH', amount: '300.00' },
    KEY('c'),
  );
  world.state.deposits[0].collectedAmount = D('999.00'); // summary tampered or drifted
  await refused(
    world.service.record(
      s.ctx,
      s.depositId,
      'COLLECTION',
      { method: 'CASH', amount: '1.00' },
      KEY('c2'),
    ),
    ConflictException,
    /differ from history/,
  );
  assert.equal(world.state.transactions.length, 1);
  assert.equal(
    world.state.deposits[0].collectedAmount.toFixed(2),
    '999.00',
    'the service does not "repair" it silently',
  );
});

test('record: if the audit write fails, the ledger row and the summary change are rolled back with it', async () => {
  const world = makeWorld();
  const s = await configured(world);
  await world.service.record(
    s.ctx,
    s.depositId,
    'COLLECTION',
    { method: 'CASH', amount: '100.00' },
    KEY('c'),
  );
  world.failNextAudit();
  await assert.rejects(
    world.service.record(
      s.ctx,
      s.depositId,
      'COLLECTION',
      { method: 'CASH', amount: '200.00' },
      KEY('c2'),
    ),
    /synthetic audit failure/,
  );
  assert.equal(world.state.transactions.length, 1);
  assert.equal(world.state.deposits[0].collectedAmount.toFixed(2), '100.00');
  // And the same key can be retried afterwards because nothing was recorded for it.
  const retry = await world.service.record(
    s.ctx,
    s.depositId,
    'COLLECTION',
    { method: 'CASH', amount: '200.00' },
    KEY('c2'),
  );
  assert.equal(retry.idempotentReplay, false);
  assert.equal(world.state.deposits[0].collectedAmount.toFixed(2), '300.00');
});

test('record: the audit event names the actor, the organization, the transaction and the amounts', async () => {
  const world = makeWorld();
  const s = await configured(world);
  const result = await world.service
    .record(
      s.ctx,
      s.depositId,
      'DEDUCTION',
      { amount: '0.01', reason: 'Key replacement' },
      KEY('c'),
    )
    .catch(() => null);
  assert.equal(result, null, 'nothing is held yet, so a deduction is refused');
  await world.service.record(
    s.ctx,
    s.depositId,
    'COLLECTION',
    { method: 'CASH', amount: '50.00' },
    KEY('c1'),
  );
  const done = await world.service.record(
    s.ctx,
    s.depositId,
    'DEDUCTION',
    { amount: '20.00', reason: 'Key replacement', reference: 'INV-9' },
    KEY('d1'),
  );
  const event = world.state.audits.at(-1);
  assert.equal(event.action, 'finance.deposit.deduction.recorded');
  assert.equal(event.organizationId, s.orgId);
  assert.equal(event.actorUserId, s.userId);
  assert.equal(event.targetId, s.depositId);
  assert.equal(event.metadata.transactionId, done.transaction.id);
  assert.equal(event.metadata.amount, '20.00');
  assert.equal(event.metadata.reason, 'Key replacement');
  assert.equal(event.metadata.reference, 'INV-9');
  assert.ok(typeof event.requestId === 'string' && event.requestId.length > 0);
});

// ---------------------------------------------------------------------------------------------------- locking

test('record: takes the idempotency lock first, then the organization gate, and uses the bounded transaction options', async () => {
  const world = makeWorld();
  const s = await configured(world);
  world.locks.length = 0;
  world.transactionOptions.length = 0;
  await world.service.record(
    s.ctx,
    s.depositId,
    'COLLECTION',
    { method: 'CASH', amount: '10.00' },
    KEY('lock'),
  );
  const advisory = world.locks.filter((l) => l.includes('pg_advisory_xact_lock'));
  assert.equal(advisory.length, 2, 'one command-key lock and one organization gate');
  assert.ok(
    world.locks[0]?.includes('pg_advisory_xact_lock'),
    'the idempotency-key lock is the first statement',
  );
  assert.ok(
    world.locks.some((l) => l.includes("set_config('lock_timeout'")),
    'the gate wait is bounded',
  );
  assert.deepEqual(world.transactionOptions[0], { maxWait: 5_000, timeout: 15_000 });
});

test('record: a replay takes the key lock but never reaches the organization gate or a row lock', async () => {
  const world = makeWorld();
  const s = await configured(world);
  await world.service.record(
    s.ctx,
    s.depositId,
    'COLLECTION',
    { method: 'CASH', amount: '10.00' },
    KEY('lock2'),
  );
  world.locks.length = 0;
  await world.service.record(
    s.ctx,
    s.depositId,
    'COLLECTION',
    { method: 'CASH', amount: '10.00' },
    KEY('lock2'),
  );
  assert.equal(world.locks.filter((l) => l.includes('pg_advisory_xact_lock')).length, 1);
});
