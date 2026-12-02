import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { test } from 'node:test';
import { tolerateIdleConnectionLoss } from '../src/database/database.service.js';

test('a dropped idle health-check connection is handled, not thrown at the process', () => {
  const pool = new EventEmitter();
  // Without a listener, emit('error') throws: that is the crash this guards against.
  assert.throws(() => pool.emit('error', new Error('terminating connection')));
  tolerateIdleConnectionLoss(pool as never);
  assert.doesNotThrow(() => pool.emit('error', new Error('terminating connection')));
});
