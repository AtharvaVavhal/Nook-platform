import './helpers/preflight.js';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { ConflictException, ForbiddenException } from '@nestjs/common';
import { CheckInService } from '../../src/checkin/checkin.service.js';
import { PrismaService } from '../../src/database/prisma.service.js';
import { ResidentService } from '../../src/resident/resident.service.js';
import type { Prisma } from '../../src/generated/client.js';
import {
  TransferExecutionGate,
  TransferExecutionService,
  type TransferApproval,
  type TransferCommand,
} from '../../src/transfer/transfer.execution.js';
import { withMigratorClient } from './helpers/db.js';

// Transfer execution against a disposable PostgreSQL: the resident-level overlap rule through the REAL service and the REAL
// database query (not the mocked preview), and a transfer racing a check-in of the same resident through the real row locks.
// Synthetic organization, users, residents and beds only. The transfer approval gate is replaced by a test-only fixture gate
// (the production gate stays closed); nothing else in the execution path is replaced.

const prisma = new PrismaService();
const sql = (query: string, params: unknown[] = []) =>
  withMigratorClient(async (c) => (await c.query(query, params)).rows);

const ids = {
  org: randomUUID(),
  actor: randomUUID(),
  requester: randomUUID(),
  property: randomUUID(),
  floor: randomUUID(),
  room: randomUUID(),
};

/** The booking in every fixture ends on 2090-01-01, so the transfer period ends at IST midnight of that day. */
const BOOKING_END_IST_MIDNIGHT = '2089-12-31T18:30:00.000Z';
const ONE_SECOND = 1000;

class FixtureGate extends TransferExecutionGate {
  override assertConfigured() {}
  override async authorize(
    tx: Prisma.TransactionClient,
    command: TransferCommand,
  ): Promise<TransferApproval> {
    const row = await tx.auditEvent.findFirst({
      where: {
        organizationId: command.organizationId,
        action: 'test.transfer.approval',
        targetType: 'stay_assignment',
        metadata: { path: ['commandKey'], equals: command.idempotencyKey },
      },
    });
    const proof = row?.metadata as {
      residentId: string;
      destinationBedId: string;
      requestedByUserId: string;
      approvedByUserId: string;
      bookingId: string;
    } | null;
    if (
      !proof ||
      proof.residentId !== command.residentId ||
      proof.destinationBedId !== command.destinationBedId
    )
      throw new ForbiddenException({ code: 'INSUFFICIENT_ROLE' });
    return {
      approvalId: row!.id,
      requestedByUserId: proof.requestedByUserId,
      approvedByUserId: proof.approvedByUserId,
      sourceAssignmentId: row!.targetId!,
      bookingId: proof.bookingId,
    };
  }
  override async validateFinance() {}
  override async recordFinanceReview() {}
}
const gate = new FixtureGate();
const engineOn = (db: PrismaService) =>
  new TransferExecutionService(db, gate, {
    receiptSecret: () => 'disposable-transfer-receipt-secret-32chars',
  });
const engine = () => engineOn(prisma);

test.before(async () => {
  await sql("INSERT INTO organizations(id,name,updated_at) VALUES($1,'Transfer execution',now())", [
    ids.org,
  ]);
  for (const [u, n] of [
    [ids.actor, 'Owner'],
    [ids.requester, 'Requester'],
  ] as const)
    await sql(
      "INSERT INTO users(id,login_identifier,password_hash,display_name,updated_at) VALUES($1,$2,'fixture-only',$3,now())",
      [u, `${u}@nook.test.invalid`, n],
    );
  await sql(
    "INSERT INTO memberships(organization_id,user_id,role) VALUES($1,$2,'OWNER'),($1,$3,'PROPERTY_MANAGER')",
    [ids.org, ids.actor, ids.requester],
  );
  await sql(
    "INSERT INTO properties(id,organization_id,code,name,updated_at) VALUES($1::uuid,$2,$1::text,'P',now())",
    [ids.property, ids.org],
  );
  await sql(
    "INSERT INTO floors(id,organization_id,property_id,label,ordinal,updated_at) VALUES($1,$2,$3,'F',0,now())",
    [ids.floor, ids.org, ids.property],
  );
  await sql(
    "INSERT INTO rooms(id,organization_id,property_id,floor_id,label,updated_at) VALUES($1,$2,$3,$4,'R',now())",
    [ids.room, ids.org, ids.property, ids.floor],
  );
});
test.after(async () => {
  await prisma.onModuleDestroy();
});

