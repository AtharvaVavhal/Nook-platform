import assert from 'node:assert/strict';
import test from 'node:test';
import type { Invoice, Payment } from '../api/types.js';
import { mergeActivity } from './activity.js';

const payment = (id: string, paidAt: string): Payment =>
  ({
    id,
    paidAt,
    amount: '100.00',
    receiptNumber: id,
    method: 'CASH',
    reference: null,
    status: 'COMPLETED',
    invoice: { id: 'i', number: 'N' },
  }) as Payment;
const invoice = (id: string, issuedAt: string | null, dueDate: string): Invoice =>
  ({
    id,
    issuedAt,
    dueDate,
    totalAmount: '100.00',
    outstandingAmount: '0.00',
    paidAmount: '100.00',
    status: 'PAID',
    number: id,
    periodStart: '2026-10-01',
    periodEnd: '2026-10-31',
  }) as Invoice;

test('recent activity is exactly four items, newest first, mixing payments and invoices', () => {
  const merged = mergeActivity(
    [
      payment('p1', '2026-12-08T10:00:00.000Z'),
      payment('p2', '2026-11-04T10:00:00.000Z'),
      payment('p3', '2026-10-03T10:00:00.000Z'),
    ],
    [
      invoice('i1', '2026-12-01T04:00:00.000Z', '2026-12-05'),
      invoice('i2', '2026-11-01T04:00:00.000Z', '2026-11-05'),
      invoice('i3', '2026-10-01T04:00:00.000Z', '2026-10-05'),
    ],
    4,
  );
  assert.deepEqual(
    merged.map((a) => a.item.id),
    ['p1', 'i1', 'p2', 'i2'],
  );
});

test('an invoice with no issue date falls back to its due date, and an item with no date sorts last rather than disappearing', () => {
  const merged = mergeActivity(
    [],
    [
      invoice('a', null, '2026-12-05'),
      invoice('b', '2026-11-01T04:00:00.000Z', '2026-11-05'),
      invoice('c', null, ''),
    ],
    4,
  );
  assert.deepEqual(
    merged.map((a) => a.item.id),
    ['a', 'b', 'c'],
  );
});

test('fewer than four items are all shown, and nothing is changed or added up', () => {
  const p = payment('p1', '2026-12-08T10:00:00.000Z');
  const merged = mergeActivity([p], [], 4);
  assert.equal(merged.length, 1);
  assert.equal(merged[0]?.item, p, 'the very same server object, untouched');
});
