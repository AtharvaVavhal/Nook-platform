import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseFinanceRoute, financeLinks } from '../finance/financeRoute';
import type { Dashboard } from './dashboardApi';
import { needsAttention, summaryCards } from './dashboardSummary';

const PROPERTY = '00000000-0000-4000-8000-000000000001';

function dashboard(over: Record<string, unknown> = {}, finance: Record<string, unknown> = {}) {
  return {
    property: { id: PROPERTY, code: 'L', name: 'Lakeview' },
    month: '2026-12',
    days: 30,
    inventory: {
      beds: 10,
      occupiedBeds: 8,
      availableBeds: 2,
      bookableBeds: 1,
      outOfServiceBeds: 0,
      occupancyPercent: 80,
      anomalies: { occupiedOutOfService: 0, stayNeedsReview: 0 },
    },
    bookings: { committedBeds: 1 },
    tenants: { upcomingCheckIns: { count: 0, items: [] } },
    finance: {
      invoiceCount: 4,
      collected: '25000.00',
      outstanding: '0.00',
      overdue: { count: 0, amount: '0.00' },
      ...finance,
    },
    setupCoverage: { eligible: 10, completed: 10, pending: 0 },
    departures: { count: 0, items: [] },
    noticesToDecide: { count: 0, items: [] },
    ...over,
  } as unknown as Dashboard;
}
const card = (d: Dashboard, key: string, owner = true) =>
  summaryCards(d, owner).find((c) => c.key === key)!;
const partial = { setupCoverage: { eligible: 10, completed: 6, pending: 4 } };

test('there are always five cards', () => {
  for (const owner of [true, false])
    assert.deepEqual(
      summaryCards(dashboard(), owner).map((c) => c.key),
      ['occupancy', 'beds', 'money', 'outstanding', 'departures'],
    );
});

test('pending setup: the owner gets counts and a drill-down, a manager gets neither even if sent', () => {
  const d = dashboard(partial);
  assert.equal(card(d, 'money').value, '6 / 10');
  assert.deepEqual(card(d, 'money').target, { href: `#finance/setup/pending/${PROPERTY}` });
  const item = needsAttention(d, true).items.find((i) => i.key === 'setup')!;
  assert.equal(item.title, '6 of 10 residents are set up.');
  assert.equal(item.detail, '4 residents have pending financial setup for their current stay.');
  assert.equal(item.action, 'View 4 residents');

  const manager = JSON.stringify([summaryCards(d, false), needsAttention(d, false)]);
  assert.doesNotMatch(manager, /set up|setup|6 \/ 10/i);
});

test('one pending resident is worded in the singular', () => {
  const d = dashboard({ setupCoverage: { eligible: 1, completed: 0, pending: 1 } });
  const item = needsAttention(d, true).items[0]!;
  assert.equal(item.detail, '1 resident has pending financial setup for their current stay.');
  assert.equal(item.action, 'View 1 resident');
});

test('"All issued invoices paid" needs an issued invoice and a confirmed zero', () => {
  assert.equal(card(dashboard(), 'outstanding').detail, 'All issued invoices paid');
  assert.equal(
    card(dashboard(partial), 'outstanding').detail,
    'All issued invoices paid · partial (6/10 set up)',
  );
  const unbilled = card(dashboard({}, { invoiceCount: 0 }), 'outstanding');
  assert.equal(unbilled.value, 'No invoices yet');
  assert.doesNotMatch(JSON.stringify(unbilled), /₹|paid/);
});

test('a missing figure reads Unavailable, never zero', () => {
  const d = dashboard({}, { outstanding: undefined });
  assert.equal(card(d, 'outstanding').value, 'Unavailable');
  assert.deepEqual(needsAttention(d, true).unchecked, ['overdue invoices']);
  const old = dashboard({ departures: undefined, noticesToDecide: undefined });
  assert.equal(card(old, 'departures').value, 'Unavailable');
  assert.deepEqual(needsAttention(old, true).unchecked, ['vacating notices']);
  const noCoverage = dashboard({ setupCoverage: null });
  assert.equal(card(noCoverage, 'money').value, 'Unavailable');
  assert.match(card(noCoverage, 'outstanding').detail!, /coverage not checked/);
});

test('no access is said as such, not as unavailable or zero', () => {
  const d = dashboard({
    finance: null,
    departures: null,
    inventory: { ...dashboard().inventory, bookableBeds: null },
  });
  for (const key of ['beds', 'money', 'outstanding', 'departures'])
    assert.equal(card(d, key, false).value, 'No access', key);
});

test('overdue shows the server amounts and links to that property', () => {
  const d = dashboard({}, { outstanding: '77500.00', overdue: { count: 4, amount: '32000.50' } });
  assert.equal(card(d, 'outstanding').value, '₹77,500.00');
  assert.equal(card(d, 'outstanding').detail, '₹32,000.50 overdue');
  assert.deepEqual(card(d, 'outstanding').target, {
    href: `#finance/outstanding/${PROPERTY}`,
  });
});

test('a capped arrivals list gives only a lower bound', () => {
  const items = [{ admissionStatus: 'NONE', startDate: '2026-12-30' }];
  const d = dashboard({ tenants: { upcomingCheckIns: { count: 12, items } } });
  assert.match(needsAttention(d, true).items[0]!.title, /^At least 1 arrival/);
});

test('the pending-setup address carries the property and ignores a malformed one', () => {
  assert.deepEqual(parseFinanceRoute(financeLinks.setupPending(PROPERTY)), {
    name: 'setup',
    pending: true,
    propertyId: PROPERTY,
  });
  assert.deepEqual(parseFinanceRoute(financeLinks.setupPending()), {
    name: 'setup',
    pending: true,
  });
  assert.deepEqual(parseFinanceRoute('#finance/setup/pending/nope'), {
    name: 'setup',
    pending: true,
  });
  assert.deepEqual(parseFinanceRoute('#finance/setup'), { name: 'setup' });
});

test('the beds card names bookable, vacant, reserved and out of service separately', () => {
  const inventory = { ...dashboard().inventory, outOfServiceBeds: 3 };
  const beds = card(dashboard({ inventory }), 'beds');
  assert.equal(beds.label, 'Bookable beds');
  assert.equal(beds.value, '1');
  assert.equal(beds.detail, '2 vacant now · 1 reserved · 3 out of service');
  assert.equal(
    card(dashboard({ bookings: null }), 'beds').detail,
    '2 vacant now · 0 out of service',
  );
});

test('amounts keep full precision', () => {
  const d = dashboard({}, { outstanding: '98765432109.75', collected: '100.00' });
  assert.equal(card(d, 'outstanding').value, '₹98,76,54,32,109.75');
  assert.equal(card(d, 'money').value, '₹100.00');
});

test('a stay with an inconsistent bed history is surfaced, and a manager hears nothing of setup', () => {
  const inventory = {
    ...dashboard().inventory,
    anomalies: { occupiedOutOfService: 0, stayNeedsReview: 1 },
  };
  const d = dashboard({ inventory });
  assert.equal(needsAttention(d, true).items[0]!.title, '1 stay needs a bed history review');
  assert.match(
    needsAttention(d, true).items[0]!.detail,
    /any property.*Still counted in financial/,
  );
  assert.doesNotMatch(needsAttention(d, false).items[0]!.detail, /financial|setup/i);
  assert.equal(card(d, 'beds').detail, 'Booking blocked: a stay needs review');
});
