import assert from 'node:assert/strict';
import test from 'node:test';
import type { NoticeStatus } from '../api/types.js';
import { noticeShortcutHint } from './noticeSummary.js';

const label = (s: NoticeStatus) => `L:${s}`;
const n = (...statuses: NoticeStatus[]) => statuses.map((status) => ({ status }));

test('no notices, one open notice, and only finished notices', () => {
  assert.equal(noticeShortcutHint([], label), 'None submitted');
  assert.equal(noticeShortcutHint(n('PENDING'), label), 'L:PENDING');
  assert.equal(noticeShortcutHint(n('COMPLETED', 'WITHDRAWN'), label), 'No open notices');
  assert.equal(noticeShortcutHint(n('WITHDRAWN', 'APPROVED'), label), 'L:APPROVED');
});

test('several open notices are counted, never reduced to the first one', () => {
  assert.equal(noticeShortcutHint(n('PENDING', 'APPROVED'), label), '2 open notices');
  assert.equal(
    noticeShortcutHint(n('APPROVED', 'COMPLETED', 'INSUFFICIENT_NOTICE', 'WAIVED'), label),
    '3 open notices',
  );
});
