import assert from 'node:assert/strict';
import test from 'node:test';
import { HOME_REFRESH_AFTER_MS, shouldRefresh } from './refreshPolicy.js';

test('refresh only when nothing has loaded or the last load is older than the limit', () => {
  assert.equal(shouldRefresh(1000, null), true);
  assert.equal(shouldRefresh(1000 + 5_000, 1000), false);
  assert.equal(shouldRefresh(1000 + HOME_REFRESH_AFTER_MS, 1000), false);
  assert.equal(shouldRefresh(1000 + HOME_REFRESH_AFTER_MS + 1, 1000), true);
  assert.equal(shouldRefresh(500, 1000), true, 'a clock that moved back is not trusted');
});
