import assert from 'node:assert/strict';
import test from 'node:test';
import type {
  AgreementSummary,
  PhotoStatus,
  RentSummary,
  ResidentDeposit,
  ResidentDepositList,
} from '../api/types.js';
import {
  assessHome,
  invoicesVerifiedPaid,
  isOverdue,
  rentBadge,
  type HomeInputs,
  type Load,
} from './homeStatus.js';

const ready = <T>(data: T): Load<T> => ({ status: 'ready', data });
const rent = (over: Partial<RentSummary> = {}): RentSummary => ({
  totalInvoiced: '25500.00',
  totalPaid: '25500.00',
  outstanding: '0.00',
  overdue: '0.00',
  nextDueDate: null,
  status: 'PAID_UP',
  invoiceCount: 3,
  ...over,
});
const deposit = (over: Partial<ResidentDeposit> = {}): ResidentDeposit => ({
  id: 'd1',
  bookingId: 'b1',
  hostelName: 'Example Hostel Co',
  startDate: '2026-06-01',
  endDate: null,
  requiredAmount: '17000.00',
  collectedAmount: '17000.00',
  outstandingCollection: '0.00',
  heldBalance: '17000.00',
  deductedAmount: '0.00',
  refundedAmount: '0.00',
  settlementStatus: 'HELD',
  refundPayable: null,
  ledgerConsistent: true,
  transactions: [],
  ...over,
});
const agreement = (status: AgreementSummary['status']): AgreementSummary => ({
  id: 'a1',
  agreementNo: 1,
  status,
  title: 'Hostel stay agreement',
  issuedAt: '2026-12-09T05:00:00.000Z',
  acceptedAt: null,
  supersededAt: null,
  current: true,
});
const photo = (over: Partial<PhotoStatus> = {}): PhotoStatus => ({
  policy: 'OPTIONAL',
  status: 'NOT_REQUIRED',
  present: false,
  updatedAt: null,
  minor: false,
  guardianConsentRecorded: false,
  replaceLocked: false,
  ...over,
});
/** Everything confirmed and clear: the only state in which the green message is allowed. */
const clean = (): HomeInputs => ({
  rent: ready(rent()),
  deposits: ready<ResidentDepositList>({ items: [deposit()] }),
  agreements: ready([agreement('ACCEPTED')]),
  photo: ready(photo()),
});
const withInput = (over: Partial<HomeInputs>): HomeInputs => ({ ...clean(), ...over });

test('the green message is allowed only when everything is confirmed clear', () => {
  const a = assessHome(clean());
  assert.equal(a.clear, true);
  assert.deepEqual(a.reasons, []);
  assert.deepEqual(a.actions, []);
});

test('a zero invoice balance with historical dues is never clear, and the historical amount is not an invoice figure', () => {
  const a = assessHome(
    withInput({
      rent: ready(
        rent({
          historicalOutstanding: '12000.00',
          historicalOutstandingAsOf: '2026-11-30',
          historicalOutstandingScope: 'EXTERNAL_LEDGER',
        }),
      ),
    }),
  );
  assert.equal(a.clear, false);
  assert.equal(a.historical, true);
  assert.ok(a.reasons.includes('HISTORICAL_DUES'));
  // the invoice balance stays zero: historical rent never turns it into "owing"
  assert.equal(a.owing, false);
  assert.equal(a.overdue, false);
});

test('a recorded historical amount that is zero does not block; one that cannot be read does', () => {
  assert.equal(
    assessHome(withInput({ rent: ready(rent({ historicalOutstanding: '0.00' })) })).clear,
    true,
  );
  assert.equal(
    assessHome(withInput({ rent: ready(rent({ historicalOutstanding: 'n/a' })) })).clear,
    false,
  );
  assert.equal(
    assessHome(withInput({ rent: ready(rent({ historicalOutstanding: '' })) })).clear,
    false,
  );
});

test('inconsistent outstanding and overdue responses are never clear', () => {
  const cases: Array<Partial<RentSummary>> = [
    { outstanding: '0.00', overdue: '500.00' }, // overdue with nothing outstanding
    { outstanding: '500.00', overdue: '0.00', status: 'PAID_UP' }, // a balance labelled paid up
    { outstanding: '0.00', overdue: '0.00', status: 'OVERDUE' }, // zeros labelled overdue
    { outstanding: '0.00', overdue: '0.00', status: 'DUE' },
    { outstanding: '0.00', overdue: '0.00', status: 'SOMETHING_NEW' },
    { outstanding: '0.00', overdue: '0.00', status: 'NO_INVOICES' },
  ];
  for (const over of cases) {
    const a = assessHome(withInput({ rent: ready(rent(over)) }));
    assert.equal(a.clear, false, JSON.stringify(over));
  }
  assert.ok(
    assessHome(
      withInput({ rent: ready(rent({ outstanding: '0.00', overdue: '500.00' })) }),
    ).reasons.includes('RENT_INCONSISTENT'),
  );
});

