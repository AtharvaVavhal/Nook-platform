// Which money situation a screen is in, decided only from values the server sent. No amount is added or subtracted here:
// amounts are compared with zero so that a missing figure is never shown as ₹0 and an unbilled hostel never as paid.

/** Counts of current stays by financial setup state. The API sends it to owners only. */
export interface SetupCoverage {
  eligible: number;
  completed: number;
  pending: number;
}

export type MoneyState =
  | 'unavailable'
  | 'setup-pending'
  | 'no-invoices'
  | 'paid'
  | 'outstanding'
  | 'overdue';

const isAmount = (value: unknown): value is string =>
  typeof value === 'string' && /^-?\d+(\.\d+)?$/.test(value);
const isZero = (amount: string) => /^-?0+(\.0+)?$/.test(amount);

export function moneyState(facts: {
  /** Issued invoices in this scope, all months. */
  invoiceCount: number | undefined;
  outstanding: string | undefined;
  overdue: string | undefined;
  coverage: SetupCoverage | null;
}): MoneyState {
  const { invoiceCount, outstanding, overdue, coverage } = facts;
  if (typeof invoiceCount !== 'number' || !isAmount(outstanding) || !isAmount(overdue))
    return 'unavailable';
  if (invoiceCount === 0)
    return coverage && coverage.eligible > 0 && coverage.completed === 0
      ? 'setup-pending'
      : 'no-invoices';
  if (isZero(outstanding)) return 'paid';
  return isZero(overdue) ? 'outstanding' : 'overdue';
}

/**
 * Setup coverage as this user may see it. It is owner-only: for anyone else it is absent and nothing is inferred.
 * `unknown` means an owner should have received it and did not, so figures may be partial.
 */
export function setupCoverageFor(
  owner: boolean,
  value: SetupCoverage | null | undefined,
): { coverage: SetupCoverage | null; unknown: boolean } {
  if (!owner) return { coverage: null, unknown: false };
  return { coverage: value ?? null, unknown: !value };
}