// ------------------------------------------------------------------ fixtures
async function bed(): Promise<string> {
  const id = randomUUID();
  await sql(
    'INSERT INTO beds(id,organization_id,property_id,room_id,label,updated_at) VALUES($1,$2,$3,$4,$5,now())',
    [id, ids.org, ids.property, ids.room, `Bed ${id}`],
  );
  return id;
}
interface Stay {
  resident: string;
  source: string;
  booking: string;
  admission: string;
  checkin: string;
}
/** A resident with an open booking (2020-01-01 to 2090-01-01), admission, check-in and one ACTIVE original assignment. */
async function stay(): Promise<Stay> {
  const f: Stay = {
    resident: randomUUID(),
    source: await bed(),
    booking: randomUUID(),
    admission: randomUUID(),
    checkin: randomUUID(),
  };
  await sql(
    "INSERT INTO residents(id,organization_id,first_name,last_name,updated_at) VALUES($1,$2,'Transfer','Fixture',now())",
    [f.resident, ids.org],
  );
  await sql(
    "INSERT INTO bookings(id,organization_id,resident_id,bed_id,start_date,end_date,monthly_price,updated_at) VALUES($1,$2,$3,$4,'2020-01-01','2090-01-01',5000,now())",
    [f.booking, ids.org, f.resident, f.source],
  );
  await sql(
    "INSERT INTO admissions(id,organization_id,booking_id,resident_id,bed_id,admission_date,status,updated_at) VALUES($1,$2,$3,$4,$5,'2020-01-01','ADMITTED',now())",
    [f.admission, ids.org, f.booking, f.resident, f.source],
  );
  await sql(
    "INSERT INTO check_ins(id,organization_id,admission_id,resident_id,bed_id,booking_id,check_in_at,updated_at) VALUES($1,$2,$3,$4,$5,$6,'2020-01-01',now())",
    [f.checkin, ids.org, f.admission, f.resident, f.source, f.booking],
  );
  await sql(
    "INSERT INTO stay_assignments(organization_id,booking_id,resident_id,bed_id,kind,status,start_at) VALUES($1,$2,$3,$4,'ORIGINAL','ACTIVE','2020-01-01')",
    [ids.org, f.booking, f.resident, f.source],
  );
  return f;
}
/** A transfer command with its test approval, effective one hour ago (inside the booking, not in the future). */
async function command(f: Stay, destinationBedId: string): Promise<TransferCommand> {
  const current = (
    await sql("SELECT id FROM stay_assignments WHERE booking_id=$1 AND status='ACTIVE'", [
      f.booking,
    ])
  )[0] as { id: string };
  const c: TransferCommand = {
    organizationId: ids.org,
    actorUserId: ids.actor,
    actorRole: 'OWNER',
    residentId: f.resident,
    destinationBedId,
    effectiveAt: new Date(Date.now() - 60 * 60 * 1000),
    idempotencyKey: randomUUID(),
    reason: 'Disposable transfer execution test',
  };
  await prisma.db.auditEvent.create({
    data: {
      organizationId: ids.org,
      actorUserId: ids.actor,
      action: 'test.transfer.approval',
      targetType: 'stay_assignment',
      targetId: current.id,
      requestId: randomUUID(),
      metadata: {
        commandKey: c.idempotencyKey,
        residentId: f.resident,
        destinationBedId,
        bookingId: f.booking,
        requestedByUserId: ids.requester,
        approvedByUserId: ids.actor,
      },
    },
  });
  return c;
}
/** Another stay of the SAME resident on a different bed and booking, so the database holds two stays for one resident. */
async function otherStayOf(
  residentId: string,
  startAt: string,
  status: 'ACTIVE' | 'COMPLETED' = 'ACTIVE',
  endAt: string | null = null,
): Promise<{ booking: string; bed: string }> {
  const bedId = await bed();
  const booking = randomUUID();
  await sql(
    "INSERT INTO bookings(id,organization_id,resident_id,bed_id,start_date,end_date,monthly_price,updated_at) VALUES($1,$2,$3,$4,'2090-01-01','2092-01-01',5000,now())",
    [booking, ids.org, residentId, bedId],
  );
  await sql(
    `INSERT INTO stay_assignments(organization_id,booking_id,resident_id,bed_id,kind,status,start_at,end_at)
     VALUES($1,$2,$3,$4,'ORIGINAL',$5::"StayAssignmentStatus",$6::timestamptz,$7::timestamptz)`,
    [ids.org, booking, residentId, bedId, status, startAt, endAt],
  );
  return { booking, bed: bedId };
}

