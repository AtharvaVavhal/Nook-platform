import assert from 'node:assert/strict';
import test from 'node:test';
import { isAdult } from '../src/registration/registration.rules.js';
import {
  AGREEMENT_PREFIX,
  SEED_CLAUSES,
  agreementKey,
  buildTerms,
  inrText,
  issueBlockers,
  normalizeName,
  parseAcceptInput,
  parseDraftInput,
  parseIssueInput,
  parseTemplateInput,
  parseWithdrawInput,
  pdfSafe,
  reviewReasons,
  sameTerms,
  templateHash,
  type TermsSource,
} from '../src/agreement/agreement.rules.js';

const TODAY = new Date('2026-12-09T00:00:00Z');
const source = (
  over: Partial<TermsSource> = {},
  booking: Partial<TermsSource['booking']> = {},
): TermsSource => ({
  organizationName: 'Nalanda Girls PG',
  resident: { firstName: 'Asha', lastName: 'Patil', dateOfBirth: new Date('2001-05-10T00:00:00Z') },
  booking: {
    status: 'CONFIRMED',
    financialSetupPending: false,
    startDate: new Date('2026-12-01T00:00:00Z'),
    endDate: null,
    bed: { label: 'B2', room: { label: '204', floor: { property: { name: 'Nalanda Girls PG' } } } },
    ...booking,
  },
  rent: { current: '8500.00', currentMonth: '2026-12', upcoming: [] },
  depositRequired: '17000.00',
  noticePeriodDays: 30,
  today: TODAY,
  ...over,
});
const codes = (s: TermsSource) => issueBlockers(s, isAdult).map((b) => b.code);

test('the agreement key lives under agreements/ and carries only opaque identifiers', () => {
  const key = agreementKey(
    '11111111-1111-4111-8111-111111111111',
    '22222222-2222-4222-8222-222222222222',
  );
  assert.equal(AGREEMENT_PREFIX, 'agreements/');
  assert.equal(
    key,
    'agreements/11111111-1111-4111-8111-111111111111/22222222-2222-4222-8222-222222222222.pdf',
  );
  assert.equal(key.startsWith('residents/'), false);
});

test('pdfSafe maps common typographic characters and refuses what a standard font cannot print', () => {
  assert.equal(pdfSafe('Rent ₹8,500 – “monthly” only', 'x'), 'Rent Rs. 8,500 - "monthly" only');
  assert.equal(pdfSafe('  a \n  b  ', 'x'), 'a b');
  assert.throws(() => pdfSafe('आशा', 'The resident name'), /cannot print/);
  assert.throws(() => pdfSafe('smile \u{1F600}', 'x'), /cannot print/);
});

test('template input: valid body, strict keys, bounds and optional retention', () => {
  const ok = parseTemplateInput({
    title: ' Stay agreement ',
    clauses: ['Be kind.', 'Pay on time.'],
    retentionMonths: null,
  });
  assert.deepEqual(ok, {
    title: 'Stay agreement',
    clauses: ['Be kind.', 'Pay on time.'],
    retentionMonths: null,
  });
  assert.equal(
    parseTemplateInput({ title: 'Agreement', clauses: ['Rule one'], retentionMonths: 36 })
      .retentionMonths,
    36,
  );
  assert.equal(
    parseTemplateInput({ title: 'Agreement', clauses: ['Rule one'] }).retentionMonths,
    null,
  );
  for (const bad of [
    null,
    [],
    { title: 'Agreement', clauses: ['Rule one'], extra: 1 },
    { title: 'ab', clauses: ['Rule one'] },
    { title: 'Agreement', clauses: [] },
    { title: 'Agreement', clauses: Array.from({ length: 41 }, () => 'Rule one') },
    { title: 'Agreement', clauses: ['ok', 7] },
    { title: 'Agreement', clauses: ['x'.repeat(1501)] },
    { title: 'Agreement', clauses: ['Rule one'], retentionMonths: 0 },
    { title: 'Agreement', clauses: ['Rule one'], retentionMonths: 1.5 },
    { title: 'Agreement', clauses: ['Rule one'], retentionMonths: 1201 },
    { title: 'Agreement', clauses: ['Rule one'], retentionMonths: '12' },
  ])
    assert.throws(() => parseTemplateInput(bad), `should refuse ${JSON.stringify(bad)}`);
});

