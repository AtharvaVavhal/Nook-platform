import { BadRequestException } from '@nestjs/common';
import { DepositMethod, Prisma } from '../generated/client.js';
import { istDateOf } from '../common/time.js';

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

export function depositMethod(value: unknown): DepositMethod {
  const methods = Object.values(DepositMethod) as string[];
  if (typeof value !== 'string' || !methods.includes(value))
    throw new BadRequestException(`method is required: ${methods.join(', ')}`);
  return value as DepositMethod;
}

/** A calendar date (YYYY-MM-DD), never after today in India. Undefined/null/'' means not given. */
export function depositDate(value: unknown, field: string, now = new Date()): Date | null {
  if (value === undefined || value === null || value === '') return null;
  const date =
    typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)
      ? new Date(`${value}T00:00:00.000Z`)
      : null;
  if (!date || Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== value)
    throw new BadRequestException(`${field} must be a date in YYYY-MM-DD form`);
  if (date.getTime() > istDateOf(now).getTime())
    throw new BadRequestException(`${field} cannot be in the future`);
  return date;
}

export function depositNotes(value: unknown): string | null {
  if (value === undefined || value === null || value === '') return null;
  if (typeof value !== 'string') throw new BadRequestException('notes must be text');
  const text = value.trim();
  if (text.length > 500) throw new BadRequestException('notes must be at most 500 characters');
  return text || null;
}

type Totals = {
  collectedAmount: Prisma.Decimal;
  deductedAmount: Prisma.Decimal;
  refundedAmount: Prisma.Decimal;
};

const TOTAL_FIELD = {
  COLLECTION: 'collectedAmount',
  DEDUCTION: 'deductedAmount',
  REFUND: 'refundedAmount',
} as const;

/** Effective totals: every entry, minus the entries that reverse one. */
export function ledgerTotals(
  entries: { type: DepositKind; amount: Prisma.Decimal; reversesTransactionId?: string | null }[],
): Totals {
  const totals: Totals = {
    collectedAmount: new Prisma.Decimal(0),
    deductedAmount: new Prisma.Decimal(0),
    refundedAmount: new Prisma.Decimal(0),
  };
  for (const entry of entries) {
    const field = TOTAL_FIELD[entry.type];
    totals[field] = entry.reversesTransactionId
      ? totals[field].minus(entry.amount)
      : totals[field].plus(entry.amount);
  }
  return totals;
}

export function totalsMatch(a: Totals, b: Totals): boolean {
  return Object.values(TOTAL_FIELD).every((field) => a[field].equals(b[field]));
}

export function hasNoEffectiveMoney(totals: Totals): boolean {
  return Object.values(TOTAL_FIELD).every((field) => totals[field].isZero());
}

/** The totals after reversing one entry; refused if the remaining history would be impossible. */
export function totalsAfterReversal(
  totals: Totals,
  entry: { type: DepositKind; amount: Prisma.Decimal },
): Totals {
  const next = { ...totals };
  const field = TOTAL_FIELD[entry.type];
  next[field] = next[field].minus(entry.amount);
  if (next[field].lt(0) || next.deductedAmount.plus(next.refundedAmount).gt(next.collectedAmount))
    throw new BadRequestException(
      'This reversal would leave deductions and refunds larger than the amount collected. Reverse those first.',
    );
  return next;
}

export type SettlementStatus =
  | 'NOT_COLLECTED'
  | 'PARTLY_COLLECTED'
  | 'HELD'
  | 'REFUND_PENDING'
  | 'SETTLED';

/** The stay will not continue: cancelled, or every recorded check-in has been checked out. */
export function stayIsOver(
  booking: { status: string; admission: { status: string } | null },
  stays: { status: string }[],
): boolean {
  return (
    booking.status === 'CANCELLED' ||
    booking.admission?.status === 'CANCELLED' ||
    (stays.length > 0 && stays.every((stay) => stay.status === 'CHECKED_OUT'))
  );
}

export function settlementStatus(
  deposit: Totals & { requiredAmount: Prisma.Decimal },
  over: boolean,
): SettlementStatus {
  const held = deposit.collectedAmount.minus(deposit.deductedAmount).minus(deposit.refundedAmount);
  if (held.gt(0)) {
    if (over) return 'REFUND_PENDING';
    return deposit.collectedAmount.lt(deposit.requiredAmount) ? 'PARTLY_COLLECTED' : 'HELD';
  }
  return deposit.collectedAmount.gt(0) ? 'SETTLED' : 'NOT_COLLECTED';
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