test('unknown never becomes zero: null, missing, unreadable or failed figures are never clear', () => {
  const unknowns: Array<Partial<RentSummary>> = [
    { outstanding: null },
    { overdue: null },
    { outstanding: null, overdue: null },
    { outstanding: 'abc' },
    { overdue: '' },
    { outstanding: '0.00', overdue: undefined as unknown as null },
  ];
  for (const over of unknowns) {
    const a = assessHome(withInput({ rent: ready(rent(over)) }));
    assert.equal(a.clear, false, JSON.stringify(over));
    assert.equal(a.owing, false, 'an unknown figure is not "owing" either');
    assert.ok(a.reasons.includes('RENT_UNKNOWN'));
  }
  assert.equal(assessHome(withInput({ rent: { status: 'error' } })).clear, false);
});

test('financial setup pending is never clear', () => {
  const pending = rent({
    financialSetupPending: true,
    outstanding: null,
    overdue: null,
    totalInvoiced: null,
    totalPaid: null,
    status: 'PENDING',
    invoiceCount: 0,
  });
  assert.equal(assessHome(withInput({ rent: ready(pending) })).clear, false);
  assert.equal(
    assessHome(withInput({ deposits: ready({ items: [], financialSetupPending: true }) })).clear,
    false,
  );
});

test('a real balance is owing and overdue is reported only from a readable non-zero overdue figure', () => {
  const due = assessHome(
    withInput({ rent: ready(rent({ outstanding: '5500.00', overdue: '0.00', status: 'DUE' })) }),
  );
  assert.equal(due.owing, true);
  assert.equal(due.overdue, false);
  assert.equal(due.clear, false);
  const late = assessHome(
    withInput({
      rent: ready(rent({ outstanding: '5500.00', overdue: '5500.00', status: 'OVERDUE' })),
    }),
  );
  assert.equal(late.overdue, true);
  assert.equal(
    isOverdue(ready(rent({ outstanding: '5500.00', overdue: '5500.00', status: 'OVERDUE' }))),
    true,
  );
  assert.equal(isOverdue(ready(rent())), false);
  assert.equal(
    isOverdue(ready(rent({ overdue: null }))),
    false,
    'unknown is not overdue, and not zero',
  );
  assert.equal(isOverdue({ status: 'error' }), false);
  assert.equal(isOverdue({ status: 'loading' }), false);
});

test('deposit information must be confirmed: missing, failed, unreadable or open means never clear', () => {
  assert.equal(assessHome(withInput({ deposits: ready({ items: [] }) })).clear, false);
  assert.ok(
    assessHome(withInput({ deposits: ready({ items: [] }) })).reasons.includes('NO_DEPOSIT'),
  );
  assert.equal(assessHome(withInput({ deposits: { status: 'error' } })).clear, false);
  assert.equal(
    assessHome(withInput({ deposits: ready({ items: [deposit({ outstandingCollection: '' })] }) }))
      .clear,
    false,
  );
  for (const settlementStatus of [
    'REFUND_PENDING',
    'PARTIALLY_COLLECTED',
    'NOT_COLLECTED',
    'NEW_STATE',
  ]) {
    assert.equal(
      assessHome(withInput({ deposits: ready({ items: [deposit({ settlementStatus })] }) })).clear,
      false,
      settlementStatus,
    );
  }
  for (const settlementStatus of ['HELD', 'SETTLED', 'NOT_REQUIRED']) {
    assert.equal(
      assessHome(withInput({ deposits: ready({ items: [deposit({ settlementStatus })] }) })).clear,
      true,
      settlementStatus,
    );
  }
});

test('deposit collection outstanding is an action carrying the server figure, and blocks the green message', () => {
  const a = assessHome(
    withInput({
      deposits: ready({
        items: [
          deposit({ outstandingCollection: '3000.00', settlementStatus: 'PARTIALLY_COLLECTED' }),
        ],
      }),
    }),
  );
  assert.equal(a.clear, false);
  assert.deepEqual(a.actions, [{ kind: 'deposit', amount: '3000.00' }]);
  // two deposits with money outstanding: no single figure is invented
  const two = assessHome(
    withInput({
      deposits: ready({
        items: [
          deposit({ id: 'd1', outstandingCollection: '3000.00' }),
          deposit({ id: 'd2', outstandingCollection: '1000.00' }),
        ],
      }),
    }),
  );
  assert.deepEqual(two.actions, [{ kind: 'deposit' }]);
});

