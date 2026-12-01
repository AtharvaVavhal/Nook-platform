/**
 * Pure, database-free date helpers for integration fixtures. Nothing here touches a database, a clock other than the
 * one passed in, or the network, so the same code is exercised by the DB-free regression test
 * (`test/fixture-dates.test.ts`) over every simulated calendar day, and by the integration fixtures at run time.
 *
 * Why this exists. Two families of fixtures expired as the calendar moved:
 *
 * 1. Correction fixtures hard-coded a stay starting on 2026-09-01. The correction rules treat a correction whose
 *    oldest relevant day is more than NORMAL_WINDOW_DAYS (90) IST calendar days old as "exceptional": it needs an owner
 *    `exceptionRationale`. The fixture silently crossed that line on 2026-12-01 and every plain approval then failed.
 * 2. Invoice fixtures combined `period_start = first of this month` with `due_date = today - N`. The database
 *    (rightly) requires `due_date >= period_start`, so the fixture failed on days 1..N of every month.
 *
 * The fixtures are therefore derived from the current Asia/Kolkata calendar day, never from a literal date.
 */
import {
  NORMAL_WINDOW_DAYS,
  ageDays,
  isExceptional,
  istDayKeyOf,
} from '../../../src/corrections/corrections.rules.js';

/** A fixture must stay at least this many days inside the normal correction window (documented safety margin). */
export const FIXTURE_AGE_SAFETY_MARGIN_DAYS = 21;
/** The oldest a fixture's oldest relevant day may be, in IST calendar days, on the day the tests run. */
export const MAX_FIXTURE_AGE_DAYS = NORMAL_WINDOW_DAYS - FIXTURE_AGE_SAFETY_MARGIN_DAYS;

/**
 * The legacy stay timeline began on this month (booking start 1 Sep 2026, check-in 1 Oct, invoices for Oct and Nov).
 * `fixtureClock` maps legacy literals by whole months so every day-of-month, time of day, ordering and month-end
 * relationship the tests depend on is preserved, while the whole timeline slides forward with the calendar.
 */
export const LEGACY_ANCHOR_MONTH = '2026-09';

/** The three invoice periods the correction tests insert, as legacy (period start, period end, due date). */
export const LEGACY_INVOICE_PERIODS = {
  first: ['2026-09-01', '2026-09-30', '2026-09-05'],
  issued: ['2026-10-01', '2026-10-31', '2026-10-05'],
  draft: ['2026-11-01', '2026-11-30', '2026-11-05'],
} as const;
export type InvoiceKind = keyof typeof LEGACY_INVOICE_PERIODS;

export interface InvoicePeriod {
  periodStart: string;
  periodEnd: string;
  dueDate: string;
}

export interface FixtureClock {
  /** The IST calendar day (`YYYY-MM-DD`) the clock was built for. */
  readonly today: string;
  /** Whole months between the legacy anchor and the month the timeline starts in (the IST month before `today`). */
  readonly deltaMonths: number;
  /**
   * Maps a legacy literal (`YYYY-MM`, `YYYY-MM-DD`, or either followed by a time part) onto the relative timeline.
   * The last day of a legacy month maps to the last day of the target month.
   */
  shift(literal: string): string;
  /** An invoice period whose `dueDate >= periodStart` holds on every day of the year. */
  invoice(kind: InvoiceKind): InvoicePeriod;
  /** The booking start and admission day of the shared correction stay (a day, IST). */
  readonly stayStart: string;
}

const pad = (n: number, width = 2) => String(n).padStart(width, '0');
const DAY_MS = 86_400_000;
const DAY_KEY = /^(\d{4})-(\d{2})-(\d{2})$/;

export const daysInMonth = (year: number, month1to12: number): number =>
  new Date(Date.UTC(year, month1to12, 0)).getUTCDate();
const monthIndex = (year: number, month1to12: number) => year * 12 + (month1to12 - 1);
const monthKeyOf = (index: number) => `${Math.floor(index / 12)}-${pad((index % 12) + 1)}`;

/** The IST calendar day of an instant, with no dependence on the host time zone. */
export const todayIstKey = (now: Date = new Date()): string => istDayKeyOf(now);

export function addDays(day: string, days: number): string {
  const m = DAY_KEY.exec(day);
  if (!m) throw new Error(`not a day key: ${day}`);
  const t = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])) + days * DAY_MS;
  return new Date(t).toISOString().slice(0, 10);
}

/** The first day of the month containing `day`. */
export const monthStartOf = (day: string): string => `${day.slice(0, 7)}-01`;

/**
 * A due date `days` from `today` (negative: in the past) that is never earlier than the first day of today's month.
 * Use it for invoices whose period starts on `monthStartOf(today)`: the database requires `due_date >= period_start`,
 * so on the first |days| days of a month a past due date has to be the period start itself.
 */
export function clampDueDay(today: string, days: number): string {
  const due = addDays(today, days);
  const periodStart = monthStartOf(today);
  return due < periodStart ? periodStart : due;
}

/** Whether an invoice due on `due` is past due on `today` (a due date is overdue only after it has passed). */
export const isOverdueDay = (due: string, today: string): boolean => due < today;