test('the seeded draft is the existing hostel rules and passes validation', () => {
  assert.equal(SEED_CLAUSES.length, 7);
  assert.equal(
    parseTemplateInput({ title: 'Hostel stay agreement', clauses: [...SEED_CLAUSES] }).clauses
      .length,
    7,
  );
});

test('the template hash is stable and changes with any part of the wording', () => {
  const base = {
    title: 'Agreement',
    clauses: ['One', 'Two'],
    retentionMonths: null as number | null,
  };
  assert.match(templateHash(base), /^[0-9a-f]{64}$/);
  assert.equal(templateHash(base), templateHash({ ...base, clauses: [...base.clauses] }));
  for (const changed of [
    { ...base, title: 'Agreement 2' },
    { ...base, clauses: ['One', 'Three'] },
    { ...base, clauses: ['Two', 'One'] },
    { ...base, retentionMonths: 12 },
  ])
    assert.notEqual(templateHash(changed), templateHash(base));
});

test('issuing is blocked while financial setup is incomplete; an unknown amount is never zero', () => {
  assert.deepEqual(codes(source()), []);
  assert.deepEqual(codes(source({}, { financialSetupPending: true })), [
    'AGREEMENT_FINANCIAL_SETUP_INCOMPLETE',
  ]);
  // Pending setup with no amounts at all (every current resident): one clear reason, not a rent of zero.
  assert.deepEqual(
    codes(
      source(
        { rent: { current: null, currentMonth: '2026-12', upcoming: [] }, depositRequired: null },
        { financialSetupPending: true },
      ),
    ),
    ['AGREEMENT_FINANCIAL_SETUP_INCOMPLETE'],
  );
  assert.deepEqual(
    codes(source({ rent: { current: null, currentMonth: '2026-12', upcoming: [] } })),
    ['AGREEMENT_RENT_MISSING'],
  );
  assert.deepEqual(
    codes(source({ rent: { current: '0.00', currentMonth: '2026-12', upcoming: [] } })),
    ['AGREEMENT_RENT_MISSING'],
  );
  assert.deepEqual(codes(source({ depositRequired: null })), ['AGREEMENT_DEPOSIT_MISSING']);
  // A recorded deposit of zero is an amount the hostel stated; a missing record is not.
  assert.deepEqual(codes(source({ depositRequired: '0.00' })), []);
});

test('issuing is blocked for a booking that is not confirmed, an unknown age and a minor', () => {
  assert.deepEqual(codes(source({}, { status: 'CANCELLED' })), ['AGREEMENT_BOOKING_NOT_ACTIVE']);
  assert.deepEqual(
    codes(source({ resident: { firstName: 'A', lastName: 'B', dateOfBirth: null } })),
    ['AGREEMENT_RESIDENT_AGE_UNKNOWN'],
  );
  assert.deepEqual(
    codes(
      source({
        resident: { firstName: 'A', lastName: 'B', dateOfBirth: new Date('2010-01-01T00:00:00Z') },
      }),
    ),
    ['AGREEMENT_GUARDIAN_WORKFLOW_REQUIRED'],
  );
  // Exactly 18 today is an adult.
  assert.deepEqual(
    codes(
      source({
        resident: { firstName: 'A', lastName: 'B', dateOfBirth: new Date('2008-12-09T00:00:00Z') },
      }),
    ),
    [],
  );
});

