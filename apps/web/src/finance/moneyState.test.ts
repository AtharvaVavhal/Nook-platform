import assert from 'node:assert/strict';
import test from 'node:test';
import { financeLinks, parseFinanceRoute } from './financeRoute';
import { moneyState, setupCoverageFor } from './moneyState';

const cover = (completed: number, pending: number) => ({
  eligible: completed + pending,
  completed,
  pending,
});
const facts = (
  invoiceCount: number | undefined,
  outstanding: string | undefined,
  overdue: string | undefined,
  coverage: ReturnType<typeof cover> | null = null,
) => moneyState({ invoiceCount, outstanding, overdue, coverage });

test('nothing billed is never read as paid', () => {
  assert.equal(facts(0, '0.00', '0.00', cover(0, 5)), 'setup-pending');
  assert.equal(facts(0, '0.00', '0.00', cover(3, 2)), 'no-invoices');
  assert.equal(facts(0, '0.00', '0.00', cover(5, 0)), 'no-invoices');
  assert.equal(facts(0, '0.00', '0.00', cover(0, 0)), 'no-invoices');
  // Without coverage (a manager) no setup status is inferred.
  assert.equal(facts(0, '0.00', '0.00', null), 'no-invoices');
});

test('billed money is paid, outstanding or overdue', () => {
  assert.equal(facts(3, '0.00', '0.00'), 'paid');
  assert.equal(facts(3, '10.00', '0.00'), 'outstanding');
  assert.equal(facts(3, '10.00', '0.01'), 'overdue');
  // Invoices raised before setup was reopened are still shown.
  assert.equal(facts(1, '10.00', '0.00', cover(0, 4)), 'outstanding');
});

test('a missing or malformed value is unavailable, not zero', () => {
  assert.equal(facts(undefined, '0.00', '0.00'), 'unavailable');
  assert.equal(facts(2, undefined, '0.00'), 'unavailable');
  assert.equal(facts(2, '0.00', undefined), 'unavailable');
  assert.equal(facts(2, '', ''), 'unavailable');
});

test('setup coverage is owner-only, and a missing value is flagged to the owner alone', () => {
  assert.deepEqual(setupCoverageFor(true, cover(1, 1)), { coverage: cover(1, 1), unknown: false });
  assert.deepEqual(setupCoverageFor(false, cover(1, 1)), { coverage: null, unknown: false });
  assert.deepEqual(setupCoverageFor(true, undefined), { coverage: null, unknown: true });
  assert.deepEqual(setupCoverageFor(false, undefined), { coverage: null, unknown: false });
});

test('the outstanding list keeps its property in the address', () => {
  const id = '11111111-1111-4111-8111-111111111111';
  assert.deepEqual(parseFinanceRoute(financeLinks.propertyOutstanding(id)), {
    name: 'outstanding',
    propertyId: id,
  });
  assert.deepEqual(parseFinanceRoute('#finance/outstanding'), { name: 'outstanding' });
  assert.deepEqual(parseFinanceRoute('#finance/outstanding/nope'), { name: 'outstanding' });
});