interface Assignment {
  kind: string;
  status: string;
  bed_id: string;
  start_at: Date;
  end_at: Date | null;
}
const assignmentsOf = (booking: string) =>
  sql(
    'SELECT kind, status, bed_id, start_at, end_at FROM stay_assignments WHERE booking_id=$1 ORDER BY start_at, created_at',
    [booking],
  ) as Promise<Assignment[]>;
const countOf = async (query: string, params: unknown[]) =>
  Number(((await sql(query, params))[0] as { n: string | number }).n);
const transfersOf = (booking: string) =>
  countOf('SELECT count(*)::int AS n FROM transfers WHERE booking_id=$1', [booking]);
const receiptsOf = (booking: string) =>
  countOf(
    `SELECT count(*)::int AS n FROM transfer_command_receipts r JOIN transfers t ON t.id=r.transfer_id WHERE t.booking_id=$1`,
    [booking],
  );

async function assertTransferred(f: Stay, destination: string, effectiveAt: Date) {
  const rows = await assignmentsOf(f.booking);
  assert.equal(rows.length, 2, 'the source segment and one transfer segment');
  assert.equal(rows[0]!.status, 'COMPLETED');
  assert.equal(
    rows[0]!.end_at?.getTime(),
    effectiveAt.getTime(),
    'the source ends at the effective time',
  );
  assert.equal(rows[1]!.kind, 'TRANSFER');
  assert.equal(rows[1]!.status, 'ACTIVE');
  assert.equal(rows[1]!.bed_id, destination);
  assert.equal(rows[1]!.start_at.getTime(), effectiveAt.getTime());
  assert.equal(rows.filter((r) => r.status === 'ACTIVE').length, 1, 'exactly one active segment');
  assert.equal(await transfersOf(f.booking), 1);
  assert.equal(await receiptsOf(f.booking), 1);
}
async function assertRefusedWithoutEffect(f: Stay, destination: string) {
  const rows = await assignmentsOf(f.booking);
  assert.equal(rows.length, 1, 'no transfer segment was written');
  assert.equal(rows[0]!.status, 'ACTIVE');
  assert.equal(rows[0]!.end_at, null, 'the source segment is still open');
  assert.equal(rows[0]!.bed_id, f.source);
  assert.equal(await transfersOf(f.booking), 0);
  assert.equal(await receiptsOf(f.booking), 0);
  assert.equal(
    await countOf('SELECT count(*)::int AS n FROM stay_assignments WHERE bed_id=$1', [destination]),
    0,
    'the destination bed received nothing',
  );
}
const OVERLAP_MESSAGE = 'Resident has an overlapping effective stay on another bed.';
function isOverlapConflict(error: unknown): boolean {
  if (!(error instanceof ConflictException)) return false;
  const body = error.getResponse() as { code?: string; message?: string };
  return body.code === 'CONFLICT' && body.message === OVERLAP_MESSAGE;
}

// ------------------------------------------------------------------ resident overlap through the real execution path
test('overlap: a transfer is refused when the same resident has another active stay that overlaps the period (real query)', async () => {
  const f = await stay();
  await otherStayOf(f.resident, '2021-01-01T00:00:00.000Z');
  const destination = await bed();
  await assert.rejects(
    async () => engine().execute(await command(f, destination)),
    isOverlapConflict,
  );
  await assertRefusedWithoutEffect(f, destination);
});

test('overlap: the source assignment is excluded, so a resident with no other stay transfers normally', async () => {
  const f = await stay();
  const destination = await bed();
  const c = await command(f, destination);
  await engine().execute(c);
  await assertTransferred(f, destination, c.effectiveAt);
});

