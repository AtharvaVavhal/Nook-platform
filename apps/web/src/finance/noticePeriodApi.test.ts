import assert from 'node:assert/strict';
import test from 'node:test';
import { formatDateOnly } from './noticePeriodApi';

test('notice dates: timestamp dates follow the India midnight boundary; date-only values stay unchanged', () => {
  assert.equal(formatDateOnly('2026-12-04T18:29:59.999Z'), '2026-12-04');
  assert.equal(formatDateOnly('2026-12-04T18:30:00.000Z'), '2026-12-05');
  assert.equal(formatDateOnly('2026-12-05T00:00:00+05:30'), '2026-12-05');
  assert.equal(formatDateOnly('2026-12-05'), '2026-12-05');
  assert.equal(formatDateOnly(null), '—');
});
