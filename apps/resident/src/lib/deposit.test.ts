import assert from 'node:assert/strict';
import test from 'node:test';
import { isDepositList, isVerified } from './deposit.js';

test('a deposit is verified only when the server says so with a real true', () => {
  assert.equal(isVerified({ ledgerConsistent: true }), true);
  for (const value of [false, undefined, null, 'true', 'false', 1, 0, {}, []])
    assert.equal(
      isVerified({ ledgerConsistent: value as unknown as boolean }),
      false,
      JSON.stringify(value),
    );
  assert.equal(isVerified({}), false);
});

test('a deposit answer without the expected shape is rejected', () => {
  assert.equal(isDepositList({ items: [] }), true);
  assert.equal(isDepositList({ items: [{ transactions: [] }] }), true);
  for (const value of [
    null,
    undefined,
    'text',
    [],
    {},
    { items: null },
    { items: {} },
    { items: [null] },
    { items: [{}] },
    { items: [{ transactions: null }] },
    { items: [{ transactions: [null] }] },
  ])
    assert.equal(isDepositList(value), false, JSON.stringify(value));
});
