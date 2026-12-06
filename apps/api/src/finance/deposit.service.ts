import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { createHash } from 'node:crypto';
import { Prisma, type DepositTransaction, type ResidentDeposit } from '../generated/client.js';
import { PrismaService } from '../database/prisma.service.js';
import { acquireOrgGate, ORDINARY_TX_OPTIONS } from '../common/org-gate.js';
import { istDateOf } from '../common/time.js';
import { auditRequestId } from '../observability/request-context.js';
import { depositStatus, readDepositReport } from './deposit-reporting.js';
import type { ResidentAuthContext } from '../resident-auth/resident-auth.types.js';
import {
  assertDepositAmount,
  settlementStatus,
  stayIsOver,
  depositBody,
  depositDate,
  depositKey,
  depositMethod,
  depositMoney,
  depositNotes,
  hasNoEffectiveMoney,
  ledgerTotals,
  totalsAfterReversal,
  totalsMatch,
  depositText,
  type DepositKind,
} from './deposit.rules.js';

type Context = { organizationId: string; userId: string };
type Tx = Prisma.TransactionClient;

const dateOnly = (value: Date | null | undefined) =>
  value ? value.toISOString().slice(0, 10) : null;
const sha256 = (parts: unknown[]) =>
  createHash('sha256').update(JSON.stringify(parts)).digest('hex');

@Injectable()
export class DepositService {
  constructor(@Inject(PrismaService) private readonly prisma: PrismaService) {}

  private async authority(tx: Tx, ctx: Context, ownerOnly = false) {
    const member = await tx.membership.findUnique({
      where: { organizationId_userId: { organizationId: ctx.organizationId, userId: ctx.userId } },
      include: { user: { select: { status: true } }, organization: { select: { status: true } } },
    });
    if (
      !member ||
      member.status !== 'ACTIVE' ||
      member.user.status !== 'ACTIVE' ||
      member.organization.status !== 'ACTIVE' ||
      !['OWNER', 'PROPERTY_MANAGER'].includes(member.role) ||
      (ownerOnly && member.role !== 'OWNER')
    )
      throw new ForbiddenException('You are not permitted to perform this deposit operation');
  }

  private async booking(tx: Tx, ctx: Context, bookingId: string) {
    const booking = await tx.booking.findFirst({
      where: { id: bookingId, organizationId: ctx.organizationId },
      include: {
        resident: true,
        admission: true,
        checkIns: true,
        bed: { include: { room: { include: { floor: { include: { property: true } } } } } },
      },
    });
    if (!booking) throw new NotFoundException('Booking not found');
    if (
      booking.resident.organizationId !== ctx.organizationId ||
      (booking.admission &&
        (booking.admission.organizationId !== ctx.organizationId ||
          booking.admission.bookingId !== booking.id ||
          booking.admission.residentId !== booking.residentId))
    )
      throw new ConflictException('Booking resident/admission context is inconsistent');
    return booking;
  }

  private async lockBooking(tx: Tx, ctx: Context, bookingId: string) {
    const rows = await tx.$queryRaw<{ id: string }[]>`
      SELECT id FROM bookings WHERE id=${bookingId}::uuid AND organization_id=${ctx.organizationId}::uuid FOR UPDATE`;
    if (!rows.length) throw new NotFoundException('Booking not found');
    return this.booking(tx, ctx, bookingId);
  }

  private async lockDeposit(tx: Tx, ctx: Context, depositId: string) {
    const rows = await tx.$queryRaw<{ id: string }[]>`
      SELECT id FROM resident_deposits WHERE id=${depositId}::uuid AND organization_id=${ctx.organizationId}::uuid FOR UPDATE`;
    if (!rows.length) throw new NotFoundException('Deposit not found');
    return tx.residentDeposit.findUniqueOrThrow({ where: { id: depositId } });
  }

  private collectingAllowed(booking: { status: string; admission: { status: string } | null }) {
    return booking.status === 'CONFIRMED' && booking.admission?.status !== 'CANCELLED';
  }

