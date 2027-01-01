import type {
  AgreementSummary,
  PhotoStatus,
  RentSummary,
  ResidentDepositList,
} from '../api/types.js';
import { isVerified } from './deposit.js';
import { DASH, formatInr, isZeroAmount } from './format.js';
import { hasHistoricalRent } from './historicalRent.js';
import { rentStatus, type StatusView } from './status.js';

/**
 * The dashboard's financial reassurance rules, in one pure place so they can be tested without a browser.
 *
 * Two rules sit above everything else:
 *  - Unknown is never zero. A figure that is missing, failed to load or cannot be read is "not confirmed", never "nothing owed".
 *  - There is no money arithmetic here. Every amount is a string the server sent; the only thing done with one is asking
 *    "is it a readable amount?" and "is it exactly zero?".
 *
 * "You're all caught up" is returned (`clear: true`) only when EVERY relevant fact is loaded and clear.
 */

export type Load<T> = { status: 'loading' } | { status: 'error' } | { status: 'ready'; data: T };

export interface HomeInputs {
  rent: Load<RentSummary>;
  deposits: Load<ResidentDepositList>;
  agreements: Load<AgreementSummary[]>;
  photo: Load<PhotoStatus>;
}

export type ReasonCode =
  | 'RENT_FAILED'
  | 'SETUP_PENDING'
  | 'RENT_UNKNOWN'
  | 'NO_INVOICES'
  | 'RENT_INCONSISTENT'
  | 'HISTORICAL_DUES'
  | 'DEPOSITS_FAILED'
  | 'NO_DEPOSIT'
  | 'DEPOSIT_UNKNOWN'
  | 'DEPOSIT_UNDER_REVIEW'
  | 'DEPOSIT_UNSETTLED'
  | 'AGREEMENTS_FAILED'
  | 'PHOTO_FAILED'
  | 'PHOTO_WAITING'
  | 'PHOTO_UNKNOWN';

export type ActionKind = 'agreement' | 'photo' | 'deposit';

export interface HomeAction {
  kind: ActionKind;
  /** Agreement actions deep-link to the agreement waiting to be accepted. */
  agreementId?: string;
  /** A deposit action carries the server's own figure when exactly one deposit has collection outstanding. */
  amount?: string;
}

export interface HomeAssessment {
  /** Some required data is still loading: show no status line yet. */
  loading: boolean;
  actions: HomeAction[];
  /** Why the dashboard cannot reassure the resident. Empty only when nothing is unresolved. */
  reasons: ReasonCode[];
  /** The server reports a non-zero outstanding or overdue figure (or the two disagree). */
  owing: boolean;
  /** The server reports a non-zero overdue figure. Used for the navigation indicator. */
  overdue: boolean;
  /** Historical rent is recorded and not provably zero. It is separate from invoices and is never added to them. */
  historical: boolean;
  clear: boolean;
}

export const REASON_TEXT: Record<ReasonCode, string> = {
  RENT_FAILED: 'We could not load your balance.',
  SETUP_PENDING: 'Your hostel is still setting up your billing.',
  RENT_UNKNOWN: 'Your balance is not available right now.',
  NO_INVOICES: 'No invoice has been issued yet, so there is no balance to confirm.',
  RENT_INCONSISTENT: 'Your balance figures do not agree. Please contact your hostel.',
  HISTORICAL_DUES: 'Your hostel has recorded historical rent that is tracked separately.',
  DEPOSITS_FAILED: 'We could not load your security deposit.',
  NO_DEPOSIT: 'No security deposit is recorded for you yet.',
  DEPOSIT_UNKNOWN: 'Your security deposit figures are not available right now.',
  DEPOSIT_UNDER_REVIEW: 'Your security deposit is under review.',
  DEPOSIT_UNSETTLED: 'Your security deposit has an open step with your hostel.',
  AGREEMENTS_FAILED: 'We could not check your agreement.',
  PHOTO_FAILED: 'We could not check whether your hostel needs a photo.',
  PHOTO_WAITING:
    'Your photo can be added once your hostel has recorded your parent or guardian’s consent. Please ask your hostel.',
  PHOTO_UNKNOWN: 'Your photo status is not available right now.',
};

/** A readable amount: the same test the screen uses to decide between a figure and a dash. */
const known = (amount: string | null | undefined): amount is string =>
  typeof amount === 'string' && formatInr(amount) !== DASH;

/** Deposit settlement states in which nothing is owed to or by the resident. Anything else is an open step. */
const SETTLED_STATES = new Set(['NOT_REQUIRED', 'HELD', 'SETTLED']);

