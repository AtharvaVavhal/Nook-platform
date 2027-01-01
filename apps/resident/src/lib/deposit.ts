import type { ResidentDeposit, ResidentDepositList } from '../api/types.js';

/**
 * A deposit's totals may be shown only when the server explicitly says the ledger behind them is consistent. False, missing
 * or any other value means the totals are unverified: unknown is never treated as confirmed.
 */
export function isVerified(deposit: Pick<ResidentDeposit, 'ledgerConsistent'>): boolean {
  return deposit.ledgerConsistent === true;
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null;

/** The shape the screens rely on. An answer that does not have it is a failed load, never an empty or partial deposit. */
export function isDepositList(value: unknown): value is ResidentDepositList {
  return (
    isObject(value) &&
    Array.isArray(value.items) &&
    value.items.every(
      (item) =>
        isObject(item) && Array.isArray(item.transactions) && item.transactions.every(isObject),
    )
  );
}
