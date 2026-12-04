import { BadRequestException, ConflictException } from '@nestjs/common';
import type { Prisma } from '../generated/client.js';
import { auditRequestId } from '../observability/request-context.js';

export const DEPOSIT_PENDING_CODE = 'DEPOSIT_REFUND_PENDING';

/**
 * Guard for check-out and cancellation. While a booking's security deposit still holds money, the caller must give a
 * reason; it is audited. Nothing is refunded or changed. Must run after the organization gate, which every deposit
 * write also takes, so the held amount cannot change underneath.
 */
export async function acknowledgeHeldDeposit(
  tx: Prisma.TransactionClient,
  context: {
    organizationId: string;
    bookingId: string;
    actorUserId: string | null;
    event: 'checkout' | 'booking_cancellation';
  },
  rawReason: unknown,
): Promise<{ depositHeld: string; depositPendingReason: string } | null> {
  const { organizationId, bookingId } = context;
  const deposit = await tx.residentDeposit.findUnique({
    where: { bookingId_organizationId: { bookingId, organizationId } },
  });
  if (!deposit) return null;
  const held = deposit.collectedAmount.minus(deposit.deductedAmount).minus(deposit.refundedAmount);
  if (!held.gt(0)) return null;
  const reason = typeof rawReason === 'string' ? rawReason.trim() : '';
  if (!reason)
    throw new ConflictException({
      statusCode: 409,
      code: DEPOSIT_PENDING_CODE,
      message: `₹${held.toFixed(2)} of security deposit is still held. Settle it, or give a reason for leaving the refund pending.`,
    });
  if (reason.length < 3 || reason.length > 500)
    throw new BadRequestException('depositPendingReason must contain 3–500 characters');
  const metadata = {
    bookingId,
    depositHeld: held.toFixed(2),
    depositPendingReason: reason,
    event: context.event,
  };
  await tx.auditEvent.create({
    data: {
      organizationId,
      actorUserId: context.actorUserId,
      action: 'finance.deposit.settlement.pending',
      targetType: 'resident_deposit',
      targetId: deposit.id,
      requestId: auditRequestId(),
      metadata,
    },
  });
  return { depositHeld: metadata.depositHeld, depositPendingReason: reason };
}