export function fixtureClock(today: string): FixtureClock {
  const t = DAY_KEY.exec(today);
  if (!t) throw new Error(`not a day key: ${today}`);
  const anchor = /^(\d{4})-(\d{2})$/.exec(LEGACY_ANCHOR_MONTH)!;
  const deltaMonths =
    monthIndex(Number(t[1]), Number(t[2])) - 1 - monthIndex(Number(anchor[1]), Number(anchor[2]));

  const shift = (literal: string): string => {
    const m = /^(\d{4})-(\d{2})(?:-(\d{2}))?([\s\S]*)$/.exec(literal);
    if (!m) throw new Error(`not a date literal: ${literal}`);
    const sourceYear = Number(m[1]);
    const sourceMonth = Number(m[2]);
    const targetIndex = monthIndex(sourceYear, sourceMonth) + deltaMonths;
    const target = monthKeyOf(targetIndex);
    if (m[3] === undefined) return `${target}${m[4]}`;
    const day = Number(m[3]);
    const sourceLast = daysInMonth(sourceYear, sourceMonth);
    let outDay: number;
    if (day === sourceLast) {
      outDay = daysInMonth(Math.floor(targetIndex / 12), (targetIndex % 12) + 1);
    } else if (day <= 28) {
      outDay = day;
    } else {
      throw new Error(`day ${day} of ${literal} is neither a month end nor safe in every month`);
    }
    return `${target}-${pad(outDay)}${m[4]}`;
  };

  return {
    today,
    deltaMonths,
    shift,
    invoice(kind: InvoiceKind): InvoicePeriod {
      const [start, end, due] = LEGACY_INVOICE_PERIODS[kind];
      return { periodStart: shift(start), periodEnd: shift(end), dueDate: shift(due) };
    },
    stayStart: shift('2026-09-01'),
  };
}

const monthKeyOfParts = (year: number, month1to12: number) =>
  monthKeyOf(monthIndex(year, month1to12));

/**
 * The reporting month of the finance tests. The API buckets billing months by Asia/Kolkata calendar days
 * (`monthRangeIst`), so the month a test records payments and invoices in must be the IST month of `now` -- never the
 * UTC month. They differ for the last 5.5 UTC hours of every month (18:30 UTC to 24:00 UTC is already the 1st in IST),
 * which is exactly when the finance tests failed on 2026-11-30 21:28 UTC (= 2026-12-01 02:58 IST).
 */
export interface FinanceMonthClock {
  /** The IST calendar day of `now` (`YYYY-MM-DD`). */
  readonly istDay: string;
  /** The IST reporting month (`YYYY-MM`). */
  readonly monthStr: string;
  readonly year: number;
  readonly month: number;
  /**
   * 00:00 UTC on the first day of the reporting month: the anchor the API itself uses (`BillingPeriod.periodStart`).
   * The finance tests place instants at fixed offsets from it to probe the Asia/Kolkata month boundary.
   */
  readonly monthStart: Date;
  /** The month before the reporting month (`YYYY-MM`). */
  readonly prevMonthStr: string;
  /** A due date 30 IST days ahead (`YYYY-MM-DD`). */
  readonly future: string;
}

export function financeMonthClock(now: Date): FinanceMonthClock {
  const istDay = todayIstKey(now);
  const year = Number(istDay.slice(0, 4));
  const month = Number(istDay.slice(5, 7));
  return {
    istDay,
    monthStr: istDay.slice(0, 7),
    year,
    month,
    monthStart: new Date(Date.UTC(year, month - 1, 1)),
    prevMonthStr: monthKeyOfParts(year, month - 1),
    future: addDays(istDay, 30),
  };
}

/** The instant (ms since epoch) the IST month containing `day` begins: 00:00 Asia/Kolkata on its first day. */
export const istMonthStartInstant = (day: string): number =>
  Date.parse(`${monthStartOf(day)}T00:00:00+05:30`);

/** Payments in a fixture are spaced by this much when the month start forces them to be clamped. */
export const PAYMENT_CLAMP_SPACING_MS = 1;

/**
 * When a payment "`minutes` ago" is meant to be in the current monthly report, it must not predate the current IST
 * month. Shortly after IST midnight on the 1st, `now - minutes` is still in the previous month, so the report (bucketed
 * by `receivedAt`) would drop it. The instant is therefore never earlier than the IST month start, and payments that
 * are clamped keep their order (older = earlier) by one millisecond per minute of difference. The result is at most
 * 59 ms after `now`, and only within the first 59 ms of an IST month. `minutes` must be in (0, 60].
 */
export function paymentInstantMinutesAgo(now: Date, minutes: number): Date {
  if (!(minutes > 0 && minutes <= 60)) throw new Error(`minutes must be in (0, 60]: ${minutes}`);
  const floor = istMonthStartInstant(todayIstKey(now)) + (60 - minutes) * PAYMENT_CLAMP_SPACING_MS;
  return new Date(Math.max(now.getTime() - minutes * 60_000, floor));
}

/**
 * The correction rule's own verdict on a fixture: the age of the oldest `candidateDays` entry on `today`, and whether the
 * real `isExceptional` classifies it as an older correction. Used by the DB-free regression test.
 */
export function correctionAgeOf(
  candidateDays: readonly string[],
  today: string,
): { age: number; exceptional: boolean } {
  const age = ageDays(candidateDays, today);
  return { age, exceptional: isExceptional(age) };
}