test('a waiting agreement, a required photo and guardian consent each block the green message', () => {
  const agr = assessHome(withInput({ agreements: ready([agreement('ISSUED')]) }));
  assert.equal(agr.clear, false);
  assert.deepEqual(agr.actions, [{ kind: 'agreement', agreementId: 'a1' }]);
  assert.equal(assessHome(withInput({ agreements: { status: 'error' } })).clear, false);

  const missing = assessHome(
    withInput({ photo: ready(photo({ policy: 'REQUIRED', status: 'MISSING' })) }),
  );
  assert.equal(missing.clear, false);
  assert.deepEqual(missing.actions, [{ kind: 'photo' }]);
  const guardian = assessHome(
    withInput({
      photo: ready(photo({ policy: 'REQUIRED', status: 'AWAITING_GUARDIAN_CONSENT', minor: true })),
    }),
  );
  assert.equal(guardian.clear, false);
  assert.ok(guardian.reasons.includes('PHOTO_WAITING'));
  assert.equal(assessHome(withInput({ photo: { status: 'error' } })).clear, false);
  assert.equal(
    assessHome(
      withInput({ photo: ready(photo({ policy: 'REQUIRED', status: 'PROVIDED', present: true })) }),
    ).clear,
    true,
  );
  // an optional photo that is missing is not an obligation
  assert.equal(
    assessHome(withInput({ photo: ready(photo({ policy: 'OPTIONAL', status: 'NOT_REQUIRED' })) }))
      .clear,
    true,
  );
});

test('anything still loading is never clear', () => {
  for (const key of ['rent', 'deposits', 'agreements', 'photo'] as const) {
    const a = assessHome(withInput({ [key]: { status: 'loading' } }));
    assert.equal(a.clear, false, key);
    assert.equal(a.loading, true, key);
  }
});

test('the rules never produce or consume a computed amount: figures pass through exactly as the server sent them', () => {
  const a = assessHome(
    withInput({
      deposits: ready({ items: [deposit({ outstandingCollection: '1234.50' })] }),
    }),
  );
  assert.equal(a.actions[0]?.amount, '1234.50');
});

test('the balance badge never says Paid up when an amount is unknown, unreadable or contradicted', () => {
  const label = (over: Partial<RentSummary>) => rentBadge(rent(over)).label;
  assert.equal(label({}), 'Paid up');
  for (const over of [
    { outstanding: null },
    { overdue: null },
    { outstanding: null, overdue: null },
    { outstanding: 'abc' },
    { overdue: '' },
  ] as Array<Partial<RentSummary>>) {
    const badge = rentBadge(rent(over));
    assert.equal(badge.label, 'Not available', JSON.stringify(over));
    assert.equal(badge.tone, 'neutral');
  }
  for (const over of [
    { outstanding: '500.00' }, // a balance labelled paid up
    { overdue: '500.00' }, // overdue with nothing outstanding
    { status: 'OVERDUE' }, // zeros labelled overdue
  ] as Array<Partial<RentSummary>>) {
    assert.equal(rentBadge(rent(over)).label, 'Not confirmed', JSON.stringify(over));
  }
  // a real balance keeps the server's own word
  assert.equal(
    rentBadge(rent({ outstanding: '5500.00', overdue: '5500.00', status: 'OVERDUE' })).label,
    'Overdue',
  );
});

test('with historical rent recorded, a verified zero is worded about invoices only and is not green', () => {
  const badge = rentBadge(rent({ historicalOutstanding: '12000.00' }));
  assert.equal(badge.label, 'Invoices paid');
  assert.equal(badge.tone, 'neutral');
  assert.equal(rentBadge(rent({ historicalOutstanding: '0.00' })).label, 'Paid up');
  // the historical figure never changes what is said about the balance
  assert.equal(invoicesVerifiedPaid(rent({ historicalOutstanding: '12000.00' })), true);
  assert.equal(invoicesVerifiedPaid(rent({ outstanding: null })), false);
  assert.equal(invoicesVerifiedPaid(rent({ outstanding: '1.00' })), false);
  assert.equal(invoicesVerifiedPaid(rent({ status: 'DUE' })), false);
});

test('an unverified deposit blocks reassurance and supplies no action or amount', () => {
  // `undefined` is a response without the flag at all.
  for (const flag of [false, undefined, 'true']) {
    const item = deposit({ outstandingCollection: '3000.00' });
    if (flag === undefined) delete item.ledgerConsistent;
    else item.ledgerConsistent = flag as boolean;
    const a = assessHome(withInput({ deposits: ready({ items: [item] }) }));
    assert.equal(a.clear, false);
    assert.deepEqual(a.actions, []);
    assert.deepEqual(a.reasons, ['DEPOSIT_UNDER_REVIEW']);
  }
});

test('beside an unverified deposit, a verified one still asks for collection but without a figure', () => {
  const a = assessHome(
    withInput({
      deposits: ready({
        items: [
          deposit({ id: 'd1', ledgerConsistent: false }),
          deposit({ id: 'd2', outstandingCollection: '3000.00' }),
        ],
      }),
    }),
  );
  assert.equal(a.clear, false);
  assert.deepEqual(a.actions, [{ kind: 'deposit' }]);
  assert.ok(a.reasons.includes('DEPOSIT_UNDER_REVIEW'));
});
