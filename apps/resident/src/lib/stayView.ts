import type { AgreementSummary, NoticeStatus, VacatingNotice } from '../api/types.js';
import { formatDate } from './format.js';
import { isOpenNotice } from './noticeSummary.js';
import type { Tone } from './status.js';

/**
 * What the Stay page says, as pure functions of what the server sent. Nothing here adds, subtracts or compares money,
 * and nothing is guessed: an unknown or unreadable value stays unknown.
 */

export const OPEN_ENDED = 'Open-ended';

/** "Open-ended" is shown only for a confirmed null end date. A missing or unreadable value stays a dash, never "Open-ended". */
export function endLabel(value: string | null | undefined): string {
  return value === null ? OPEN_ENDED : formatDate(value);
}

/** The four stages the server can send, in order. START_DATE_PASSED is a stage of its own, not a fourth step. */
export const CHECK_IN_STEPS = [
  { stage: 'BOOKED', label: 'Booked' },
  { stage: 'ADMISSION_PENDING', label: 'Admission' },
  { stage: 'ADMITTED_AWAITING_CHECK_IN', label: 'Ready for check-in' },
] as const;

export type CheckInProgress =
  | { kind: 'steps'; index: number; total: number; current: string }
  | { kind: 'note'; stage: string };

/**
 * Progress comes from the server's `stage` and nothing else: no dates are invented. START_DATE_PASSED and any stage this app does
 * not know are shown as words only, because the position among the steps is not known.
 */
export function checkInProgress(stage: string): CheckInProgress {
  const index = CHECK_IN_STEPS.findIndex((s) => s.stage === stage);
  const step = CHECK_IN_STEPS[index];
  if (!step) return { kind: 'note', stage };
  return { kind: 'steps', index, total: CHECK_IN_STEPS.length, current: step.label };
}

export interface SummaryView {
  label: string;
  tone: Tone;
}

/** The account-level agreement line: the resident's agreements as a whole, never tied to one stay. */
export function agreementSummary(items: ReadonlyArray<AgreementSummary>): {
  badge: SummaryView;
  detail: string;
} {
  const versions = items.length;
  const current = items.find((x) => x.current);
  const detail =
    versions === 0
      ? 'Your hostel has not sent an agreement yet.'
      : versions === 1 && current
        ? `Version ${current.agreementNo} · sent ${formatDate(current.issuedAt)}`
        : current
          ? `${versions} versions. Version ${current.agreementNo} is the current one.`
          : `${versions} ${versions === 1 ? 'version' : 'versions'}.`;
  if (versions === 0) return { badge: { label: 'None yet', tone: 'neutral' }, detail };
  if (items.some((a) => a.status === 'ISSUED'))
    return { badge: { label: 'Waiting for you', tone: 'accent' }, detail };
  if (items.some((a) => a.status === 'ACCEPTED' && a.current))
    return { badge: { label: 'Accepted', tone: 'success' }, detail };
  return { badge: { label: 'No current version', tone: 'neutral' }, detail };
}

export const MAX_NOTICE_LINES = 3;

const NOTICE_TONE: Partial<Record<NoticeStatus, Tone>> = {
  PENDING: 'info',
  APPROVED: 'success',
  INSUFFICIENT_NOTICE: 'warning',
  WAIVED: 'info',
};

/** A server-sent whole number of days, or nothing. Never recomputed from dates. */
function daysText(days: unknown): string | null {
  if (typeof days !== 'number' || !Number.isInteger(days) || days < 0) return null;
  return days === 1 ? '1 day remaining' : `${days} days remaining`;
}

/**
 * The account-level vacating-notice line. Up to three open notices get a line of their own (hostel, departure date, the server's
 * days remaining); the rest are only counted. A closed notice never makes the line look open, and an association with a stay
 * is never inferred: each line carries the hostel name the notice itself came with.
 */
export function noticeSummary(
  items: ReadonlyArray<VacatingNotice>,
  statusLabel: (status: NoticeStatus) => string,
): { badge: SummaryView; lines: string[]; more: number } {
  const open = items.filter(isOpenNotice);
  if (items.length === 0)
    return { badge: { label: 'None submitted', tone: 'neutral' }, lines: [], more: 0 };
  if (open.length === 0)
    return { badge: { label: 'No open notices', tone: 'neutral' }, lines: [], more: 0 };
  const lines = open.slice(0, MAX_NOTICE_LINES).map((n) => {
    const parts = [
      n.hostelName,
      `leaving ${formatDate(n.intendedDepartureDate)}`,
      daysText(n.remainingDays),
    ].filter((p): p is string => typeof p === 'string' && p !== '');
    return parts.join(' · ');
  });
  const more = Math.max(0, open.length - MAX_NOTICE_LINES);
  const [only] = open;
  const badge: SummaryView =
    open.length === 1 && only
      ? { label: statusLabel(only.status), tone: NOTICE_TONE[only.status] ?? 'neutral' }
      : { label: `${open.length} open notices`, tone: 'accent' };
  return { badge, lines, more };
}
