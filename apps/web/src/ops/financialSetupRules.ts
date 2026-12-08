import { toMinorUnits } from '../finance/financeFormat';

/** What the owner types. Every amount starts empty: unknown is never treated as zero. */
export interface SetupForm {
  monthlyRent: string;
  depositRequired: string;
  depositHeld: string;
  openingDues: string;
  balanceDate: string;
  duesReference: string;
  billingFromMonth: string;
  rentDueDay: string;
  rentNotCollected: boolean;
}

export const emptySetup: SetupForm = {
  monthlyRent: '',
  depositRequired: '',
  depositHeld: '',
  openingDues: '',
  balanceDate: '',
  duesReference: '',
  billingFromMonth: '',
  rentDueDay: '5',
  rentNotCollected: false,
};

const AMOUNT = /^\d{1,8}(\.\d{1,2})?$/;

export const fixed = (value: string): string => {
  const [whole = '0', fraction = ''] = value.trim().split('.');
  return `${BigInt(whole)}.${fraction.padEnd(2, '0')}`;
};

export function validateSetup(
  form: SetupForm,
  today: string,
): Partial<Record<keyof SetupForm, string>> {
  const errors: Partial<Record<keyof SetupForm, string>> = {};
  const amounts = ['monthlyRent', 'depositRequired', 'depositHeld', 'openingDues'] as const;
  for (const key of amounts) {
    if (!form[key].trim()) errors[key] = 'Required. Enter 0 only if you know it is zero.';
    else if (!AMOUNT.test(form[key].trim()))
      errors[key] = 'Use digits only, with at most 2 decimals.';
  }
  if (!errors.monthlyRent && toMinorUnits(fixed(form.monthlyRent)) === 0n)
    errors.monthlyRent = 'Monthly rent must be more than zero.';
  if (
    !errors.depositHeld &&
    !errors.depositRequired &&
    toMinorUnits(fixed(form.depositHeld)) > toMinorUnits(fixed(form.depositRequired))
  )
    errors.depositHeld = 'Cannot be more than the required deposit.';

  const month = form.billingFromMonth;
  const [year = 0, monthNumber = 0] = today.split('-').map(Number);
  const latest = `${year + 1}-${String(monthNumber).padStart(2, '0')}`;
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) errors.billingFromMonth = 'Choose a month.';
  else if (month < today.slice(0, 7) || month > latest)
    errors.billingFromMonth = 'Choose this month or one in the next 12 months.';

  if (!/^\d{4}-\d{2}-\d{2}$/.test(form.balanceDate)) errors.balanceDate = 'Choose a date.';
  else if (form.balanceDate > today) errors.balanceDate = 'Cannot be in the future.';
  else if (!errors.billingFromMonth && form.balanceDate >= `${month}-01`)
    errors.balanceDate = 'Must be before the first billing month starts.';

  const day = Number(form.rentDueDay);
  if (!/^\d{1,2}$/.test(form.rentDueDay) || day < 1 || day > 28)
    errors.rentDueDay = 'Enter a day from 1 to 28.';
  const reference = form.duesReference.trim();
  if (!errors.openingDues && toMinorUnits(fixed(form.openingDues)) > 0n && reference.length < 3)
    errors.duesReference = 'Say where these dues are recorded, for example a ledger page.';
  else if (reference.length > 500) errors.duesReference = 'Keep this under 500 characters.';
  if (!form.rentNotCollected) errors.rentNotCollected = 'Confirm this before continuing.';
  return errors;
}

/** Money already recorded against this booking's deposit. */
export interface DepositTotals {
  requiredAmount: string;
  collectedAmount: string;
  deductedAmount: string;
  refundedAmount: string;
  heldBalance: string;
}

/**
 * Whether the deposit already has money recorded. If so it must match what was entered, and nothing
 * new is added; this is what stops a retry from counting the same deposit twice.
 */
export function depositPlan(
  form: SetupForm,
  existing: DepositTotals | null,
): { action: 'record' } | { action: 'keep'; totals: DepositTotals } | { action: 'conflict' } {
  const moved =
    existing &&
    [existing.collectedAmount, existing.deductedAmount, existing.refundedAmount].some(
      (value) => toMinorUnits(value) !== 0n,
    );
  if (!existing || !moved) return { action: 'record' };
  return toMinorUnits(existing.requiredAmount) === toMinorUnits(fixed(form.depositRequired)) &&
    toMinorUnits(existing.heldBalance) === toMinorUnits(fixed(form.depositHeld))
    ? { action: 'keep', totals: existing }
    : { action: 'conflict' };
}

export function setupRequest(form: SetupForm, totals: DepositTotals | null) {
  const held = fixed(form.depositHeld);
  return {
    monthlyRent: fixed(form.monthlyRent),
    billingFromMonth: form.billingFromMonth,
    rentDueDay: Number(form.rentDueDay),
    depositRequired: fixed(form.depositRequired),
    openingCollected: totals?.collectedAmount ?? held,
    openingDeducted: totals?.deductedAmount ?? '0.00',
    openingRefunded: totals?.refundedAmount ?? '0.00',
    openingHeld: held,
    outstandingRent: fixed(form.openingDues),
    historicalArrearsVerified: true,
    arrearsReference: form.duesReference.trim(),
    rentBalanceAsOf: form.balanceDate,
    authorizeBilling: true,
  };
}

/** Figures for the live summary; null until the inputs behind a figure are valid. */
export function setupSummary(form: SetupForm) {
  const amount = (value: string) => (AMOUNT.test(value.trim()) ? fixed(value) : null);
  const required = amount(form.depositRequired);
  const held = amount(form.depositHeld);
  const left = required && held ? toMinorUnits(required) - toMinorUnits(held) : null;
  return {
    monthlyRent: amount(form.monthlyRent),
    depositToCollect:
      left === null || left < 0n ? null : `${left / 100n}.${String(left % 100n).padStart(2, '0')}`,
    openingDues: amount(form.openingDues),
    month: /^\d{4}-(0[1-9]|1[0-2])$/.test(form.billingFromMonth) ? form.billingFromMonth : null,
  };
}
