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
import { auditRequestId } from '../observability/request-context.js';
import {
  assertDepositAmount,
  depositBody,
  depositKey,
  depositMoney,
  depositText,
  type DepositKind,
} from './deposit.rules.js';

type Context = { organizationId: string; userId: string };
type Tx = Prisma.TransactionClient;

@Injectable()
export class DepositService {
  constructor(@Inject(PrismaService) private readonly prisma: PrismaService) {}

  private async authority(tx: Tx, ctx: Context, refund = false) {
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
      (refund && member.role !== 'OWNER')
    )
      throw new ForbiddenException('You are not permitted to perform this deposit operation');
  }

  private async booking(tx: Tx, ctx: Context, bookingId: string) {
    const booking = await tx.booking.findFirst({
      where: { id: bookingId, organizationId: ctx.organizationId },
      include: { resident: true, admission: true },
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
          admissionId: booking.admission?.id ?? null,
          collectionAllowed: this.collectingAllowed(booking),
          deposit: deposit
            ? {
                ...this.summary(deposit),
                transactions: deposit.transactions.map((event) => ({
                  ...this.event(event),
                  performerName: event.performer.displayName,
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
        await this.lockDeposit(tx, ctx, existing.id);
        if (
          await tx.depositTransaction.count({
            where: { depositId: existing.id, organizationId: ctx.organizationId },
          })
        )
          throw new ConflictException(
            'Deposit requirement is fixed after the first financial transaction',
          );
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
    const groups = await tx.depositTransaction.groupBy({
      by: ['type'],
      where: { depositId: deposit.id, organizationId: deposit.organizationId },
      _sum: { amount: true },
    });
    for (const [type, amount] of [
      ['COLLECTION', deposit.collectedAmount],
      ['DEDUCTION', deposit.deductedAmount],
      ['REFUND', deposit.refundedAmount],
    ] as const) {
      const sum = groups.find((group) => group.type === type)?._sum.amount ?? new Prisma.Decimal(0);
      if (!amount.equals(sum))
        throw new ConflictException('Deposit totals differ from history; contact the owner');
    }
  }

  async record(
    ctx: Context,
    depositId: string,
    type: DepositKind,
    value: unknown,
    rawKey: unknown,
  ) {
    const key = depositKey(rawKey);
    const body = depositBody(value, ['amount', 'reason', 'reference']);
    const amount = depositMoney(body.amount);
    const reason = depositText(body.reason, type !== 'COLLECTION', 500);
    const reference = depositText(body.reference, false, 200);
    const requestHash = createHash('sha256')
      .update(
        JSON.stringify([
          'deposit-v1',
          ctx.organizationId,
          depositId.toLowerCase(),
          type,
          amount.toFixed(2),
          reason,
          reference,
          ctx.userId,
        ]),
      )
      .digest('hex');
    return this.prisma.db.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`deposit-idempotency:${ctx.organizationId}:${key}`}, 0))`;
      await this.authority(tx, ctx, type === 'REFUND');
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
      await this.authority(tx, ctx, type === 'REFUND');
      await this.reconcile(tx, deposit);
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
      });
      return { transaction: this.event(event), idempotentReplay: false };
    }, ORDINARY_TX_OPTIONS);
  }
}
