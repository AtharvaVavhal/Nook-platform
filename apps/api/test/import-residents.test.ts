import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  COLUMNS,
  balancesOutsideNook,
  toCsv,
  bedKey,
  checkAgainstHostel,
  commitRows,
  nameKey,
  normalizeIndianMobile,
  parseCsv,
  planId,
  summarize,
  validateFile,
  type Existing,
  type Journal,
} from '../src/onboarding/import-residents.js';

const TODAY = '2026-12-02';
const base: Record<string, string> = {
  first_name: 'Asha',
  last_name: 'Synthetic',
  phone: '9800000001',
  property_code: 'MAIN',
  room: '101',
  bed: 'A',
  monthly_rent: '6500',
  admission_date: '2026-09-05',
  booking_end_date: '2027-06-30',
  opening_balance: '0',
};
const csv = (...rows: Record<string, string>[]) =>
  [
    COLUMNS.join(','),
    ...rows.map((row) => COLUMNS.map((c) => ({ ...base, ...row })[c] ?? '').join(',')),
  ].join('\n');
const fieldsOf = (text: string) => validateFile(text, TODAY).problems.map((p) => p.field);
const existing = (over: Partial<Existing> = {}): Existing => ({
  beds: new Map([
    [bedKey('MAIN', '101', 'A'), 'bed-a'],
    [bedKey('MAIN', '101', 'B'), 'bed-b'],
  ]),
  free: new Map([['2026-09-05|2027-06-30', new Set(['bed-a', 'bed-b'])]]),
  phones: new Set(),
  names: new Set(),
  ...over,
});
const two = () => validateFile(csv({}, { phone: '9800000002', bed: 'B' }), TODAY).rows;

test('CSV parsing handles BOM, quotes, commas, doubled quotes and CRLF', () => {
  assert.deepEqual(parseCsv('﻿a,b\r\n"x, y","say ""hi"""\r\n'), [
    ['a', 'b'],
    ['x, y', 'say "hi"'],
  ]);
  assert.throws(() => parseCsv('a\n"open'), /quoted/);
});

test('phone spellings normalise to one form and other numbers are refused', () => {
  for (const v of ['9800000001', '09800000001', '+91 98000-00001', '919800000001'])
    assert.equal(normalizeIndianMobile(v), '+919800000001');
  assert.equal(normalizeIndianMobile('12345'), null);
});

test('a valid row passes and check-in defaults to the admission date', () => {
  const { rows, problems } = validateFile(csv({}), TODAY);
  assert.deepEqual(problems, []);
  assert.equal(rows[0]!.checkInDate, '2026-09-05');
});

test('missing or unknown columns stop the file', () => {
  assert.ok(fieldsOf('first_name,surprise\nA,B').includes('surprise'));
  assert.ok(fieldsOf('first_name\nA').includes('opening_balance'));
  assert.deepEqual(fieldsOf(COLUMNS.join(',')), ['file']);
});

test('each bad value is reported against its own column', () => {
  const cases: [Record<string, string>, string][] = [
    [{ first_name: '' }, 'first_name'],
    [{ opening_balance: '' }, 'opening_balance'],
    [{ opening_balance: '-5' }, 'opening_balance'],
    [{ deposit_held: '5,000' }, 'row'],
    [{ monthly_rent: '0' }, 'monthly_rent'],
    [{ phone: '123' }, 'phone'],
    [{ admission_date: '2026-02-30' }, 'admission_date'],
    [{ check_in_date: '2026-09-01' }, 'check_in_date'],
    [{ admission_date: '2027-01-01' }, 'check_in_date'],
    [{ booking_end_date: '2026-11-30' }, 'booking_end_date'],
    [{ notes: '=HYPERLINK(1)' }, 'notes'],
  ];
  for (const [row, field] of cases)
    assert.ok(fieldsOf(csv(row)).includes(field), `${field}: ${JSON.stringify(row)}`);
});

test('duplicate phone, bed and external reference inside the file are refused', () => {
  const fields = fieldsOf(
    csv({ external_ref: 'H1' }, { external_ref: 'h1', phone: '+91 9800000001' }),
  );
  assert.deepEqual(fields.sort(), ['bed', 'external_ref', 'phone']);
});

test('hostel checks: unknown bed, taken bed, existing phone, same-name warning', () => {
  const rows = two();
  const check = (over: Partial<Existing>) => checkAgainstHostel(rows, existing(over), new Map());
  assert.deepEqual(check({}).problems, []);
  assert.equal(check({ beds: new Map() }).problems.length, 2);
  assert.equal(check({ free: new Map() }).problems.length, 2);
  assert.equal(check({ phones: new Set(['+919800000001']) }).problems[0]!.field, 'phone');
  assert.equal(check({ names: new Set([nameKey('asha', 'SYNTHETIC')]) }).warnings.length, 2);
});

test('totals are exact and the plan changes with file, server or organisation', () => {
  const { rows } = validateFile(
    csv({ opening_balance: '0.1' }, { opening_balance: '0.2', phone: '9800000002', bed: 'B' }),
    TODAY,
  );
  assert.equal(summarize(rows).openingBalanceTotal, '0.30');
  const id = planId('file', 'api', 'org');
  for (const other of [
    ['file2', 'api', 'org'],
    ['file', 'api2', 'org'],
    ['file', 'api', 'org2'],
  ])
    assert.notEqual(planId(other[0]!, other[1]!, other[2]!), id);
});

test('a failure stops the run, and a re-run resumes without repeating any write', async () => {
  const rows = two();
  const journal: Journal = new Map();
  const calls: string[] = [];
  let failOnce = true;
  const call = async (method: string, path: string) => {
    if (path === '/admissions' && calls.includes('POST /admissions') && failOnce) {
      failOnce = false;
      throw new Error('boom');
    }
    calls.push(`${method} ${path}`);
    return { id: `id-${calls.length}` };
  };
  const first = await commitRows(rows, existing().beds, call, journal, () => {});
  assert.deepEqual(first, { imported: 1, skipped: 0, failed: { line: 3, message: 'boom' } });
  // the half-written row is not re-checked as a duplicate of itself
  assert.deepEqual(checkAgainstHostel(rows, existing({ free: new Map() }), journal).problems, []);
  const second = await commitRows(rows, existing().beds, call, journal, () => {});
  assert.deepEqual(second, { imported: 1, skipped: 1, failed: null });
  assert.equal(calls.filter((c) => c === 'POST /residents').length, 2);
  assert.equal(calls.filter((c) => c === 'POST /bookings').length, 2);
  assert.equal(calls.filter((c) => c === 'POST /check-ins').length, 2);
  assert.ok(!calls.some((c) => /finance|deposit|payment/.test(c)));
});

test('report CSV is escaped and cannot be executed by a spreadsheet', () => {
  const text = toCsv([['a "b", c', '=1+1', '-2', '+919800000001']]);
  assert.deepEqual(parseCsv(text), [['a "b", c', "'=1+1", "'-2", '+919800000001']]);
});

test('every resident with money outside Nook is listed with the amounts', () => {
  const { rows } = validateFile(
    csv(
      { opening_balance: '1500' },
      { phone: '9800000002', bed: 'B', deposit_held: '5000' },
      { phone: '9800000003', bed: 'C' },
    ),
    TODAY,
  );
  const listed = balancesOutsideNook(rows).slice(1);
  assert.deepEqual(
    listed.map((r) => [r[0], r[6], r[7]]),
    [
      ['2', '1500', '0'],
      ['3', '0', '5000'],
    ],
  );
});
