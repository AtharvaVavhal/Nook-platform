import assert from 'node:assert/strict';
import test from 'node:test';
import { BadRequestException } from '@nestjs/common';
import { Prisma } from '../src/generated/client.js';
import {
  assertDepositAmount,
  depositBody,
  depositKey,
  depositMoney,
  depositText,
  depositDate,
  depositMethod,
  ledgerTotals,
  totalsAfterReversal,
} from '../src/finance/deposit.rules.js';

/**
 * Pure rules for the security-deposit module: input parsing and the balance rules. No database is involved, so these say
 * nothing about locking, triggers or tenant isolation (those are proven by the integration suite).
 */

const D = (value: string) => new Prisma.Decimal(value);
const deposit = (required: string, collected = '0', deducted = '0', refunded = '0') => ({
  requiredAmount: D(required),
  collectedAmount: D(collected),
  deductedAmount: D(deducted),
  refundedAmount: D(refunded),
});
const rejects = (fn: () => unknown, pattern?: RegExp) =>
  assert.throws(fn, (error: unknown) => {
    assert.ok(error instanceof BadRequestException, 'a 400, never a 500');
    if (pattern) assert.match(error.message, pattern);
    return true;
  });

test('depositBody: only a plain object with allowed fields is accepted', () => {
  assert.deepEqual(depositBody({ amount: '10.00' }, ['amount', 'reason']), { amount: '10.00' });
  assert.deepEqual(depositBody({}, ['amount']), {});
  for (const bad of [null, undefined, 'text', 42, true, [], [{ amount: '1' }]]) {
    rejects(() => depositBody(bad, ['amount']), /must be an object/);
  }
  rejects(
    () => depositBody({ amount: '1.00', organizationId: 'x' }, ['amount']),
    /unsupported fields/,
  );
  rejects(() => depositBody({ __proto__x: 1, amount: '1.00' }, ['amount']), /unsupported fields/);
});

test('depositMoney: a decimal string, at most 2 places and 10 integer digits', () => {
  assert.equal(depositMoney('100').toFixed(2), '100.00');
  assert.equal(depositMoney('100.5').toFixed(2), '100.50');
  assert.equal(depositMoney(' 0.01 ').toFixed(2), '0.01');
  assert.equal(depositMoney('9999999999.99').toFixed(2), '9999999999.99');
  for (const bad of [
    '',
    ' ',
    'abc',
    '1.234',
    '1,000.00',
    '-5',
    '+5',
    '1e3',
    '.5',
    '5.',
    '0x10',
    '12345678901',
    'NaN',
    'Infinity',
  ]) {
    rejects(() => depositMoney(bad), /decimal string/);
  }
  for (const notText of [100, 1.5, null, undefined, {}, [], true]) {
    rejects(() => depositMoney(notText), /decimal string/);
  }
});

test('depositMoney: zero is refused for a transaction and allowed only where the caller says so', () => {
  rejects(() => depositMoney('0'), /must be positive/);
  rejects(() => depositMoney('0.00'), /must be positive/);
  assert.equal(depositMoney('0', true).toFixed(2), '0.00');
  assert.equal(depositMoney('0.00', true).toFixed(2), '0.00');
  // A negative sign never reaches the numeric comparison: the format rule refuses it first.
  rejects(() => depositMoney('-0.01', true), /decimal string/);
});

test('depositText: reason is 3-500 characters when required, reference 1-200 when given', () => {
  assert.equal(depositText('  Damaged window  ', true, 500), 'Damaged window');
  assert.equal(depositText('abc', true, 500), 'abc');
  assert.equal(depositText('x'.repeat(500), true, 500)?.length, 500);
  rejects(() => depositText('ab', true, 500), /3–500/);
  rejects(() => depositText('x'.repeat(501), true, 500), /3–500/);
  rejects(() => depositText('   ', true, 500), /3–500/);
  for (const empty of [undefined, null, ''])
    rejects(() => depositText(empty, true, 500), /reason is required/);

  assert.equal(depositText('R', false, 200), 'R');
  assert.equal(depositText('x'.repeat(200), false, 200)?.length, 200);
  rejects(() => depositText('x'.repeat(201), false, 200), /1–200/);
});

test('depositText: optional text may be absent or blank, and non-strings are refused', () => {
  for (const empty of [undefined, null, '', '   '])
    assert.equal(depositText(empty, false, 200), null);
  assert.equal(depositText(undefined, false, 500), null);
  for (const bad of [12, true, {}, [], ['a']])
    rejects(() => depositText(bad, false, 200), /must be text/);
  for (const bad of [12, {}]) rejects(() => depositText(bad, true, 500), /must be text/);
});

test('depositKey: 8-128 characters from the supported alphabet', () => {
  for (const ok of ['abcdefgh', 'collect-2026.11:30_a', 'A'.repeat(128), '12345678'])
    assert.equal(depositKey(ok), ok);
  for (const bad of [
    '',
    'short',
    'a'.repeat(7),
    'a'.repeat(129),
    'has space1',
    'new\nline12',
    'semi;colon1',
    'ünïcode12',
    ' leading1',
  ]) {
    rejects(() => depositKey(bad), /Idempotency-Key is required/);
  }
  for (const missing of [undefined, null, 12345678, {}, ['abcdefgh']]) {
    rejects(() => depositKey(missing), /Idempotency-Key is required/);
  }
});