test('overlap: another resident’s overlapping stay never blocks the transfer', async () => {
  const f = await stay();
  await stay(); // a different resident, active on its own bed over the same period
  const destination = await bed();
  const c = await command(f, destination);
  await engine().execute(c);
  await assertTransferred(f, destination, c.effectiveAt);
});

test('overlap: a completed (closed) stay of the same resident does not overlap', async () => {
  const f = await stay();
  await otherStayOf(
    f.resident,
    '2019-01-01T00:00:00.000Z',
    'COMPLETED',
    '2019-06-01T00:00:00.000Z',
  );
  const destination = await bed();
  const c = await command(f, destination);
  await engine().execute(c);
  await assertTransferred(f, destination, c.effectiveAt);
});

// The end-side comparison (`end_at > effectiveAt`) cannot be reached with an ACTIVE stay: an ACTIVE assignment always has a NULL
// end (table constraint), and only a COMPLETED final segment can be given an effective end by a correction. So the one legitimate
// adjacent case is a stay that ENDED exactly at the effective time, which is half-open and must not overlap it.
test('overlap boundary: another stay of the same resident that ended exactly at the effective time does not overlap', async () => {
  const f = await stay();
  const destination = await bed();
  const c = await command(f, destination);
  await otherStayOf(
    f.resident,
    '2019-01-01T00:00:00.000Z',
    'COMPLETED',
    c.effectiveAt.toISOString(),
  );
  await engine().execute(c);
  await assertTransferred(f, destination, c.effectiveAt);
});

test('overlap boundary: the period ends at IST midnight of the booking end date, exclusive', async () => {
  // one second before the end: inside the period, refused
  const before = await stay();
  await otherStayOf(
    before.resident,
    new Date(Date.parse(BOOKING_END_IST_MIDNIGHT) - ONE_SECOND).toISOString(),
  );
  const destinationBefore = await bed();
  await assert.rejects(
    async () => engine().execute(await command(before, destinationBefore)),
    isOverlapConflict,
  );
  await assertRefusedWithoutEffect(before, destinationBefore);

  // exactly at the end: the period is half-open, so back-to-back stays are allowed
  const at = await stay();
  await otherStayOf(at.resident, BOOKING_END_IST_MIDNIGHT);
  const destinationAt = await bed();
  const cAt = await command(at, destinationAt);
  await engine().execute(cAt);
  await assertTransferred(at, destinationAt, cAt.effectiveAt);
});

test('overlap boundary: the end is IST midnight, not UTC midnight (a stay starting 01:30 IST on the end date does not overlap)', async () => {
  const f = await stay();
  // 2089-12-31T20:00:00Z is 01:30 on 2090-01-01 in Asia/Kolkata: after the IST period end, but before UTC midnight of that day
  await otherStayOf(f.resident, '2089-12-31T20:00:00.000Z');
  const destination = await bed();
  const c = await command(f, destination);
  await engine().execute(c);
  await assertTransferred(f, destination, c.effectiveAt);
});

// ------------------------------------------------------------------ transfer racing a check-in of the same resident
// The operation under test is held, by the test, immediately after it has really acquired the resident row lock. While it is
// held, the other operation is started and observed (in pg_locks, which any role may read) to be queued on that same row.
// Only then is the hold released. There are no sleeps standing in for ordering: each step waits on an observed condition.

