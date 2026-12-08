import assert from 'node:assert/strict';
import test from 'node:test';
import { reminderLink } from './finance/reminder';
import {
  depositPlan,
  emptySetup,
  setupRequest,
  setupSummary,
  validateSetup,
  type SetupForm,
} from './ops/financialSetupRules';

const today = '2026-12-08';
const good: SetupForm = {
  ...emptySetup,
  monthlyRent: '7000',
  depositRequired: '10000',
  depositHeld: '4000',
  openingDues: '0',
  balanceDate: today,
  billingFromMonth: '2027-01',
  rentNotCollected: true,
};
import { rentIn, scheduledRentIn, validateRentChange } from './ops/rentRules';

test('an untouched form is refused: no amount defaults to zero', () => {
  const errors = validateSetup(emptySetup, today);
  for (const key of ['monthlyRent', 'depositRequired', 'depositHeld', 'openingDues'] as const)
    assert.ok(errors[key], key);
  assert.ok(errors.billingFromMonth && errors.balanceDate && errors.rentNotCollected);
  assert.deepEqual(validateSetup(good, today), {});
});

test('balances must predate billing, and dues need a reference', () => {
  assert.ok(validateSetup({ ...good, billingFromMonth: '2026-12' }, today).balanceDate);
  assert.ok(validateSetup({ ...good, billingFromMonth: '2026-11' }, today).billingFromMonth);
  assert.ok(validateSetup({ ...good, depositHeld: '10001' }, today).depositHeld);
  assert.ok(validateSetup({ ...good, openingDues: '500' }, today).duesReference);
  assert.ok(validateSetup({ ...good, rentDueDay: '29' }, today).rentDueDay);
});

test('a deposit already recorded is kept, never added again', () => {
  const recorded = {
    requiredAmount: '10000.00',
    collectedAmount: '4000.00',
    deductedAmount: '0.00',
    refundedAmount: '0.00',
    heldBalance: '4000.00',
  };
  assert.equal(depositPlan(good, null).action, 'record');
  assert.equal(depositPlan(good, recorded).action, 'keep');
  assert.equal(depositPlan({ ...good, depositHeld: '5000' }, recorded).action, 'conflict');
  assert.equal(setupRequest(good, recorded).openingCollected, '4000.00');
  assert.equal(setupRequest(good, null).rentDueDay, 5);
});

test('the reminder link exists only for overdue invoices with a usable number', () => {
  const invoice = {
    residentName: 'Test Resident',
    residentPhone: '+91 98765 43210',
    number: 'INV-1',
    balance: '7000.00',
    dueDate: '2027-01-05',
    isOverdue: true,
  };
  const link = reminderLink(invoice, 'Test Hostel')!;
  assert.ok(link.startsWith('https://wa.me/919876543210?text='));
  assert.match(decodeURIComponent(link), /Test Hostel.*INV-1.*7,000/s);
  assert.equal(reminderLink({ ...invoice, isOverdue: false }, 'H'), null);
  assert.equal(reminderLink({ ...invoice, residentPhone: '12345' }, 'H'), null);
  assert.equal(reminderLink({ ...invoice, residentPhone: null }, 'H'), null);
});

test('the live summary shows a dash, not zero, until a figure is known', () => {
  assert.deepEqual(setupSummary(emptySetup), {
    monthlyRent: null,
    depositToCollect: null,
    openingDues: null,
    month: null,
  });
  assert.equal(setupSummary(good).depositToCollect, '6000.00');
  assert.equal(setupSummary({ ...good, depositHeld: '' }).depositToCollect, null);
  assert.equal(setupSummary({ ...good, depositHeld: '20000' }).depositToCollect, null);
});

test('rent for a month: the newest revision starting on or before it wins, else the agreed rent', () => {
  const revisions = [
    { revisionNo: 1, effectiveMonth: '2027-03-01T00:00:00.000Z', monthlyPrice: '9000.00' },
    { revisionNo: 2, effectiveMonth: '2027-03-01T00:00:00.000Z', monthlyPrice: '8500.00' },
  ];
  assert.equal(rentIn('8000', revisions, '2027-02'), '8000');
  assert.equal(rentIn('8000', revisions, '2027-03'), '8500.00');
  assert.equal(rentIn('8000', undefined, '2027-03'), '8000');
});

test('a rent change needs a new amount, an allowed month and a reason', () => {
  const context = {
    earliestMonth: '2027-01',
    currentRent: '8000.00',
    upcoming: [{ effectiveMonth: '2027-03', amount: '9000.00' }],
  };
  const good = { monthlyRent: '9500', effectiveMonth: '2027-04', reason: 'Annual revision' };
  assert.deepEqual(validateRentChange(good, context), {});
  assert.equal(scheduledRentIn('8000.00', context.upcoming, '2027-04'), '9000.00');
  assert.ok(validateRentChange({ ...good, monthlyRent: '9000' }, context).monthlyRent);
  assert.ok(validateRentChange({ ...good, monthlyRent: '0' }, context).monthlyRent);
  assert.ok(validateRentChange({ ...good, effectiveMonth: '2026-12' }, context).effectiveMonth);
  assert.ok(validateRentChange({ ...good, reason: ' x ' }, context).reason);
});
