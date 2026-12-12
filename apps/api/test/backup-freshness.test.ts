import assert from 'node:assert/strict';
import test from 'node:test';
import {
  assessFreshness,
  coversSlot,
  dueSlot,
  nextSlot,
  slotAtOrBefore,
  type RunFacts,
} from '../src/backup-reporting/backup-freshness.js';

const at = (text: string) => new Date(text);
const run = (
  status: RunFacts['status'],
  startedAt: string,
  trigger: RunFacts['trigger'] = null,
  completedAt: string | null = null,
): RunFacts => ({
  status,
  trigger,
  startedAt: at(startedAt),
  completedAt: completedAt ? at(completedAt) : status === 'RUNNING' ? null : at(startedAt),
});

test('scheduled times: the most recent, the next, and the one a backup is due for after the grace period', () => {
  const now = at('2026-12-12T21:00:00Z');
  assert.equal(slotAtOrBefore('DATABASE', now).toISOString(), '2026-12-12T20:30:00.000Z');
  assert.equal(nextSlot('DATABASE', now).toISOString(), '2026-12-13T20:30:00.000Z');
  assert.equal(slotAtOrBefore('OBJECT_STORAGE', now).toISOString(), '2026-12-12T21:00:00.000Z');
  assert.equal(
    slotAtOrBefore('DATABASE', at('2026-12-12T20:29:59Z')).toISOString(),
    '2026-12-11T20:30:00.000Z',
  );
  // 30 minutes after 20:30 is still inside the grace period, so the earlier slot is the one that is due.
  assert.equal(
    dueSlot('DATABASE', at('2026-12-12T21:00:00Z')).toISOString(),
    '2026-12-11T20:30:00.000Z',
  );
  assert.equal(
    dueSlot('DATABASE', at('2026-12-12T21:31:00Z')).toISOString(),
    '2026-12-12T20:30:00.000Z',
  );
});

test('nothing reported is Not reported, never healthy', () => {
  assert.equal(assessFreshness('DATABASE', [], at('2026-12-12T10:00:00Z')), 'NEVER_REPORTED');
});

test('a successful scheduled run makes the backup current, and it stays current through the next grace period', () => {
  const ok = run('SUCCESS', '2026-12-11T20:30:02Z', 'SCHEDULED');
  assert.equal(assessFreshness('DATABASE', [ok], at('2026-12-12T10:00:00Z')), 'CURRENT');
  assert.equal(
    assessFreshness('DATABASE', [ok], at('2026-12-12T20:50:00Z')),
    'CURRENT',
    'the new slot has not become overdue yet',
  );
  assert.equal(
    assessFreshness('DATABASE', [ok], at('2026-12-12T21:45:00Z')),
    'OVERDUE',
    'the grace period ended with no run',
  );
});

test('a manual backup never proves a scheduled one happened', () => {
  const slot = at('2026-12-11T20:30:00Z');
  const manual = run('SUCCESS', '2026-12-11T20:35:00Z', 'MANUAL');
  assert.equal(coversSlot(manual, slot), false);
  assert.equal(assessFreshness('DATABASE', [manual], at('2026-12-12T10:00:00Z')), 'OVERDUE');
});

test('an unmarked run counts as the scheduled one only inside its own window, never when it is hours late', () => {
  const slot = at('2026-12-11T20:30:00Z');
  assert.equal(coversSlot(run('SUCCESS', '2026-12-11T20:30:00Z'), slot), true);
  assert.equal(
    coversSlot(run('SUCCESS', '2026-12-11T20:20:00Z'), slot),
    true,
    'a little early is fine',
  );
  assert.equal(
    coversSlot(run('SUCCESS', '2026-12-11T22:00:00Z'), slot),
    false,
    'a run long after the slot is not that slot',
  );
  assert.equal(coversSlot(run('SUCCESS', '2026-12-11T19:00:00Z'), slot), false);
  assert.equal(coversSlot(run('FAILED', '2026-12-11T20:30:00Z'), slot), false);
  assert.equal(
    assessFreshness(
      'DATABASE',
      [run('SUCCESS', '2026-12-11T22:30:00Z')],
      at('2026-12-12T10:00:00Z'),
    ),
    'OVERDUE',
  );
});

test('a failed latest run is Failed even when an older backup exists; the older success does not hide it', () => {
  const runs = [
    run('FAILED', '2026-12-12T20:30:00Z', 'SCHEDULED'),
    run('SUCCESS', '2026-12-11T20:30:00Z', 'SCHEDULED'),
  ];
  assert.equal(assessFreshness('DATABASE', runs, at('2026-12-12T20:40:00Z')), 'FAILED');
  assert.equal(assessFreshness('DATABASE', runs, at('2026-12-13T10:00:00Z')), 'FAILED');
  // A later success replaces it as the latest attempt. A retry inside the slot's window counts as that slot's run; one hours later does not.
  const retry = run('SUCCESS', '2026-12-12T21:00:00Z');
  assert.equal(
    assessFreshness('DATABASE', [retry, ...runs], at('2026-12-13T10:00:00Z')),
    'CURRENT',
  );
  const late = run('SUCCESS', '2026-12-12T23:30:00Z');
  assert.equal(assessFreshness('DATABASE', [late, ...runs], at('2026-12-13T10:00:00Z')), 'OVERDUE');
});

test('a running backup is Running, and one that never finished becomes "no completion report"', () => {
  const started = run('RUNNING', '2026-12-12T20:30:00Z', 'SCHEDULED');
  assert.equal(assessFreshness('DATABASE', [started], at('2026-12-12T20:35:00Z')), 'RUNNING');
  assert.equal(
    assessFreshness('DATABASE', [started], at('2026-12-12T23:00:00Z')),
    'NO_COMPLETION_REPORT',
  );
});

test('both schedules are the verified ones', () => {
  const now = at('2026-12-12T07:00:00Z');
  assert.deepEqual(
    ['DATABASE', 'OBJECT_STORAGE'].map((t) =>
      nextSlot(t as 'DATABASE', now)
        .toISOString()
        .slice(11, 16),
    ),
    ['20:30', '21:00'],
  );
});