/** A Prisma facade whose transactions hold ONE chosen statement (the first match) after it has really executed. */
function holdingPrisma(matches: (statement: string) => boolean) {
  let reached!: () => void;
  const reachedPromise = new Promise<void>((resolve) => (reached = resolve));
  let open!: () => void;
  const released = new Promise<void>((resolve) => (open = resolve));
  let held = 0;
  const textOf = (query: unknown): string =>
    Array.isArray(query)
      ? query.join('?')
      : typeof query === 'string'
        ? query
        : String((query as { sql?: string } | null)?.sql ?? '');
  const holdIfMatching = async (statement: string) => {
    if (held === 0 && matches(statement)) {
      held += 1;
      reached();
      await released;
    }
  };
  const hookTransaction = (tx: Prisma.TransactionClient) =>
    new Proxy(tx, {
      get(target, key) {
        if (key === '$queryRaw')
          return async (query: unknown, ...values: unknown[]) => {
            const rows = await Reflect.apply(target.$queryRaw, target, [query, ...values]);
            await holdIfMatching(textOf(query));
            return rows;
          };
        if (key === '$queryRawUnsafe')
          return async (query: string, ...values: unknown[]) => {
            const rows = await Reflect.apply(target.$queryRawUnsafe, target, [query, ...values]);
            await holdIfMatching(query);
            return rows;
          };
        const value = Reflect.get(target, key);
        return typeof value === 'function' ? value.bind(target) : value;
      },
    });
  const db = new Proxy(prisma.db, {
    get(target, key) {
      if (key === '$transaction')
        return (
          fn: (tx: Prisma.TransactionClient) => Promise<unknown>,
          options?: Record<string, unknown>,
        ) =>
          Reflect.apply(target.$transaction, target, [
            (tx: Prisma.TransactionClient) => fn(hookTransaction(tx)),
            options,
          ]);
      const value = Reflect.get(target, key);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
  return {
    facade: { db } as unknown as PrismaService,
    /** Resolves once the chosen statement has run and is held; fails (instead of hanging) if it is never issued. */
    mustReach: async () => {
      let timer: NodeJS.Timeout | undefined;
      try {
        await Promise.race([
          reachedPromise,
          new Promise<never>((_resolve, reject) => {
            timer = setTimeout(
              () => reject(new Error('the operation never issued the statement the test holds')),
              15_000,
            );
          }),
        ]);
      } finally {
        clearTimeout(timer);
      }
    },
    release: () => open(),
    heldCount: () => held,
  };
}
const isResidentRowLock = (statement: string) =>
  /FROM residents WHERE id/i.test(statement) && /FOR UPDATE/i.test(statement);

/**
 * Waits (by looking, not by sleeping) until some backend is queued behind another transaction's lock, and returns the kind of
 * lock it is queued on. Both operations open with the organization-wide lifecycle gate (a transaction-scoped advisory lock),
 * so inside one organization the second operation waits there, before it can reach the first operation's resident row.
 */
async function untilAnotherOperationIsWaiting(): Promise<string> {
  for (let attempt = 0; attempt < 5000; attempt += 1) {
    const rows = (await sql(
      `SELECT locktype FROM pg_locks WHERE NOT granted AND pid <> pg_backend_pid() LIMIT 1`,
    )) as Array<{ locktype: string }>;
    if (rows.length > 0) return rows[0]!.locktype;
    await new Promise<void>((resolve) => setImmediate(resolve));
  }
  assert.fail('the second operation never waited behind the first');
}
/** No transaction of the runtime role is left holding or awaiting a row or transaction lock. */
async function assertNoLocksLeft(): Promise<void> {
  const rows = (await sql(
    `SELECT locktype, granted FROM pg_locks WHERE pid <> pg_backend_pid() AND locktype IN ('tuple','transactionid')`,
  )) as Array<{ locktype: string; granted: boolean }>;
  assert.deepEqual(rows, [], 'every transaction has ended: no row or transaction lock remains');
}
const isDeadlock = (error: unknown) =>
  /deadlock|40P01/i.test(String((error as { message?: string } | null)?.message ?? ''));

/** A resident with a stay (A) and a SECOND admitted booking on another bed (X) whose check-in would conflict with that stay. */
async function transferAndCompetingCheckIn() {
  const f = await stay();
  const x = await bed();
  const secondBooking = randomUUID();
  const secondAdmission = randomUUID();
  await sql(
    "INSERT INTO bookings(id,organization_id,resident_id,bed_id,start_date,end_date,monthly_price,updated_at) VALUES($1,$2,$3,$4,'2020-01-01','2090-01-01',5000,now())",
    [secondBooking, ids.org, f.resident, x],
  );
  await sql(
    "INSERT INTO admissions(id,organization_id,booking_id,resident_id,bed_id,admission_date,status,updated_at) VALUES($1,$2,$3,$4,$5,'2020-01-01','ADMITTED',now())",
    [secondAdmission, ids.org, secondBooking, f.resident, x],
  );
  return { f, destination: await bed(), x, secondBooking, secondAdmission };
}
async function assertFinalStateIsConsistent(
  s: Awaited<ReturnType<typeof transferAndCompetingCheckIn>>,
  effectiveAt: Date,
) {
  await assertTransferred(s.f, s.destination, effectiveAt);
  // the check-in lost cleanly: no check-in, no assignment and no audit trail for the second admission
  assert.equal(
    await countOf('SELECT count(*)::int AS n FROM check_ins WHERE admission_id=$1', [
      s.secondAdmission,
    ]),
    0,
    'no check-in row for the refused check-in',
  );
  assert.equal(
    await countOf('SELECT count(*)::int AS n FROM stay_assignments WHERE booking_id=$1', [
      s.secondBooking,
    ]),
    0,
    'no assignment for the refused check-in',
  );
  assert.equal(
    await countOf(
      `SELECT count(*)::int AS n FROM audit_events WHERE action='checkin.created' AND metadata->>'admissionId'=$1`,
      [s.secondAdmission],
    ),
    0,
    'no check-in audit event for the refused check-in',
  );
  // the resident has exactly one active check-in (the original) and exactly one active effective stay, and no two overlap
  assert.equal(
    await countOf(
      `SELECT count(*)::int AS n FROM check_ins WHERE resident_id=$1 AND status='ACTIVE'`,
      [s.f.resident],
    ),
    1,
  );
  assert.equal(
    await countOf(
      `SELECT count(*)::int AS n FROM effective_stay_assignments WHERE resident_id=$1 AND status='ACTIVE'`,
      [s.f.resident],
    ),
    1,
    'the resident has a single active effective stay',
  );
  const overlapping = await sql(
    `SELECT 1 FROM effective_stay_assignments a JOIN effective_stay_assignments b
       ON a.resident_id = b.resident_id AND a.id < b.id
      AND tstzrange(a.start_at, a.end_at, '[)') && tstzrange(b.start_at, b.end_at, '[)')
    WHERE a.resident_id = $1`,
    [s.f.resident],
  );
  assert.deepEqual(overlapping, [], 'no two effective stays of the resident overlap');
  await assertNoLocksLeft();
}
const checkInOf = (db: PrismaService, admissionId: string) =>
  new CheckInService(db).create(ids.org, { admissionId }, ids.actor);

test('race: while a transfer holds the resident row lock, a check-in of the same resident waits behind it, then is refused; the transfer commits', async () => {
  const s = await transferAndCompetingCheckIn();
  const held = holdingPrisma(isResidentRowLock);
  const c = await command(s.f, s.destination);
  try {
    const transfer = Promise.allSettled([engineOn(held.facade).execute(c)]);
    await held.mustReach(); // the transfer really holds the organization gate and the resident row lock now
    const checkIn = Promise.allSettled([checkInOf(prisma, s.secondAdmission)]);
    assert.equal(
      await untilAnotherOperationIsWaiting(),
      'advisory',
      'the check-in waits on the organization lifecycle gate, which serializes it with the transfer',
    );
    assert.equal(
      await countOf('SELECT count(*)::int AS n FROM check_ins WHERE admission_id=$1', [
        s.secondAdmission,
      ]),
      0,
      'the waiting check-in has written nothing',
    );
    assert.equal(await transfersOf(s.f.booking), 0, 'the held transfer has not committed yet');
    held.release();

    const [[transferResult], [checkInResult]] = await Promise.all([transfer, checkIn]);
    assert.equal(held.heldCount(), 1);
    assert.equal(transferResult!.status, 'fulfilled', JSON.stringify(transferResult));
    assert.equal(checkInResult!.status, 'rejected', 'the check-in loses');
    const refusal = (checkInResult as PromiseRejectedResult).reason;
    assert.ok(refusal instanceof ConflictException, `a clean 409, got ${String(refusal)}`);
    assert.ok(!isDeadlock(refusal));
    await assertFinalStateIsConsistent(s, c.effectiveAt);
  } finally {
    held.release(); // never leave a held transaction behind, even when an assertion above fails
  }
});

test('race: while a check-in holds the resident row lock, a transfer of the same resident waits behind it, then commits; the check-in is refused', async () => {
  const s = await transferAndCompetingCheckIn();
  const held = holdingPrisma(isResidentRowLock);
  const c = await command(s.f, s.destination);
  try {
    const checkIn = Promise.allSettled([checkInOf(held.facade, s.secondAdmission)]);
    await held.mustReach(); // the check-in really holds the organization gate and the resident row lock now
    const transfer = Promise.allSettled([engine().execute(c)]);
    assert.equal(
      await untilAnotherOperationIsWaiting(),
      'advisory',
      'the transfer waits on the organization lifecycle gate, which serializes it with the check-in',
    );
    assert.equal(await transfersOf(s.f.booking), 0, 'the waiting transfer has written nothing');
    held.release();

    const [[checkInResult], [transferResult]] = await Promise.all([checkIn, transfer]);
    assert.equal(held.heldCount(), 1);
    assert.equal(checkInResult!.status, 'rejected', 'the check-in loses');
    const refusal = (checkInResult as PromiseRejectedResult).reason;
    assert.ok(refusal instanceof ConflictException, `a clean 409, got ${String(refusal)}`);
    assert.ok(!isDeadlock(refusal));
    assert.equal(transferResult!.status, 'fulfilled', JSON.stringify(transferResult));
    await assertFinalStateIsConsistent(s, c.effectiveAt);
  } finally {
    held.release();
  }
});

// ------------------------------------------------------------------ what the resident row lock protects that the gate does not
// ResidentService (status changes, archive) takes NO organization gate: it relies on the resident ROW lock alone. A transfer
// re-checks that the resident is ACTIVE; only its own resident row lock stops a staff status change landing between that check
// and the commit. The transfer is held right after its resident and booking row locks; the status change must then be seen
// waiting on a row/transaction lock (not on the organization gate) until the transfer is released.
const isBookingRowLock = (statement: string) =>
  /FROM bookings WHERE id/i.test(statement) && /FOR UPDATE/i.test(statement);

/** Looks (no sleeping) until some backend waits behind another's lock, or the watched operation finishes first. */
async function untilWaitingOrDone(isDone: () => boolean): Promise<string | null> {
  for (let attempt = 0; attempt < 5000 && !isDone(); attempt += 1) {
    const rows = (await sql(
      `SELECT locktype FROM pg_locks WHERE NOT granted AND pid <> pg_backend_pid() LIMIT 1`,
    )) as Array<{ locktype: string }>;
    if (rows.length > 0) return rows[0]!.locktype;
    await new Promise<void>((resolve) => setImmediate(resolve));
  }
  return null;
}

test('lock: a staff status change of the resident waits for the transfer’s resident row lock (the one writer with no organization gate)', async () => {
  const f = await stay();
  const destination = await bed();
  const held = holdingPrisma(isBookingRowLock);
  const c = await command(f, destination);
  try {
    const transfer = Promise.allSettled([engineOn(held.facade).execute(c)]);
    await held.mustReach(); // the transfer holds the gate, the resident row and the booking row
    let statusChangeDone = false;
    const statusChange = Promise.allSettled([
      new ResidentService(prisma).update(ids.org, f.resident, { status: 'INACTIVE' } as never),
    ]).then((result) => {
      statusChangeDone = true;
      return result;
    });
    const waitingOn = await untilWaitingOrDone(() => statusChangeDone);
    assert.notEqual(
      waitingOn,
      null,
      'the status change completed while the transfer was still held: nothing stopped it landing mid-transfer',
    );
    assert.ok(
      ['transactionid', 'tuple'].includes(waitingOn!),
      `the status change waits on a row/transaction lock, not the gate (saw ${waitingOn})`,
    );
    assert.equal(
      (await sql('SELECT status FROM residents WHERE id=$1', [f.resident]))[0]!.status,
      'ACTIVE',
      'the waiting status change has not been applied',
    );
    held.release();

    const [[transferResult], [changeResult]] = await Promise.all([transfer, statusChange]);
    assert.equal(transferResult!.status, 'fulfilled', JSON.stringify(transferResult));
    assert.equal(changeResult!.status, 'fulfilled', JSON.stringify(changeResult));
    await assertTransferred(f, destination, c.effectiveAt);
    assert.equal(
      (await sql('SELECT status FROM residents WHERE id=$1', [f.resident]))[0]!.status,
      'INACTIVE',
      'the status change applied after the transfer committed',
    );
    await assertNoLocksLeft();
  } finally {
    held.release();
  }
});
