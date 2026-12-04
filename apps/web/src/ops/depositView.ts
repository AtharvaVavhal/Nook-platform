// Pure presentation rules for security deposits. The server enforces every rule again.
import { isValidAmountInput, toMinorUnits } from '../finance/financeFormat';
import type {
  DepositMethod,
  DepositTransaction,
  DepositView,
  SettlementStatus,
} from './depositApi';

export const depositMethodLabels: Record<DepositMethod, string> = {
  CASH: 'Cash',
  UPI: 'UPI',
  BANK_TRANSFER: 'Bank transfer',
  CHEQUE: 'Cheque',
  OTHER: 'Other',
};

export const settlementLabels: Record<SettlementStatus, string> = {
  NOT_COLLECTED: 'Not collected',
  PARTLY_COLLECTED: 'Partly collected',
  HELD: 'Held',
  REFUND_PENDING: 'Refund pending',
  SETTLED: 'Settled',
};

const typeNames = { COLLECTION: 'Collection', DEDUCTION: 'Deduction', REFUND: 'Refund' } as const;

export function entryLabel(t: DepositTransaction): string {
  if (t.reversesTransactionId) return `Reversal of ${typeNames[t.type].toLowerCase()}`;
  if (t.openingEffectiveDate) return `Opening balance: ${typeNames[t.type].toLowerCase()}`;
  return typeNames[t.type];
}

/** Only a current collection or refund made through Nook gets a receipt. */
export function receiptKind(t: DepositTransaction): 'receipt' | 'acknowledgement' | null {
  if (t.reversesTransactionId || t.openingEffectiveDate || t.type === 'DEDUCTION') return null;
  return t.type === 'COLLECTION' ? 'receipt' : 'acknowledgement';
}

export const receiptNumber = (transactionId: string) =>
  `DEP-${transactionId.slice(0, 8).toUpperCase()}`;

export function money(minor: bigint): string {
  const sign = minor < 0n ? '-' : '';
  const abs = minor < 0n ? -minor : minor;
  return `${sign}${abs / 100n}.${String(abs % 100n).padStart(2, '0')}`;
}

export const isZero = (value: string) => toMinorUnits(value) === 0n;

/** An amount that may be zero or left empty. */
export const optionalAmount = (value: string): bigint | null =>
  value.trim() === ''
    ? 0n
    : isValidAmountInput(value) || /^0+(\.0{1,2})?$/.test(value.trim())
      ? toMinorUnits(value)
      : null;

export function actionsFor(view: DepositView, role: string) {
  const owner = role === 'OWNER';
  const staff = owner || role === 'PROPERTY_MANAGER';
  const d = view.deposit;
  const blocked = !staff || (d !== null && !d.ledgerConsistent);
  const nothingInEffect =
    d !== null && isZero(d.collectedAmount) && isZero(d.deductedAmount) && isZero(d.refundedAmount);
  const disposed = d !== null && !(isZero(d.deductedAmount) && isZero(d.refundedAmount));
  const held = d !== null && !isZero(d.heldBalance);
  return {
    configure:
      !blocked &&
      view.collectionAllowed &&
      (d === null || d.transactions.length === 0 || (nothingInEffect && owner)),
    collect:
      !blocked &&
      d !== null &&
      view.collectionAllowed &&
      !disposed &&
      !isZero(d.outstandingCollection),
    collectionBlockedByHistory: disposed && d !== null && !isZero(d.outstandingCollection),
    deduct: !blocked && held,
    refund: !blocked && held && owner,
    opening: !blocked && owner && view.collectionAllowed && nothingInEffect,
    reverse: !blocked && owner,
  };
}

/** The totals after reversing an entry, or null when the remaining history would be impossible. */
export function reversalImpact(
  d: { collectedAmount: string; deductedAmount: string; refundedAmount: string },
  t: DepositTransaction,
) {
  const totals = {
    COLLECTION: toMinorUnits(d.collectedAmount),
    DEDUCTION: toMinorUnits(d.deductedAmount),
    REFUND: toMinorUnits(d.refundedAmount),
  };
  const before = totals.COLLECTION - totals.DEDUCTION - totals.REFUND;
  totals[t.type] -= toMinorUnits(t.amount);
  const after = totals.COLLECTION - totals.DEDUCTION - totals.REFUND;
  if (totals[t.type] < 0n || after < 0n) return null;
  return { heldBefore: money(before), heldAfter: money(after) };
}
