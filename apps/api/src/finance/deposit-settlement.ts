import { BadRequestException, ForbiddenException } from '@nestjs/common';
import type { Prisma } from '../generated/client.js';
import { auditRequestId } from '../observability/request-context.js';
import { depositText } from './deposit.rules.js';

/** Called inside the lifecycle transaction, after the organization gate and booking lock. */
export async function acknowledgeDepositSettlement(
  tx: Prisma.TransactionClient,
  organizationId: string,
  bookingId: string,
  actorUserId: string | undefined,
  reason: unknown,
  workflow: 'CHECKOUT' | 'CANCELLATION',
) {
  const deposit = await tx.residentDeposit.findUnique({
    where: { bookingId_organizationId: { bookingId, organizationId } },
  });
  if (!deposit) return;
  const held = deposit.collectedAmount.minus(deposit.deductedAmount).minus(deposit.refundedAmount);
  if (!held.gt(0)) return;
  const pendingReason = depositText(reason, true, 500);
  if (!actorUserId)
    throw new ForbiddenException('An authorized staff member must acknowledge the pending refund');
  const member = await tx.membership.findUnique({
    where: { organizationId_userId: { organizationId, userId: actorUserId } },
    include: { user: true, organization: true },
  });
  if (
    !member ||
    member.status !== 'ACTIVE' ||
    member.user.status !== 'ACTIVE' ||
    member.organization.status !== 'ACTIVE' ||
    !['OWNER', 'PROPERTY_MANAGER'].includes(member.role)
  )
    throw new ForbiddenException('Not permitted to acknowledge settlement');
  if (!pendingReason) throw new BadRequestException('Explain why the refund is pending');
  await tx.auditEvent.create({
    data: {
      organizationId,
      actorUserId,
      action: 'finance.deposit.settlement.pending',
      targetType: 'resident_deposit',
      targetId: deposit.id,
      requestId: auditRequestId(),
      metadata: {
        bookingId,
        workflow,
        reason: pendingReason,
        heldAmount: held.toFixed(2),
        refundPayable: held.toFixed(2),
        noMoneyMoved: true,
      },
    },
  });
}