  private summary(deposit: ResidentDeposit) {
    return {
      id: deposit.id,
      requiredAmount: deposit.requiredAmount.toFixed(2),
      collectedAmount: deposit.collectedAmount.toFixed(2),
      deductedAmount: deposit.deductedAmount.toFixed(2),
      refundedAmount: deposit.refundedAmount.toFixed(2),
      heldBalance: deposit.collectedAmount
        .minus(deposit.deductedAmount)
        .minus(deposit.refundedAmount)
        .toFixed(2),
      outstandingCollection: deposit.requiredAmount.minus(deposit.collectedAmount).toFixed(2),
      createdAt: deposit.createdAt.toISOString(),
      updatedAt: deposit.updatedAt.toISOString(),
    };
  }

  private event(event: DepositTransaction) {
    return {
      id: event.id,
      depositId: event.depositId,
      type: event.type,
      amount: event.amount.toFixed(2),
      reason: event.reason,
      reference: event.reference,
      performedBy: event.performedBy,
      method: event.method ?? null,
      transactionDate: dateOnly(event.transactionDate),
      notes: event.notes ?? null,
      openingEffectiveDate: dateOnly(event.openingEffectiveDate),
      reversesTransactionId: event.reversesTransactionId ?? null,
      createdAt: event.createdAt.toISOString(),
    };
  }

  private async audit(
    tx: Tx,
    ctx: Context,
    id: string,
    action: string,
    metadata: Prisma.InputJsonObject,
  ) {
    await tx.auditEvent.create({
      data: {
        organizationId: ctx.organizationId,
        actorUserId: ctx.userId,
        action,
        targetType: 'resident_deposit',
        targetId: id,
        requestId: auditRequestId(),
        metadata,
      },
    });
  }

  async report(ctx: Context, query: unknown) {
    return this.prisma.db.$transaction(
      async (tx) => {
        await this.authority(tx, ctx);
        return readDepositReport(tx, ctx.organizationId, query);
      },
      { ...ORDINARY_TX_OPTIONS, isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead },
    );
  }

  async forResident(ctx: Context, residentId: string) {
    return this.prisma.db.$transaction(
      async (tx) => {
        await this.authority(tx, ctx);
        if (
          !(await tx.resident.findFirst({
            where: { id: residentId, organizationId: ctx.organizationId },
          }))
        )
          throw new NotFoundException('Resident not found');
        const rows = await tx.booking.findMany({
          where: { residentId, organizationId: ctx.organizationId },
          include: { deposit: true, admission: true, checkIns: true },
          orderBy: [{ startDate: 'desc' }, { id: 'desc' }],
        });
        return {
          items: rows.map((b) => ({
            bookingId: b.id,
            startDate: dateOnly(b.startDate),
            endDate: dateOnly(b.endDate),
            bookingStatus: b.status,
            deposit: b.deposit
              ? {
                  ...this.summary(b.deposit),
                  settlementStatus: settlementStatus(b.deposit, stayIsOver(b, b.checkIns)),
                }
              : null,
          })),
        };
      },
      { ...ORDINARY_TX_OPTIONS, isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead },
    );
  }