test('assertDepositAmount COLLECTION: up to the outstanding requirement, exactly to the cent', () => {
  assert.doesNotThrow(() => assertDepositAmount('COLLECTION', D('1000.00'), deposit('1000.00')));
  assert.doesNotThrow(() => assertDepositAmount('COLLECTION', D('300.00'), deposit('1000.00')));
  assert.doesNotThrow(() =>
    assertDepositAmount('COLLECTION', D('700.00'), deposit('1000.00', '300.00')),
  );
  rejects(
    () => assertDepositAmount('COLLECTION', D('1000.01'), deposit('1000.00')),
    /exceeds the outstanding/,
  );
  rejects(
    () => assertDepositAmount('COLLECTION', D('700.01'), deposit('1000.00', '300.00')),
    /exceeds the outstanding/,
  );
  rejects(
    () => assertDepositAmount('COLLECTION', D('0.01'), deposit('1000.00', '1000.00')),
    /exceeds the outstanding/,
  );
  rejects(
    () => assertDepositAmount('COLLECTION', D('1.00'), deposit('0.00')),
    /exceeds the outstanding/,
  );
});

test('assertDepositAmount COLLECTION: never after a deduction or a refund', () => {
  rejects(
    () => assertDepositAmount('COLLECTION', D('1.00'), deposit('1000.00', '500.00', '0.01')),
    /Recollection/,
  );
  rejects(
    () => assertDepositAmount('COLLECTION', D('1.00'), deposit('1000.00', '500.00', '0', '0.01')),
    /Recollection/,
  );
  rejects(
    () =>
      assertDepositAmount(
        'COLLECTION',
        D('1.00'),
        deposit('1000.00', '500.00', '100.00', '100.00'),
      ),
    /Recollection/,
  );
});

test('assertDepositAmount DEDUCTION and REFUND: only from what is still held', () => {
  for (const type of ['DEDUCTION', 'REFUND'] as const) {
    assert.doesNotThrow(() =>
      assertDepositAmount(type, D('1000.00'), deposit('1000.00', '1000.00')),
    );
    assert.doesNotThrow(() => assertDepositAmount(type, D('0.01'), deposit('1000.00', '1000.00')));
    assert.doesNotThrow(() =>
      assertDepositAmount(type, D('300.00'), deposit('1000.00', '500.00', '200.00')),
    );
    rejects(
      () => assertDepositAmount(type, D('1000.01'), deposit('1000.00', '1000.00')),
      /remaining held/,
    );
    rejects(
      () => assertDepositAmount(type, D('0.01'), deposit('1000.00', '0.00')),
      /remaining held/,
    );
    rejects(
      () => assertDepositAmount(type, D('300.01'), deposit('1000.00', '500.00', '200.00')),
      /remaining held/,
    );
    rejects(
      () => assertDepositAmount(type, D('0.01'), deposit('1000.00', '500.00', '200.00', '300.00')),
      /remaining held/,
    );
  }
});

test('assertDepositAmount: held balance counts deductions and refunds together, so they cannot double-spend', () => {
  // 1000 held: a 600 deduction leaves 400, so a 600 refund must fail while a 400 refund succeeds.
  const afterDeduction = deposit('1000.00', '1000.00', '600.00');
  rejects(() => assertDepositAmount('REFUND', D('600.00'), afterDeduction), /remaining held/);
  assert.doesNotThrow(() => assertDepositAmount('REFUND', D('400.00'), afterDeduction));
  const afterRefund = deposit('1000.00', '1000.00', '0', '600.00');
  rejects(() => assertDepositAmount('DEDUCTION', D('600.00'), afterRefund), /remaining held/);
  assert.doesNotThrow(() => assertDepositAmount('DEDUCTION', D('400.00'), afterRefund));
});

test('assertDepositAmount: decimal arithmetic is exact, with no floating-point drift', () => {
  // 0.1 + 0.2 style sums must compare exactly: 3 x 0.10 collected leaves exactly 0.30 to refund.
  const held = deposit('1.00', '0.30');
  assert.doesNotThrow(() => assertDepositAmount('REFUND', D('0.30'), held));
  rejects(() => assertDepositAmount('REFUND', D('0.31'), held), /remaining held/);
});

test('dates and methods: strict, and never in the future by the India calendar', () => {
  const now = new Date('2026-03-31T20:00:00Z'); // already 1 April in India
  assert.equal(depositDate('2026-04-01', 'd', now)?.toISOString().slice(0, 10), '2026-04-01');
  assert.equal(depositDate('', 'd', now), null);
  for (const bad of ['2026-04-02', '2026-02-30', '01-04-2026', 5])
    assert.throws(() => depositDate(bad, 'd', now));
  assert.equal(depositMethod('OTHER'), 'OTHER');
  assert.throws(() => depositMethod('CARD'));
  assert.throws(() => depositMethod(undefined));
});

test('ledger totals: reversals subtract exactly, and impossible reversals are refused', () => {
  const d = (v: string) => new Prisma.Decimal(v);
  const totals = ledgerTotals([
    { type: 'COLLECTION', amount: d('0.10') },
    { type: 'COLLECTION', amount: d('0.20') },
    { type: 'DEDUCTION', amount: d('0.25') },
    { type: 'COLLECTION', amount: d('0.10'), reversesTransactionId: 'x' },
  ]);
  assert.equal(totals.collectedAmount.toFixed(2), '0.20');
  assert.throws(() => totalsAfterReversal(totals, { type: 'COLLECTION', amount: d('0.20') }));
  assert.equal(
    totalsAfterReversal(totals, { type: 'DEDUCTION', amount: d('0.25') }).deductedAmount.toFixed(2),
    '0.00',
  );
});
