import assert from 'node:assert/strict';
import test from 'node:test';
import { csv } from './existing-resident-onboarding.mjs';
import { COLUMNS, applyPlan, checkRow, makePlan, readSheet } from './financial-setup-import.mjs';

const today = '2026-12-08';
const BOOKING = '11111111-1111-4111-8111-111111111111';
const RESIDENT = '22222222-2222-4222-8222-222222222222';
const filled = {
  booking_id: BOOKING,
  resident_id: RESIDENT,
  resident_name: 'Synthetic Resident',
  floor: '3',
  room: '301',
  bed: 'A',
  monthly_rent: '7000',
  deposit_required: '10000',
  deposit_held: '4000',
  opening_dues: '0',
  opening_balance_date: '07-12-2026',
  dues_reference: '',
  first_billing_month: 'Jan-27',
  rent_due_day: '',
  no_rent_collected_from_first_month: 'yes',
};
const sheet = (...rows) => csv([COLUMNS, ...rows.map((row) => COLUMNS.map((name) => row[name]))]);

function fakeApi(booking = {}, deposit = null) {
  const writes = [];
  return {
    writes,
    allowWrites: false,
    async get(path) {
      if (path.endsWith('/deposit')) return { deposit };
      return {
        residentId: RESIDENT,
        status: 'CONFIRMED',
        financialSetupPending: true,
        resident: { firstName: 'Synthetic', lastName: 'Resident' },
        bed: { label: 'A', room: { label: '301' } },
        ...booking,
      };
    },
    async write(method, path, body) {
      assert.ok(this.allowWrites, 'writes only inside apply');
      writes.push({ method, path, body });
      return { id: 'dep-1' };
    },
  };
}
const context = { api: 'http://localhost/api/v1', organizationId: 'org' };

test('blank amounts leave a resident pending and are never read as zero', () => {
  for (const name of ['monthly_rent', 'deposit_required', 'deposit_held', 'opening_dues']) {
    const result = checkRow({ ...filled, [name]: '' }, today);
    assert.equal(result.state, 'INCOMPLETE', name);
    assert.equal(result.request, undefined);
  }
  const ok = checkRow(filled, today);
  assert.equal(ok.state, 'FILLED');
  assert.equal(ok.request.billingFromMonth, '2027-01');
  assert.equal(ok.request.rentBalanceAsOf, '2026-12-07');
  assert.equal(ok.request.rentDueDay, 5);
});

test('bad values are refused', () => {
  for (const change of [
    { monthly_rent: '0' },
    { monthly_rent: '7,000' },
    { deposit_held: '10001' },
    { first_billing_month: '2026-11' },
    { first_billing_month: '2026-12' },
    { opening_balance_date: '2026-12-09' },
    { rent_due_day: '31' },
    { opening_dues: '500' },
    { no_rent_collected_from_first_month: 'NO' },
  ])
    assert.equal(
      checkRow({ ...filled, ...change }, today).state,
      'INVALID',
      JSON.stringify(change),
    );
});

test('a resident or booking listed twice stops the import', () => {
  assert.throws(() => readSheet(sheet(filled, filled)), /appears twice/);
  assert.equal(readSheet(sheet(filled)).length, 1);
});

test('a dry run writes nothing; apply records deposit then setup, never an invoice', async () => {
  const api = fakeApi();
  const plan = await makePlan(api, context, [filled], today);
  assert.equal(plan.items[0].state, 'READY');
  assert.equal(api.writes.length, 0);
  await applyPlan(api, plan);
  assert.deepEqual(
    api.writes.map((write) => `${write.method} ${write.path}`),
    [
      `PUT /bookings/${BOOKING}/deposit`,
      'POST /deposits/dep-1/opening-balance',
      `PUT /bookings/${BOOKING}/financial-setup`,
    ],
  );
  assert.equal(api.allowWrites, false);
});

test('an already recorded deposit is not added again, and a finished row is skipped', async () => {
  const recorded = {
    requiredAmount: '10000.00',
    collectedAmount: '4000.00',
    deductedAmount: '0.00',
    refundedAmount: '0.00',
    heldBalance: '4000.00',
  };
  const retry = fakeApi({}, recorded);
  await applyPlan(retry, await makePlan(retry, context, [filled], today));
  assert.deepEqual(
    retry.writes.map((write) => write.method),
    ['PUT'],
  );
  const saved = checkRow(filled, today).request;
  const done = fakeApi({ financialSetupPending: false, financialSetup: saved });
  const plan = await makePlan(done, context, [filled], today);
  assert.equal(plan.items[0].state, 'ALREADY_DONE');
  await applyPlan(done, plan);
  assert.equal(done.writes.length, 0);
});

test('any mismatch or conflict blocks the whole apply', async () => {
  for (const api of [
    fakeApi({ residentId: BOOKING }),
    fakeApi({ bed: { label: 'B', room: { label: '301' } } }),
    fakeApi({ financialSetupPending: false, financialSetup: { monthlyRent: '1.00' } }),
  ]) {
    const plan = await makePlan(api, context, [filled], today);
    await assert.rejects(applyPlan(api, plan), /Fix every/);
    assert.equal(api.writes.length, 0);
  }
});

test('after a transfer the sheet is checked against the current bed, not the booked one', async () => {
  const api = fakeApi();
  const get = api.get.bind(api);
  api.get = async (path) =>
    path.startsWith('/residents/financial-setup')
      ? { totalPages: 1, items: [{ bookingId: BOOKING, roomLabel: '302', bedLabel: 'B' }] }
      : get(path);
  const moved = { ...filled, room: '302', bed: 'B' };
  assert.equal((await makePlan(api, context, [moved], today)).items[0].state, 'READY');
  assert.equal((await makePlan(api, context, [filled], today)).items[0].state, 'MISMATCH');
});