  async read(ctx: Context, bookingId: string) {
    return this.prisma.db.$transaction(
      async (tx) => {
        await this.authority(tx, ctx);
        const booking = await this.booking(tx, ctx, bookingId);
        const deposit = await tx.residentDeposit.findUnique({
          where: { bookingId_organizationId: { bookingId, organizationId: ctx.organizationId } },
          include: {
            transactions: {
              orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
              include: { performer: { select: { displayName: true } } },
            },
          },
        });
        return {
          bookingId,
          residentId: booking.residentId,
          residentName: `${booking.resident.firstName} ${booking.resident.lastName}`,
          hostelName: booking.bed.room.floor.property.name,
          bookingStatus: booking.status,
          settlementStatus: deposit
            ? settlementStatus(deposit, stayIsOver(booking, booking.checkIns))
            : null,
          admissionId: booking.admission?.id ?? null,
          collectionAllowed: this.collectingAllowed(booking),
          deposit: deposit
            ? {
                ...this.summary(deposit),
                // Never repaired here: a mismatch is shown to the owner and blocks further entries.
                ledgerConsistent: totalsMatch(deposit, ledgerTotals(deposit.transactions)),
                transactions: deposit.transactions.map((event) => ({
                  ...this.event(event),
                  performerName: event.performer.displayName,
                  reversedByTransactionId:
                    deposit.transactions.find((other) => other.reversesTransactionId === event.id)
                      ?.id ?? null,
                })),
              }
            : null,
        };
      },
      { ...ORDINARY_TX_OPTIONS, isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead },
    );
  }

  async configure(ctx: Context, bookingId: string, value: unknown) {
    const body = depositBody(value, ['requiredAmount']);
    const amount = depositMoney(body.requiredAmount, true);
    return this.prisma.db.$transaction(async (tx) => {
      await acquireOrgGate(tx, ctx.organizationId);
      const booking = await this.lockBooking(tx, ctx, bookingId);
      await this.authority(tx, ctx);
      const existing = await tx.residentDeposit.findUnique({
        where: {
          bookingId_organizationId: { bookingId, organizationId: ctx.organizationId },
        },
      });
      if (existing?.requiredAmount.equals(amount)) return this.summary(existing);
      if (!this.collectingAllowed(booking))
        throw new BadRequestException(
          'Cannot configure a deposit for a cancelled booking/admission',
        );
      if (existing) {
        const locked = await this.lockDeposit(tx, ctx, existing.id);
        const history = await this.reconcile(tx, locked);
        if (history.length) {
          // After the first entry the requirement is fixed, unless every entry has been reversed (owner only).
          if (!hasNoEffectiveMoney(locked))
            throw new ConflictException(
              'Deposit requirement is fixed while any financial transaction is in effect',
            );
          await this.authority(tx, ctx, true);
        }
      }
      const saved = existing
        ? await tx.residentDeposit.update({
            where: { id: existing.id },
            data: { requiredAmount: amount },
          })
        : await tx.residentDeposit.create({
            data: { organizationId: ctx.organizationId, bookingId, requiredAmount: amount },
          });
      await this.audit(
        tx,
        ctx,
        saved.id,
        existing ? 'finance.deposit.requirement.updated' : 'finance.deposit.created',
        {
          bookingId,
          requiredAmount: amount.toFixed(2),
          previousRequiredAmount: existing?.requiredAmount.toFixed(2) ?? null,
        },
      );
      return this.summary(saved);
    }, ORDINARY_TX_OPTIONS);
  }

  private async reconcile(tx: Tx, deposit: ResidentDeposit) {
    const entries = await tx.depositTransaction.findMany({
      where: { depositId: deposit.id, organizationId: deposit.organizationId },
    });
    if (!totalsMatch(deposit, ledgerTotals(entries)))
      throw new ConflictException('Deposit totals differ from history; contact the owner');
    return entries;
  }

