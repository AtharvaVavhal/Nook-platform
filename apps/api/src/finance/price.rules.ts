/**
 * Which rent applies in a month. Pure; the same rule as the database invoice guard. `base` is the rent agreed at setup
 * (bookings.monthly_price). The newest revision (highest number) that starts on or before the month wins.
 */
import { Prisma } from '../generated/client.js';
import { todayIst } from '../common/time.js';

export interface RentChange {
  revisionNo: number;
  effectiveMonth: Date;
  monthlyPrice: Prisma.Decimal;
}

/** The columns every caller needs to work out rent. Reasons are deliberately not among them. */
export const RENT_CHANGE_SELECT = {
  revisionNo: true,
  effectiveMonth: true,
  monthlyPrice: true,
} as const;

/** First day of a date's month, as a date-only value. */
export function monthOf(date: Date): Date {
  return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), 1));
}

export function currentMonth(): Date {
  return monthOf(todayIst());
}

export function monthText(date: Date): string {
  return date.toISOString().slice(0, 7);
}

export function rentForMonth<T extends Prisma.Decimal | null>(
  base: T,
  changes: readonly RentChange[],
  month: Date,
): Prisma.Decimal | T {
  let found: RentChange | null = null;
  for (const change of changes)
    if (change.effectiveMonth <= month && (found === null || change.revisionNo > found.revisionNo))
      found = change;
  return found ? found.monthlyPrice : base;
}

/** Months in which the rent actually differs from the month before. A cancelled change is not one. */
export function rentSteps(
  base: Prisma.Decimal | null,
  changes: readonly RentChange[],
): Array<{ month: Date; amount: Prisma.Decimal }> {
  const months = [...new Set(changes.map((change) => change.effectiveMonth.getTime()))].sort(
    (a, b) => a - b,
  );
  const steps: Array<{ month: Date; amount: Prisma.Decimal }> = [];
  let previous: Prisma.Decimal | null = base;
  for (const time of months) {
    const month = new Date(time);
    const amount = rentForMonth(base, changes, month)!;
    if (previous === null || !amount.equals(previous)) steps.push({ month, amount });
    previous = amount;
  }
  return steps;
}

/** Scheduled changes after the given month, as the screens show them. */
export function upcomingRent(
  base: Prisma.Decimal | null,
  changes: readonly RentChange[],
  after: Date = currentMonth(),
): Array<{ effectiveMonth: string; amount: string }> {
  return rentSteps(base, changes)
    .filter((step) => step.month > after)
    .map((step) => ({ effectiveMonth: monthText(step.month), amount: step.amount.toFixed(2) }));
}
