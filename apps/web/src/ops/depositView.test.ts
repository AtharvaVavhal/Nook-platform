import assert from 'node:assert/strict';
import test from 'node:test';
import type { DepositTransaction, DepositView } from './depositApi';
import { actionsFor, money, optionalAmount, receiptKind, reversalImpact } from './depositView';

const entry = (over: Partial<DepositTransaction> = {}): DepositTransaction => ({
  id: 'a',
  type: 'COLLECTION',
  amount: '100.00',
  reason: null,
  reference: null,
  method: 'CASH',
  transactionDate: '2026-01-01',
  notes: null,
  openingEffectiveDate: null,
  reversesTransactionId: null,
  reversedByTransactionId: null,
  performerName: 'x',
  createdAt: '2026-01-01T00:00:00.000Z',
  ...over,
});

const view = (over: Partial<NonNullable<DepositView['deposit']>> = {}): DepositView => ({
  bookingId: 'b',
  hostelName: 'h',
  residentName: 'r',
  bookingStatus: 'CONFIRMED',
  settlementStatus: 'HELD',
  collectionAllowed: true,
  deposit: {
    id: 'd',
    requiredAmount: '500.00',
    collectedAmount: '200.00',
    deductedAmount: '0.00',
    refundedAmount: '0.00',
    heldBalance: '200.00',
    outstandingCollection: '300.00',
    ledgerConsistent: true,
    transactions: [entry()],
    ...over,
  },
});

test('a manager collects and deducts but never refunds, reverses or records opening balances', () => {
  const manager = actionsFor(view(), 'PROPERTY_MANAGER');
  assert.deepEqual(
    [manager.collect, manager.deduct, manager.refund, manager.reverse, manager.opening],
    [true, true, false, false, false],
  );
  assert.equal(actionsFor(view(), 'OWNER').refund, true);
  assert.equal(actionsFor(view(), 'RESIDENT').collect, false);
});

test('mismatched totals hide every action; a deduction blocks further collection', () => {
  const broken = actionsFor(view({ ledgerConsistent: false }), 'OWNER');
  assert.ok(!broken.collect && !broken.deduct && !broken.refund && !broken.reverse);
  const disposed = actionsFor(view({ deductedAmount: '10.00' }), 'OWNER');
  assert.equal(disposed.collect, false);
  assert.equal(disposed.collectionBlockedByHistory, true);
});

test('receipts exist only for collections and refunds made through Nook', () => {
  assert.equal(receiptKind(entry()), 'receipt');
  assert.equal(receiptKind(entry({ type: 'REFUND' })), 'acknowledgement');
  assert.equal(receiptKind(entry({ type: 'DEDUCTION' })), null);
  assert.equal(receiptKind(entry({ openingEffectiveDate: '2026-01-01' })), null);
  assert.equal(receiptKind(entry({ reversesTransactionId: 'z' })), null);
});

test('amounts are exact and impossible reversals are refused', () => {
  assert.equal(money(30n), '0.30');
  assert.equal(optionalAmount(''), 0n);
  assert.equal(optionalAmount('1.234'), null);
  const totals = { collectedAmount: '100.00', deductedAmount: '40.00', refundedAmount: '0.00' };
  assert.equal(reversalImpact(totals, entry()), null);
  assert.deepEqual(reversalImpact(totals, entry({ type: 'DEDUCTION', amount: '40.00' })), {
    heldBefore: '60.00',
    heldAfter: '100.00',
  });
});
