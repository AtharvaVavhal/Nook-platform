import assert from 'node:assert/strict';
import test from 'node:test';
import type { AgreementSummary, VacatingNotice } from '../api/types.js';
import { monthLabel, upcomingRentRows } from './format.js';
import {
  CHECK_IN_STEPS,
  OPEN_ENDED,
  agreementSummary,
  checkInProgress,
  endLabel,
  noticeSummary,
} from './stayView.js';

const label = (s: string) => s.toLowerCase();
const notice = (over: Partial<VacatingNotice> = {}): VacatingNotice => ({
  id: 'n',
  bookingId: 'b',
  hostelName: 'Example Hostel Co',
  submittedAt: '2026-12-10T05:00:00.000Z',
  receivedAt: null,
  intendedDepartureDate: '2027-01-31',
  noticePeriodDays: 30,
  noticeCompletionDate: '2027-01-09',
  remainingDays: 12,
  status: 'PENDING',
  waiverReason: null,
  modificationRequestedAt: null,
  modificationReason: null,
  modifiedDepartureDate: null,
  withdrawalRequestedAt: null,
  withdrawalReason: null,
  ...over,
});
const agreement = (over: Partial<AgreementSummary> = {}): AgreementSummary => ({
  id: 'a',
  agreementNo: 1,
  status: 'ACCEPTED',
  title: 'Hostel stay agreement',
  issuedAt: '2026-12-09T05:00:00.000Z',
  acceptedAt: '2026-12-10T05:00:00.000Z',
  supersededAt: null,
  current: true,
  ...over,
});

test('Open-ended appears only for a confirmed null end date', () => {
  assert.equal(endLabel(null), OPEN_ENDED);
  assert.equal(endLabel(undefined), '—');
  assert.equal(endLabel(''), '—');
  assert.equal(endLabel('not a date'), '—');
  assert.equal(endLabel('2027-05-31'), '31 May 2027');
});

test('a malformed rent-change month is never "Invalid Date"', () => {
  assert.equal(monthLabel('2027-03'), 'March 2027');
  for (const bad of ['bad', '2027-13', '2027-00', '2027-3', '', '2027-03-01', null, undefined, 5]) {
    assert.equal(monthLabel(bad), null, String(bad));
  }
  const rows = upcomingRentRows([
    { effectiveMonth: 'bad', amount: '9000.00' },
    { effectiveMonth: '2027-09', amount: '' },
    { effectiveMonth: '2028-01', amount: '9500.00' },
  ]);
  assert.deepEqual(rows, [
    { label: 'Scheduled rent change', value: '₹9,000.00' },
    { label: 'Rent from September 2027', value: '—' },
    { label: 'Rent from January 2028', value: '₹9,500.00' },
  ]);
  assert.ok(rows.every((r) => !/Invalid|NaN|undefined/.test(r.label + r.value)));
});

test('all four server stages are preserved: three steps and START_DATE_PASSED as its own note', () => {
  assert.deepEqual(
    CHECK_IN_STEPS.map((s) => s.stage),
    ['BOOKED', 'ADMISSION_PENDING', 'ADMITTED_AWAITING_CHECK_IN'],
  );
  assert.deepEqual(checkInProgress('BOOKED'), {
    kind: 'steps',
    index: 0,
    total: 3,
    current: 'Booked',
  });
  assert.equal(checkInProgress('ADMISSION_PENDING').kind, 'steps');
  assert.deepEqual(checkInProgress('ADMITTED_AWAITING_CHECK_IN'), {
    kind: 'steps',
    index: 2,
    total: 3,
    current: 'Ready for check-in',
  });
  assert.deepEqual(checkInProgress('START_DATE_PASSED'), {
    kind: 'note',
    stage: 'START_DATE_PASSED',
  });
  assert.deepEqual(checkInProgress('SOMETHING_NEW'), { kind: 'note', stage: 'SOMETHING_NEW' });
});

test('agreement summary is account-level and never invents a current version', () => {
  assert.equal(agreementSummary([]).badge.label, 'None yet');
  assert.equal(agreementSummary([agreement()]).badge.label, 'Accepted');
  assert.equal(
    agreementSummary([agreement({ status: 'ISSUED', current: false }), agreement({ id: 'b' })])
      .badge.label,
    'Waiting for you',
  );
  assert.equal(
    agreementSummary([agreement({ status: 'SUPERSEDED', current: false })]).badge.label,
    'No current version',
  );
  assert.match(
    agreementSummary([agreement(), agreement({ id: 'b' }), agreement({ id: 'c' })]).detail,
    /^3 versions/,
  );
});

test('notice summary: none, all closed, one open, several open with at most three lines', () => {
  assert.equal(noticeSummary([], label).badge.label, 'None submitted');
  const closed = noticeSummary(
    [notice({ status: 'WITHDRAWN' }), notice({ status: 'COMPLETED' })],
    label,
  );
  assert.equal(closed.badge.label, 'No open notices');
  assert.deepEqual(closed.lines, []);

  const one = noticeSummary(
    [notice({ status: 'APPROVED' }), notice({ status: 'WITHDRAWN' })],
    label,
  );
  assert.equal(one.badge.label, 'approved');
  assert.deepEqual(one.lines, ['Example Hostel Co · leaving 31 Jan 2027 · 12 days remaining']);
  assert.equal(one.more, 0);

  const many = noticeSummary(
    [1, 2, 3, 4, 5].map((i) => notice({ id: String(i), hostelName: `Hostel ${i}` })),
    label,
  );
  assert.equal(many.badge.label, '5 open notices');
  assert.equal(many.lines.length, 3);
  assert.equal(many.more, 2);
  assert.match(many.lines[0] ?? '', /^Hostel 1 · /);
});

test('notice lines show only what the server sent: unreadable days or dates are left out or dashed', () => {
  const s = noticeSummary(
    [
      notice({ remainingDays: -1, intendedDepartureDate: 'bad' }),
      notice({ id: 'x', remainingDays: 1 }),
    ],
    label,
  );
  assert.equal(s.lines[0], 'Example Hostel Co · leaving —');
  assert.match(s.lines[1] ?? '', /· 1 day remaining$/);
});
