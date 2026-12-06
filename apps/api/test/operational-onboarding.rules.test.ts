import test from 'node:test';
import assert from 'node:assert/strict';
import { parseCreateBooking, periodContains } from '../src/booking/booking.input.js';
import { assertFinanciallyReady } from '../src/finance/financial-readiness.js';
import { bookingCoversMonth, parseBillingMonth } from '../src/finance/finance.util.js';
const body = {
  residentId: '00000000-0000-4000-8000-000000000001',
  bedId: '00000000-0000-4000-8000-000000000002',
  startDate: '2025-06-01',
  financialSetupPending: true,
};
test('operational rent and contract end remain unknown; placeholders and invalid end dates are refused', () => {
  const parsed = parseCreateBooking(body);
  assert.equal(parsed.monthlyPrice, null);
  assert.equal(parsed.endDate, null);
  assert.throws(() => parseCreateBooking({ ...body, monthlyPrice: '0' }));
  assert.throws(() => parseCreateBooking({ ...body, endDate: 'not-a-date' }));
  assert.throws(() => parseCreateBooking({ ...body, financialSetupPending: false }));
  assert.equal(periodContains(parsed.startDate, null, new Date('2035-01-01')), true);
  assert.equal(
    bookingCoversMonth(
      { startDate: parsed.startDate, endDate: null },
      parseBillingMonth('2035-01'),
    ),
    true,
  );
  const legacy = parseCreateBooking({
    ...body,
    financialSetupPending: false,
    monthlyPrice: '6500.50',
    endDate: '2027-01-01',
  });
  assert.equal(legacy.monthlyPrice, '6500.50');
});
test('pending finance and pre-cutover months fail closed; existing configured bookings keep their eligibility', () => {
  const month = new Date('2026-12-01');
  assert.throws(() => assertFinanciallyReady({ financialSetupPending: true }, month));
  assert.throws(() => assertFinanciallyReady({ billingFromMonth: new Date('2027-01-01') }, month));
  assert.doesNotThrow(() =>
    assertFinanciallyReady({ financialSetupPending: false, billingFromMonth: null }, month),
  );
  assert.doesNotThrow(() => assertFinanciallyReady({ billingFromMonth: month }, month));
});