export function assessHome(input: HomeInputs): HomeAssessment {
  const actions: HomeAction[] = [];
  const reasons = new Set<ReasonCode>();
  let owing = false;
  let overdue = false;
  let historical = false;

  const loading = [input.rent, input.deposits, input.agreements, input.photo].some(
    (l) => l.status === 'loading',
  );

  // ----- rent -----
  if (input.rent.status === 'error') reasons.add('RENT_FAILED');
  if (input.rent.status === 'ready') {
    const rent = input.rent.data;
    if (rent.financialSetupPending) {
      reasons.add('SETUP_PENDING');
    } else if (!known(rent.outstanding) || !known(rent.overdue)) {
      reasons.add('RENT_UNKNOWN');
    } else {
      const outstandingZero = isZeroAmount(rent.outstanding);
      const overdueZero = isZeroAmount(rent.overdue);
      if (!outstandingZero || !overdueZero) owing = true;
      if (!overdueZero) overdue = true;
      // Overdue is part of outstanding, so overdue with nothing outstanding means the two answers disagree.
      if (outstandingZero && !overdueZero) reasons.add('RENT_INCONSISTENT');
      if (rent.status === 'NO_INVOICES') reasons.add('NO_INVOICES');
      // Zero figures must come with the paid-up status; any other status contradicts them.
      else if (outstandingZero && overdueZero && rent.status !== 'PAID_UP')
        reasons.add('RENT_INCONSISTENT');
      // A positive balance must not be labelled paid up.
      else if (!outstandingZero && rent.status === 'PAID_UP') reasons.add('RENT_INCONSISTENT');
    }
    // Historical rent is its own line. Any value that is not provably zero is an unresolved due.
    if (hasHistoricalRent(rent)) {
      historical = true;
      reasons.add('HISTORICAL_DUES');
    }
  }

  // ----- deposits -----
  if (input.deposits.status === 'error') reasons.add('DEPOSITS_FAILED');
  if (input.deposits.status === 'ready') {
    const list = input.deposits.data;
    if (list.financialSetupPending) reasons.add('SETUP_PENDING');
    else if (list.items.length === 0) reasons.add('NO_DEPOSIT');
    else {
      const collecting: string[] = [];
      let underReview = false;
      for (const deposit of list.items) {
        // Unverified totals are not used at all: no collection request and no amount comes from them.
        if (!isVerified(deposit)) {
          underReview = true;
          reasons.add('DEPOSIT_UNDER_REVIEW');
          continue;
        }
        if (!known(deposit.outstandingCollection)) {
          reasons.add('DEPOSIT_UNKNOWN');
          continue;
        }
        if (!isZeroAmount(deposit.outstandingCollection))
          collecting.push(deposit.outstandingCollection);
        else if (!SETTLED_STATES.has(deposit.settlementStatus)) reasons.add('DEPOSIT_UNSETTLED');
      }
      if (collecting.length > 0)
        actions.push({
          kind: 'deposit',
          // One figure beside an unreviewed deposit could read as the whole amount, so it is left out.
          ...(!underReview && collecting.length === 1 && collecting[0] !== undefined
            ? { amount: collecting[0] }
            : {}),
        });
    }
  }

  // ----- agreement -----
  if (input.agreements.status === 'error') reasons.add('AGREEMENTS_FAILED');
  if (input.agreements.status === 'ready') {
    const open = input.agreements.data.find((a) => a.status === 'ISSUED');
    if (open) actions.push({ kind: 'agreement', agreementId: open.id });
  }

  // ----- photograph -----
  if (input.photo.status === 'error') reasons.add('PHOTO_FAILED');
  if (input.photo.status === 'ready' && input.photo.data.policy === 'REQUIRED') {
    const status = input.photo.data.status;
    if (status === 'MISSING') actions.push({ kind: 'photo' });
    else if (status === 'AWAITING_GUARDIAN_CONSENT') reasons.add('PHOTO_WAITING');
    else if (status !== 'PROVIDED') reasons.add('PHOTO_UNKNOWN');
  }

  const list = [...reasons];
  // Always the same order: what the resident must sign, then what the hostel needs, then money.
  const order: ActionKind[] = ['agreement', 'photo', 'deposit'];
  actions.sort((x, y) => order.indexOf(x.kind) - order.indexOf(y.kind));
  return {
    loading,
    actions,
    reasons: list,
    owing,
    overdue,
    historical,
    clear: !loading && actions.length === 0 && list.length === 0 && !owing,
  };
}

/** The navigation's overdue indicator: only a loaded, readable, non-zero overdue figure raises it. */
export function isOverdue(rent: Load<RentSummary>): boolean {
  return (
    rent.status === 'ready' &&
    !rent.data.financialSetupPending &&
    known(rent.data.overdue) &&
    !isZeroAmount(rent.data.overdue)
  );
}

/**
 * The badge beside a rent balance. It is the server's own status word, except where that word would reassure without proof:
 *  - an amount that is missing or unreadable is "Not available", never "Paid up";
 *  - a status that contradicts the figures (paid up with money outstanding, zeros labelled overdue) is "Not confirmed";
 *  - when historical rent is recorded, a verified zero is worded about invoices only ("Invoices paid", neutral), because the
 *    historical amount is tracked separately and is still unresolved.
 */
export function rentBadge(rent: RentSummary): StatusView {
  if (!known(rent.outstanding) || !known(rent.overdue))
    return { label: 'Not available', tone: 'neutral' };
  const outstandingZero = isZeroAmount(rent.outstanding);
  const overdueZero = isZeroAmount(rent.overdue);
  const contradicts =
    (outstandingZero && !overdueZero) ||
    (outstandingZero && overdueZero && rent.status !== 'PAID_UP') ||
    (!outstandingZero && rent.status === 'PAID_UP');
  if (contradicts) return { label: 'Not confirmed', tone: 'neutral' };
  if (rent.status === 'PAID_UP' && hasHistoricalRent(rent))
    return { label: 'Invoices paid', tone: 'neutral' };
  return rentStatus(rent.status);
}

/** True when every issued invoice is verified paid: known zero figures and a paid-up status. This says nothing about historical rent. */
export function invoicesVerifiedPaid(rent: RentSummary): boolean {
  return (
    rent.status === 'PAID_UP' &&
    known(rent.outstanding) &&
    known(rent.overdue) &&
    isZeroAmount(rent.outstanding) &&
    isZeroAmount(rent.overdue)
  );
}
