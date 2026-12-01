import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import {
  FIXTURE_AGE_SAFETY_MARGIN_DAYS,
  LEGACY_INVOICE_PERIODS,
  MAX_FIXTURE_AGE_DAYS,
  addDays,
  clampDueDay,
  correctionAgeOf,
  daysInMonth,
  financeMonthClock,
  fixtureClock,
  isOverdueDay,
  istMonthStartInstant,
  monthStartOf,
  paymentInstantMinutesAgo,
  todayIstKey,
  type InvoiceKind,
} from './integration/helpers/fixture-dates.js';
import {
  NORMAL_WINDOW_DAYS,
  ageDays,
  dayOrdinal,
  isExceptional,
} from '../src/corrections/corrections.rules.js';
import { monthRangeIst, parseBillingMonth, shiftMonth } from '../src/finance/finance.util.js';

/**
 * Regression for fixture dates that expired with the calendar (no database, no network, no clock).
 *
 * 1. The correction fixtures were hard-coded to a stay starting 2026-09-01. A correction whose oldest relevant day is
 *    more than NORMAL_WINDOW_DAYS (90) IST calendar days old needs an owner exceptionRationale; the fixture crossed that
 *    line on 2026-12-01 and every plain approval failed.
 * 2. The dashboard fixtures paired `period_start = first of this month` with `due_date = today - N`. The database
 *    requires due_date >= period_start, so they failed on the first N days of every month.
 *
 * Every simulated IST calendar day from 2026-01-01 to 2028-12-31 is exercised through the SAME helpers the integration
 * fixtures call (`fixtureClock`, `clampDueDay`) and the REAL `ageDays` / `isExceptional` rules.
 */

const FIRST_DAY = '2026-01-01';
const LAST_DAY = '2028-12-31';
const days: string[] = [];
for (let d = FIRST_DAY; d <= LAST_DAY; d = addDays(d, 1)) days.push(d);

const read = (relative: string) => readFileSync(new URL(relative, import.meta.url), 'utf8');
const correctionsSource = read('./integration/corrections.integration.test.ts');
const dashboardSource = read('./integration/dashboard.integration.test.ts');
const financeSource = read('./integration/finance.integration.test.ts');