  /**
   * The one path for money entries: serialise on the Idempotency-Key, check authority, replay an identical request,
   * otherwise lock gate → booking → deposit, check authority again and reconcile before writing.
   */
  private async once(
    ctx: Context,
    depositId: string,
    key: string,
    requestHash: string,
    ownerOnly: boolean,
    write: (
      tx: Tx,
      locked: {
        booking: Awaited<ReturnType<DepositService['booking']>>;
        deposit: ResidentDeposit;
        entries: DepositTransaction[];
      },
    ) => Promise<DepositTransaction>,
  ) {
    return this.prisma.db.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`deposit-idempotency:${ctx.organizationId}:${key}`}, 0))`;
      await this.authority(tx, ctx, ownerOnly);
      const prior = await tx.depositTransaction.findUnique({
        where: {
          organizationId_idempotencyKey: {
            organizationId: ctx.organizationId,
            idempotencyKey: key,
          },
        },
      });
      if (prior) {
        if (prior.requestHash !== requestHash)
          throw new ConflictException('Idempotency-Key was used for a different deposit request');
        return { transaction: this.event(prior), idempotentReplay: true };
      }
      const probe = await tx.residentDeposit.findFirst({
        where: { id: depositId, organizationId: ctx.organizationId },
      });
      if (!probe) throw new NotFoundException('Deposit not found');
      await acquireOrgGate(tx, ctx.organizationId);
      const booking = await this.lockBooking(tx, ctx, probe.bookingId);
      const deposit = await this.lockDeposit(tx, ctx, depositId);
      await this.authority(tx, ctx, ownerOnly);
      const entries = await this.reconcile(tx, deposit);
      const event = await write(tx, { booking, deposit, entries });
      return { transaction: this.event(event), idempotentReplay: false };
    }, ORDINARY_TX_OPTIONS);
  }

  async record(
    ctx: Context,
    depositId: string,
    type: DepositKind,
    value: unknown,
    rawKey: unknown,
  ) {
    const key = depositKey(rawKey);
    const paid = type !== 'DEDUCTION';
    const body = depositBody(value, [
      'amount',
      'reason',
      'reference',
      'transactionDate',
      'notes',
      ...(paid ? ['method'] : []),
    ]);
    const amount = depositMoney(body.amount);
    const reason = depositText(body.reason, type !== 'COLLECTION', 500);
    const reference = depositText(body.reference, false, 200);
    const method = paid ? depositMethod(body.method) : null;
    const givenDate = depositDate(body.transactionDate, 'transactionDate');
    const notes = depositNotes(body.notes);
    const requestHash = sha256([
      'deposit-v2',
      ctx.organizationId,
      depositId.toLowerCase(),
      type,
      amount.toFixed(2),
      reason,
      reference,
      method,
      dateOnly(givenDate),
      notes,
      ctx.userId,
    ]);
    const transactionDate = givenDate ?? istDateOf(new Date());
    return this.once(
      ctx,
      depositId,
      key,
      requestHash,
      type === 'REFUND',
      async (tx, { booking, deposit }) => {
        if (type === 'COLLECTION' && !this.collectingAllowed(booking))
          throw new BadRequestException('Cannot collect against a cancelled booking/admission');
        assertDepositAmount(type, amount, deposit);
        const event = await tx.depositTransaction.create({
          data: {
            organizationId: ctx.organizationId,
            depositId,
            type,
            amount,
            reason,
            reference,
            method,
            transactionDate,
            notes,
            performedBy: ctx.userId,
            idempotencyKey: key,
            requestHash,
          },
        });
        await tx.residentDeposit.update({
          where: { id: depositId },
          data:
            type === 'COLLECTION'
              ? { collectedAmount: deposit.collectedAmount.plus(amount) }
              : type === 'DEDUCTION'
                ? { deductedAmount: deposit.deductedAmount.plus(amount) }
                : { refundedAmount: deposit.refundedAmount.plus(amount) },
        });
        await this.audit(tx, ctx, depositId, `finance.deposit.${type.toLowerCase()}.recorded`, {
          transactionId: event.id,
          bookingId: deposit.bookingId,
          amount: amount.toFixed(2),
          reason,
          reference,
          method,
          transactionDate: dateOnly(transactionDate),
        });
        return event;
      },
    );
  }

  /**
   * Corrects a wrong entry without touching it. It says the entry never happened; it records no money moving, so the
   * owner must say so explicitly. Money that really left or arrived is never undone this way.
   */
  async reverse(ctx: Context, depositId: string, value: unknown, rawKey: unknown) {
    const key = depositKey(rawKey);
    const body = depositBody(value, ['transactionId', 'reason', 'confirmNoMoneyMoved']);
    const transactionId = typeof body.transactionId === 'string' ? body.transactionId : '';
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(transactionId))
      throw new BadRequestException('transactionId must be the id of the entry to reverse');
    const reason = depositText(body.reason, true, 500)!;
    if (body.confirmNoMoneyMoved !== true)
      throw new BadRequestException(
        'Confirm that this entry was recorded by mistake and no money moved (confirmNoMoneyMoved)',
      );
    const requestHash = sha256([
      'deposit-reversal-v1',
      ctx.organizationId,
      depositId.toLowerCase(),
      transactionId.toLowerCase(),
      reason,
      ctx.userId,
    ]);
    return this.once(ctx, depositId, key, requestHash, true, async (tx, { deposit, entries }) => {
      const original = entries.find((entry) => entry.id === transactionId.toLowerCase());
      if (!original) throw new NotFoundException('Deposit transaction not found');
      if (original.reversesTransactionId)
        throw new BadRequestException('A reversal cannot be reversed; record the entry again');
      if (entries.some((entry) => entry.reversesTransactionId === original.id))
        throw new ConflictException('This transaction has already been reversed');
      const totals = totalsAfterReversal(deposit, original);
      const event = await tx.depositTransaction.create({
        data: {
          organizationId: ctx.organizationId,
          depositId,
          type: original.type,
          amount: original.amount,
          reason,
          reversesTransactionId: original.id,
          performedBy: ctx.userId,
          idempotencyKey: key,
          requestHash,
        },
      });
      await tx.residentDeposit.update({
        where: { id: depositId },
        data: {
          collectedAmount: totals.collectedAmount,
          deductedAmount: totals.deductedAmount,
          refundedAmount: totals.refundedAmount,
        },
      });
      await this.audit(tx, ctx, depositId, 'finance.deposit.reversal.recorded', {
        transactionId: event.id,
        reversedTransactionId: original.id,
        reversedType: original.type,
        bookingId: deposit.bookingId,
        amount: original.amount.toFixed(2),
        reason,
      });
      return event;
    });
  }

  /**
   * Money held from before Nook. Entries carry openingEffectiveDate, which keeps them out of cash received or paid in
   * any period. Allowed only while no entry is in effect.
   */
  async openingBalance(ctx: Context, depositId: string, value: unknown, rawKey: unknown) {
    const key = depositKey(rawKey);
    // Deduction and refund rows derive their keys from this one.
    if (key.length > 120) throw new BadRequestException('Idempotency-Key is too long');
    const body = depositBody(value, [
      'collectedAmount',
      'deductedAmount',
      'refundedAmount',
      'heldBalance',
      'effectiveDate',
      'collectionDate',
      'reference',
      'reason',
      'notes',
    ]);
    const collected = depositMoney(body.collectedAmount);
    const deducted = depositMoney(body.deductedAmount ?? '0', true);
    const refunded = depositMoney(body.refundedAmount ?? '0', true);
    const held = depositMoney(body.heldBalance, true);
    const effectiveDate = depositDate(body.effectiveDate, 'effectiveDate');
    if (!effectiveDate) throw new BadRequestException('effectiveDate is required');
    const collectionDate = depositDate(body.collectionDate, 'collectionDate');
    if (collectionDate && collectionDate > effectiveDate)
      throw new BadRequestException('collectionDate cannot be after effectiveDate');
    const reference = depositText(body.reference, false, 200);
    const reason = depositText(body.reason, deducted.gt(0) || refunded.gt(0), 500);
    const notes = depositNotes(body.notes);
    if (!collected.minus(deducted).minus(refunded).equals(held))
      throw new BadRequestException('heldBalance must equal collected minus deducted and refunded');
    const requestHash = sha256([
      'deposit-opening-v1',
      ctx.organizationId,
      depositId.toLowerCase(),
      collected.toFixed(2),
      deducted.toFixed(2),
      refunded.toFixed(2),
      dateOnly(effectiveDate),
      dateOnly(collectionDate),
      reference,
      reason,
      notes,
      ctx.userId,
    ]);
    return this.once(ctx, depositId, key, requestHash, true, async (tx, { booking, deposit }) => {
      if (!this.collectingAllowed(booking))
        throw new BadRequestException(
          'Cannot record an opening balance for a cancelled booking/admission',
        );
      if (!hasNoEffectiveMoney(deposit))
        throw new ConflictException('An opening balance needs a deposit with nothing in effect');
      if (collected.gt(deposit.requiredAmount))
        throw new BadRequestException('Collected amount exceeds the required deposit');
      const entry = (type: DepositKind, amount: Prisma.Decimal, entryKey: string) =>
        tx.depositTransaction.create({
          data: {
            organizationId: ctx.organizationId,
            depositId,
            type,
            amount,
            reason,
            reference,
            notes,
            transactionDate: type === 'COLLECTION' ? collectionDate : null,
            openingEffectiveDate: effectiveDate,
            performedBy: ctx.userId,
            idempotencyKey: entryKey,
            requestHash,
          },
        });
      const first = await entry('COLLECTION', collected, key);
      if (deducted.gt(0)) await entry('DEDUCTION', deducted, `${key}:od`);
      if (refunded.gt(0)) await entry('REFUND', refunded, `${key}:or`);
      await tx.residentDeposit.update({
        where: { id: depositId },
        data: { collectedAmount: collected, deductedAmount: deducted, refundedAmount: refunded },
      });
      await this.audit(tx, ctx, depositId, 'finance.deposit.opening.recorded', {
        transactionId: first.id,
        bookingId: deposit.bookingId,
        collectedAmount: collected.toFixed(2),
        deductedAmount: deducted.toFixed(2),
        refundedAmount: refunded.toFixed(2),
        effectiveDate: dateOnly(effectiveDate),
        collectionDate: dateOnly(collectionDate),
        reference,
        reason,
      });
      return first;
    });
  }

  async residentRead(ctx: ResidentAuthContext) {
    return this.prisma.db.$transaction(
      async (tx) => {
        const rows = await tx.residentDeposit.findMany({
          where: {
            organizationId: ctx.organizationId,
            booking: { residentId: ctx.residentId, organizationId: ctx.organizationId },
          },
          include: {
            booking: {
              include: {
                admission: true,
                checkIns: true,
                bed: { include: { room: { include: { floor: { include: { property: true } } } } } },
              },
            },
            transactions: { orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] },
          },
          orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        });
        const financialSetupPending =
          (await tx.booking.count({
            where: {
              organizationId: ctx.organizationId,
              residentId: ctx.residentId,
              financialSetupPending: true,
              status: { not: 'CANCELLED' },
            },
          })) > 0;
        return {
          financialSetupPending,
          items: rows.map((d) => {
            const ended = stayIsOver(d.booking, d.booking.checkIns);
            return {
              ...this.summary(d),
              ledgerConsistent: totalsMatch(d, ledgerTotals(d.transactions)),
              bookingId: d.bookingId,
              hostelName: d.booking.bed.room.floor.property.name,
              startDate: dateOnly(d.booking.startDate),
              endDate: dateOnly(d.booking.endDate),
              settlementStatus: depositStatus(d, ended),
              refundPayable: ended ? this.summary(d).heldBalance : null,
              transactions: d.transactions.map((t) => ({
                id: t.id,
                type: t.type,
                amount: t.amount.toFixed(2),
                recordedAt: t.createdAt.toISOString(),
                transactionDate: dateOnly(t.transactionDate),
                opening: t.openingEffectiveDate !== null,
                reversal: t.reversesTransactionId !== null,
                reversed: d.transactions.some((r) => r.reversesTransactionId === t.id),
                residentReason:
                  t.type === 'DEDUCTION' ? 'Contact management for deduction details.' : null,
              })),
            };
          }),
        };
      },
      { ...ORDINARY_TX_OPTIONS, isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead },
    );
  }
}
