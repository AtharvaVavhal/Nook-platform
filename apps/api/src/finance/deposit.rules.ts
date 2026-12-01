import { BadRequestException } from '@nestjs/common';
import { Prisma } from '../generated/client.js';

export type DepositKind = 'COLLECTION' | 'DEDUCTION' | 'REFUND';

export function depositBody(value: unknown, allowed: readonly string[]): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new BadRequestException('Request body must be an object');
  const body = value as Record<string, unknown>;
  if (Object.keys(body).some((key) => !allowed.includes(key)))
    throw new BadRequestException('Request contains unsupported fields');
  return body;
}

export function depositMoney(value: unknown, allowZero = false): Prisma.Decimal {
  if (typeof value !== 'string' || !/^\d{1,10}(\.\d{1,2})?$/.test(value.trim()))
    throw new BadRequestException('Amount must be a decimal string with at most 2 decimal places');
  const amount = new Prisma.Decimal(value.trim());
  if (allowZero ? amount.lt(0) : !amount.gt(0))
    throw new BadRequestException(
      allowZero ? 'Amount cannot be negative' : 'Amount must be positive',
    );
  return amount;
}

export function depositText(value: unknown, required: boolean, max: number): string | null {
  if (value === undefined || value === null || value === '') {
    if (required) throw new BadRequestException('A reason is required (3–500 characters)');
    return null;
  }
  if (typeof value !== 'string') throw new BadRequestException('Reason/reference must be text');
  const text = value.trim();
  if (!text && !required) return null;
  if (text.length < (max === 500 ? 3 : 1) || text.length > max)
    throw new BadRequestException(`Text must contain ${max === 500 ? 3 : 1}–${max} characters`);
  return text;
}

export function depositKey(value: unknown): string {
  if (typeof value !== 'string' || !/^[A-Za-z0-9_.:-]{8,128}$/.test(value))
    throw new BadRequestException('Idempotency-Key is required (8–128 supported characters)');
  return value;
}

export function assertDepositAmount(
  type: DepositKind,
  amount: Prisma.Decimal,
  deposit: {
    requiredAmount: Prisma.Decimal;
    collectedAmount: Prisma.Decimal;
    deductedAmount: Prisma.Decimal;
    refundedAmount: Prisma.Decimal;
  },
): void {
  if (type === 'COLLECTION') {
    if (deposit.deductedAmount.gt(0) || deposit.refundedAmount.gt(0))
      throw new BadRequestException('Recollection after a deduction or refund is prohibited');
    if (amount.gt(deposit.requiredAmount.minus(deposit.collectedAmount)))
      throw new BadRequestException('Collection exceeds the outstanding deposit requirement');
  } else if (
    amount.gt(deposit.collectedAmount.minus(deposit.deductedAmount).minus(deposit.refundedAmount))
  ) {
    throw new BadRequestException('Amount exceeds the remaining held deposit');
  }
}