/** Every legacy literal the corrections integration test maps through `T.shift(...)`. */
const shiftedLiterals = [
  ...new Set([...correctionsSource.matchAll(/T\.shift\(\s*'([^']+)'\s*\)/g)].map((m) => m[1]!)),
];
/** Every day count the dashboard integration test passes to `clampDue(...)`. */
const clampCounts = [
  ...new Set([...dashboardSource.matchAll(/clampDue\(\s*(-?\d+)\s*\)/g)].map((m) => Number(m[1]))),
];

test('the sweep covers the days that broke before: month starts, the first 10 days, the leap day and year ends', () => {
  assert.equal(days.length, 1096, '2026 + 2027 + leap-year 2028');
  assert.equal(days[0], FIRST_DAY);
  assert.equal(days.at(-1), LAST_DAY);
  assert.ok(days.includes('2028-02-29'), 'leap day');
  for (const boundary of [
    '2026-12-31',
    '2027-01-01',
    '2027-12-31',
    '2028-01-01',
    '2026-12-01',
    '2026-11-30',
  ])
    assert.ok(days.includes(boundary), boundary);
  for (let year = 2026; year <= 2028; year += 1)
    for (let month = 1; month <= 12; month += 1)
      for (let day = 1; day <= 10; day += 1)
        assert.ok(
          days.includes(
            `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`,
          ),
        );
  assert.ok(
    shiftedLiterals.length >= 10,
    `the scan found the shifted literals (${shiftedLiterals.length})`,
  );
  assert.ok(
    clampCounts.length >= 4,
    `the scan found the clampDue counts (${clampCounts.join(',')})`,
  );
});

test('the safety margin is documented and positive, and the rule it protects is the real 90-day window', () => {
  assert.equal(NORMAL_WINDOW_DAYS, 90);
  assert.ok(FIXTURE_AGE_SAFETY_MARGIN_DAYS >= 14, 'a margin of at least two weeks');
  assert.equal(MAX_FIXTURE_AGE_DAYS, NORMAL_WINDOW_DAYS - FIXTURE_AGE_SAFETY_MARGIN_DAYS);
});

test('on every simulated day the shared correction stay is a normal (not exceptional) correction with a safety margin', () => {
  let oldest = 0;
  for (const today of days) {
    const clock = fixtureClock(today);
    // monthlyPrice ages from the booking start; a name correction ages from the resident (created today).
    for (const candidate of [[today, clock.stayStart], [today]]) {
      const { age, exceptional } = correctionAgeOf(candidate, today);
      assert.equal(
        exceptional,
        false,
        `${today}: stay start ${clock.stayStart} must not be an older correction`,
      );
      assert.ok(
        age <= MAX_FIXTURE_AGE_DAYS,
        `${today}: age ${age} exceeds ${MAX_FIXTURE_AGE_DAYS}`,
      );
      assert.equal(
        isExceptional(age),
        age > NORMAL_WINDOW_DAYS,
        'the real rule is "strictly older than 90 days"',
      );
      oldest = Math.max(oldest, age);
    }
  }
  assert.ok(
    oldest > 28 && oldest < 70,
    `the oldest fixture age over three years is ${oldest} days`,
  );
});

test('every date literal the corrections test shifts stays inside the window on every simulated day', () => {
  for (const today of days) {
    const clock = fixtureClock(today);
    for (const literal of shiftedLiterals) {
      const shifted = clock.shift(literal);
      assert.match(shifted, /^\d{4}-\d{2}(-\d{2})?/, `${today}: ${literal} -> ${shifted}`);
      // a full date must be a real calendar date; a time part must survive unchanged
      const day = shifted.slice(0, 10);
      if (/^\d{4}-\d{2}-\d{2}$/.test(day)) {
        const [y, m, d] = day.split('-').map(Number) as [number, number, number];
        assert.ok(
          d >= 1 && d <= daysInMonth(y, m),
          `${today}: ${literal} -> ${shifted} is not a calendar day`,
        );
        assert.equal(shifted.slice(10), literal.slice(10), 'the time-of-day part is preserved');
        const { age, exceptional } = correctionAgeOf([today, day], today);
        assert.equal(exceptional, false, `${today}: ${literal} -> ${day} is older than the window`);
        assert.ok(age <= MAX_FIXTURE_AGE_DAYS, `${today}: ${literal} -> ${day} is ${age} days old`);
      }
    }
  }
});

test('shifting preserves the chronology the tests depend on, on every simulated day', () => {
  for (const today of days) {
    const c = fixtureClock(today);
    const order = [
      '2026-09-01', // booking start
      '2026-09-05T09:30:00+05:30', // early-arrival proposal
      '2026-09-20T10:00:00Z', // second proposal
      '2026-10-01 04:00:00+00', // actual check-in
      '2026-11-01', // draft period
      '2027-01-01', // booking end
    ].map((literal) => c.shift(literal));
    assert.deepEqual(
      [...order].sort(),
      order,
      `${today}: legacy order is kept (${order.join(' < ')})`,
    );
    assert.equal(c.shift('2026-09-01'), c.stayStart);
    // month ends map to month ends, including February and leap years
    const septemberEnd = c.shift('2026-09-30');
    const [y, m, d] = septemberEnd.split('-').map(Number) as [number, number, number];
    assert.equal(d, daysInMonth(y, m), `${today}: 30 Sep maps to the last day of its month`);
  }
  assert.throws(
    () => fixtureClock('2026-12-01').shift('2026-10-29'),
    /neither a month end nor safe/,
  );
});

test('every invoice period the fixtures insert satisfies due_date >= period_start on every simulated day', () => {
  for (const today of days) {
    const clock = fixtureClock(today);
    for (const kind of Object.keys(LEGACY_INVOICE_PERIODS) as InvoiceKind[]) {
      const { periodStart, periodEnd, dueDate } = clock.invoice(kind);
      assert.ok(
        dueDate >= periodStart,
        `${today} ${kind}: due ${dueDate} before period start ${periodStart}`,
      );
      assert.ok(periodEnd >= periodStart, `${today} ${kind}: period ${periodStart}..${periodEnd}`);
      assert.equal(periodStart.slice(8), '01', `${today} ${kind}: periods start on the 1st`);
      assert.equal(
        Number(periodEnd.slice(8)),
        daysInMonth(Number(periodEnd.slice(0, 4)), Number(periodEnd.slice(5, 7))),
      );
    }
  }
});

test('clampDue: every dashboard fixture due date satisfies due_date >= period_start and overdue follows the date', () => {
  for (const today of days) {
    const periodStart = monthStartOf(today); // the dashboard fixtures use period: monthStart()
    for (const count of clampCounts) {
      const due = clampDueDay(today, count);
      assert.ok(
        due >= periodStart,
        `${today}: clampDue(${count}) = ${due} is before the period start ${periodStart}`,
      );
      const requested = addDays(today, count);
      if (requested >= periodStart)
        assert.equal(due, requested, 'the requested date is kept whenever it is legal');
      else assert.equal(due, periodStart, 'otherwise the due date is the period start');
      // an invoice is overdue only after its due date has passed; derive, never assume
      assert.equal(isOverdueDay(due, today), due < today);
      assert.equal(dayOrdinal(due) < dayOrdinal(today), isOverdueDay(due, today));
    }
  }
});

test('the old absolute dates really would have failed: the sweep has the power to catch both defects', () => {
  // Defect 1: a fixed 2026-09-01 stay is an older correction from 2026-12-01 on.
  assert.equal(isExceptional(ageDays(['2026-09-01'], '2026-11-30')), false);
  assert.equal(isExceptional(ageDays(['2026-09-01'], '2026-12-01')), true);
  const expiredDays = days.filter((d) => isExceptional(ageDays(['2026-09-01'], d)));
  assert.equal(
    expiredDays.length,
    762,
    'the old fixture is wrong on every day from 2026-12-01 to 2028-12-31',
  );
  assert.equal(expiredDays[0], '2026-12-01');
  // Defect 2: month-start period with a due date N days before today is illegal on the first N days of a month.
  const illegal = days.filter((d) => addDays(d, -3) < monthStartOf(d));
  assert.equal(illegal.length, 36 * 3, 'the first three days of each of 36 months');
  assert.ok(illegal.includes('2026-12-01') && !illegal.includes('2026-12-04'));
});

test('the integration fixtures call the shared helpers instead of repeating raw dates', () => {
  const body = (source: string, header: string) => {
    const start = source.indexOf(header);
    assert.ok(start >= 0, `${header} not found`);
    return source.slice(start, source.indexOf('\n}\n', start));
  };
  const seedStay = body(correctionsSource, 'async function seedStay(org: Org)');
  assert.ok(seedStay.includes('T.shift('), 'seedStay derives its dates from the fixture clock');
  assert.doesNotMatch(
    seedStay.replace(/T\.shift\('[^']*'\)/g, ''),
    /\b20\d\d-\d\d/,
    'seedStay contains a raw absolute date',
  );
  assert.match(correctionsSource, /const T = fixtureClock\(todayIstKey\(\)\)/);
  assert.match(correctionsSource, /I\.issued\.periodStart/);
  assert.doesNotMatch(
    dashboardSource,
    /due: rel\(-\d+\)/,
    'a past due date next to period: monthStart() is illegal',
  );
  assert.match(dashboardSource, /clampDueDay\(dateKey\(realToday\(\)\)/);
});

// ------------------------------------------------------------------------------------------------------------------
// IST month identification (finance) and IST month-start clamping (dashboard payments).
//
// The oracle is the API's own billing calendar (`parseBillingMonth` + `monthRangeIst`), not a second implementation: the
// fixtures' month must be the one whose API range contains `now`.
// ------------------------------------------------------------------------------------------------------------------

const MIN = 60_000;
const inApiMonth = (month: string, instantMs: number) => {
  const { from, to } = monthRangeIst(parseBillingMonth(month));
  return from.getTime() <= instantMs && instantMs < to.getTime();
};
/** The first UTC instant of every month from 2026-01 to 2028-12, plus 2029-01 as the end of the last. */
const utcMonthStarts: number[] = [];
for (let year = 2026; year <= 2028; year += 1)
  for (let month = 0; month < 12; month += 1) utcMonthStarts.push(Date.UTC(year, month, 1));

test('finance: during the last 5.5 UTC hours of every month the reporting month is the NEXT month, following IST not UTC', () => {
  let windowInstants = 0;
  for (const startOfNextUtcMonth of [...utcMonthStarts.slice(1), Date.UTC(2029, 0, 1)]) {
    const utcMonth = new Date(startOfNextUtcMonth - MIN).toISOString().slice(0, 7);
    const nextMonth = shiftMonth(parseBillingMonth(utcMonth), 1).month; // the API's own calendar arithmetic
    for (let minutesBefore = 1; minutesBefore <= 330; minutesBefore += 1) {
      const instant = new Date(startOfNextUtcMonth - minutesBefore * MIN);
      const clock = financeMonthClock(instant);
      assert.equal(instant.toISOString().slice(0, 7), utcMonth, 'still the UTC month');
      assert.notEqual(
        clock.monthStr,
        utcMonth,
        `${instant.toISOString()}: must not follow the UTC month`,
      );
      assert.equal(
        clock.monthStr,
        nextMonth,
        `${instant.toISOString()}: IST is already ${nextMonth}`,
      );
      assert.ok(
        inApiMonth(clock.monthStr, instant.getTime()),
        `${instant.toISOString()} is inside the API range`,
      );
      windowInstants += 1;
    }
    // one minute before the window opens (18:29:59 UTC is 23:59:59 IST) both calendars still agree
    const before = new Date(startOfNextUtcMonth - 331 * MIN);
    assert.equal(financeMonthClock(before).monthStr, utcMonth);
    assert.ok(inApiMonth(utcMonth, before.getTime()));
  }
  assert.equal(windowInstants, 36 * 330);
});

test('finance: on every simulated day and at several times of day the fixture month is the API month containing now', () => {
  for (const day of days) {
    for (const time of ['T00:00:00Z', 'T12:00:00Z', 'T18:29:59Z', 'T18:30:00Z', 'T23:59:59Z']) {
      const instant = new Date(`${day}${time}`);
      const clock = financeMonthClock(instant);
      assert.ok(
        inApiMonth(clock.monthStr, instant.getTime()),
        `${instant.toISOString()} -> ${clock.monthStr}`,
      );
      assert.equal(clock.istDay, todayIstKey(instant));
      assert.equal(clock.monthStart.toISOString(), `${clock.monthStr}-01T00:00:00.000Z`);
      assert.equal(
        shiftMonth(parseBillingMonth(clock.monthStr), -1).month,
        clock.prevMonthStr,
        `${clock.monthStr}: previous month`,
      );
      assert.ok(clock.future > clock.istDay && clock.future === addDays(clock.istDay, 30));
    }
  }
});

test('finance: month, year and leap-year transitions land on the IST midnight, not the UTC one', () => {
  // [instant, UTC month, expected IST reporting month, expected previous month]
  const facts: Array<[string, string, string, string]> = [
    ['2026-11-30T21:28:00Z', '2026-11', '2026-12', '2026-11'], // the instant the finance tests failed in CI
    ['2026-12-01T06:05:00Z', '2026-12', '2026-12', '2026-11'], // the passing rerun
    ['2026-12-31T18:29:59Z', '2026-12', '2026-12', '2026-11'], // 23:59:59 IST
    ['2026-12-31T18:30:00Z', '2026-12', '2027-01', '2026-12'], // 00:00:00 IST on 1 Jan: year transition
    ['2027-01-31T18:30:00Z', '2027-01', '2027-02', '2027-01'],
    ['2027-02-28T18:29:59Z', '2027-02', '2027-02', '2027-01'], // non-leap February still February
    ['2027-02-28T18:30:00Z', '2027-02', '2027-03', '2027-02'], // 28 Feb is the last day in 2027
    ['2028-02-28T18:30:00Z', '2028-02', '2028-02', '2028-01'], // leap year: 29 Feb exists, still February
    ['2028-02-29T18:29:59Z', '2028-02', '2028-02', '2028-01'],
    ['2028-02-29T18:30:00Z', '2028-02', '2028-03', '2028-02'], // 00:00 IST on 1 Mar in a leap year
    ['2028-12-31T20:00:00Z', '2028-12', '2029-01', '2028-12'],
  ];
  for (const [iso, utcMonth, month, previous] of facts) {
    const instant = new Date(iso);
    assert.equal(iso.slice(0, 7), utcMonth, 'the fact table is self-consistent');
    const clock = financeMonthClock(instant);
    assert.equal(clock.monthStr, month, `${iso}: reporting month`);
    assert.equal(clock.prevMonthStr, previous, `${iso}: previous month`);
    assert.equal(clock.monthStart.toISOString(), `${month}-01T00:00:00.000Z`);
    assert.ok(inApiMonth(month, instant.getTime()), `${iso} is inside the API's ${month}`);
  }
});

test('dashboard payments: a payment "N minutes ago" is never before the IST month start, on every simulated day', () => {
  const minutes = [30, 20, 15, 10, 5];
  for (const day of days) {
    const floor = istMonthStartInstant(day);
    // IST midnight, 00:07, 00:15 and midday: the boundaries the dashboard test must survive
    for (const istTime of [
      'T00:00:00+05:30',
      'T00:07:00+05:30',
      'T00:15:00+05:30',
      'T12:00:00+05:30',
    ]) {
      const now = new Date(`${day}${istTime}`);
      const instants = minutes.map((m) => paymentInstantMinutesAgo(now, m).getTime());
      const month = todayIstKey(now).slice(0, 7);
      for (const [index, at] of instants.entries()) {
        assert.ok(
          at >= floor,
          `${day}${istTime}: ${minutes[index]} min ago is before the IST month start`,
        );
        assert.ok(
          inApiMonth(month, at),
          `${day}${istTime}: ${minutes[index]} min ago left ${month}`,
        );
        assert.ok(
          at <= now.getTime() + 60,
          `${day}${istTime}: a payment may not be dated in the future`,
        );
        const plain = now.getTime() - minutes[index]! * MIN;
        if (plain >= floor + (60 - minutes[index]!))
          assert.equal(at, plain, 'unclamped payments keep their real age');
      }
      // intended ordering is preserved: older payments are strictly earlier, clamped or not
      for (let i = 1; i < instants.length; i += 1)
        assert.ok(instants[i]! > instants[i - 1]!, `${day}${istTime}: payment order is preserved`);
    }
  }
});

test('dashboard payments: without the clamp the old fixture really left the month right after IST midnight', () => {
  const now = new Date('2027-01-01T00:07:00+05:30');
  const month = '2027-01';
  assert.equal(
    inApiMonth(month, now.getTime() - 15 * MIN),
    false,
    '15 minutes before 00:07 is 23:52 on 31 Dec',
  );
  assert.equal(inApiMonth(month, now.getTime() - 5 * MIN), true);
  assert.equal(inApiMonth(month, paymentInstantMinutesAgo(now, 15).getTime()), true);
  assert.throws(() => paymentInstantMinutesAgo(now, 0), /minutes must be in/);
  assert.throws(() => paymentInstantMinutesAgo(now, 61), /minutes must be in/);
});

test('the finance and dashboard integration tests use the IST helpers instead of UTC or raw clock arithmetic', () => {
  assert.doesNotMatch(financeSource, /now\.toISOString\(\)\.slice\(0, 7\)/);
  assert.match(financeSource, /const FM = financeMonthClock\(now\)/);
  assert.match(financeSource, /const monthStr = FM\.monthStr/);
  assert.doesNotMatch(dashboardSource, /Date\.now\(\) - m \* 60_000/);
  assert.match(dashboardSource, /paymentInstantMinutesAgo\(new Date\(\), m\)/);
});