test('the frozen terms carry the stay and the money as text', () => {
  const terms = buildTerms(
    source({
      rent: {
        current: '8500.00',
        currentMonth: '2026-12',
        upcoming: [{ effectiveMonth: '2027-03', amount: '9000.00' }],
      },
    }),
  );
  assert.deepEqual(terms, {
    hostelName: 'Nalanda Girls PG',
    residentName: 'Asha Patil',
    propertyName: 'Nalanda Girls PG',
    roomLabel: '204',
    bedLabel: 'B2',
    startDate: '2026-12-01',
    endDate: null,
    monthlyRent: '8500.00',
    rentFromMonth: '2026-12',
    upcomingRent: [{ effectiveMonth: '2027-03', amount: '9000.00' }],
    securityDeposit: '17000.00',
    noticePeriodDays: 30,
  });
  assert.throws(
    () => buildTerms(source({ resident: { firstName: 'आ', lastName: 'B', dateOfBirth: null } })),
    /cannot print/,
  );
});

test('Indian digit grouping', () => {
  assert.equal(inrText('0.00'), 'Rs. 0.00');
  assert.equal(inrText('850.00'), 'Rs. 850.00');
  assert.equal(inrText('8500.00'), 'Rs. 8,500.00');
  assert.equal(inrText('125000.50'), 'Rs. 1,25,000.50');
  assert.equal(inrText('12345678.00'), 'Rs. 1,23,45,678.00');
});

test('later changes only raise a review hint; they never alter the frozen terms', () => {
  const frozen = buildTerms(source());
  const same = { rent: '8500.00', upcoming: [], depositRequired: '17000.00' };
  assert.deepEqual(reviewReasons(frozen, same, false), []);
  assert.equal(reviewReasons(frozen, { ...same, rent: '9000.00' }, false).length, 1);
  assert.equal(
    reviewReasons(
      frozen,
      { ...same, upcoming: [{ effectiveMonth: '2027-03', amount: '9000.00' }] },
      false,
    ).length,
    1,
  );
  assert.equal(reviewReasons(frozen, { ...same, depositRequired: '20000.00' }, false).length, 1);
  assert.equal(reviewReasons(frozen, same, true).length, 1);
  // Unknown current amounts do not claim a change.
  assert.deepEqual(
    reviewReasons(frozen, { rent: null, upcoming: [], depositRequired: null }, false),
    [],
  );
  assert.equal(sameTerms(frozen, JSON.parse(JSON.stringify(frozen))), true);
  // PostgreSQL jsonb returns keys in a different order; that is still the same terms.
  const reordered = Object.fromEntries(Object.entries(frozen).reverse());
  assert.equal(sameTerms(frozen, reordered), true);
  assert.equal(sameTerms(frozen, { ...frozen, monthlyRent: '8501.00' }), false);
});

test('names compare ignoring case and spacing only', () => {
  assert.equal(normalizeName('  asha   PATIL '), normalizeName('Asha Patil'));
  assert.notEqual(normalizeName('Asha Patil'), normalizeName('Asha R Patil'));
});

test('request bodies are strict', () => {
  assert.deepEqual(parseAcceptInput({ typedName: '  Asha  Patil ', confirm: true }), {
    typedName: 'Asha Patil',
  });
  for (const bad of [
    null,
    {},
    { typedName: 'Asha Patil' },
    { typedName: 'Asha Patil', confirm: 'true' },
    { typedName: 'As', confirm: true },
    { typedName: 'Asha Patil', confirm: true, ip: '1.1.1.1' },
  ])
    assert.throws(() => parseAcceptInput(bad));
  const id = '11111111-1111-4111-8111-111111111111';
  assert.deepEqual(parseIssueInput({ bookingId: id }), {
    bookingId: id,
    replacesAgreementId: null,
  });
  assert.deepEqual(parseIssueInput({ bookingId: id, replacesAgreementId: id }), {
    bookingId: id,
    replacesAgreementId: id,
  });
  for (const bad of [
    {},
    { bookingId: 'x' },
    { bookingId: id, templateId: id },
    { bookingId: id, replacesAgreementId: 5 },
  ])
    assert.throws(() => parseIssueInput(bad));
  assert.deepEqual(parseWithdrawInput({ reason: ' Wrong room ' }), { reason: 'Wrong room' });
  assert.throws(() => parseWithdrawInput({ reason: 'x' }));
  assert.deepEqual(parseDraftInput({ source: 'seed' }), { source: 'seed' });
  assert.throws(() => parseDraftInput({ source: 'other' }));
});
