import assert from 'node:assert/strict';
import test from 'node:test';
import {
  MAX_REPORT_BYTES,
  ReportRejected,
  parseBackupReport,
} from '../src/backup-reporting/backup-report.input.js';

const now = new Date('2026-12-12T21:00:00.000Z');
const start = {
  schemaVersion: 1,
  runId: 'run-20261212-a1',
  type: 'DATABASE',
  phase: 'START',
  startedAt: '2026-12-12T20:30:00Z',
};
const finish = {
  ...start,
  phase: 'FINISH',
  status: 'SUCCESS',
  completedAt: '2026-12-12T20:30:04Z',
  sizeBytes: 445281,
  artifactReference: 'nook-20261212T203000Z-ab12',
  artifactSha256: 'a'.repeat(64),
  integrity: 'VERIFIED',
  encryption: 'ENCRYPTED',
  trigger: 'SCHEDULED',
};
const refused = (body: unknown, status = 400, code?: string) => {
  assert.throws(
    () => parseBackupReport(body, now),
    (e: unknown) =>
      e instanceof ReportRejected && e.status === status && (!code || e.code === code),
    JSON.stringify(body).slice(0, 80),
  );
};

test('a valid start and a valid finish report are accepted, with the duration worked out from the times', () => {
  const s = parseBackupReport(start, now);
  assert.deepEqual(
    [s.phase, s.status, s.completedAt, s.integrity],
    ['START', null, null, 'NOT_CHECKED'],
  );
  const f = parseBackupReport(finish, now);
  assert.deepEqual(
    [f.status, f.durationMs, f.sizeBytes, f.trigger],
    ['SUCCESS', 4000, 445281, 'SCHEDULED'],
  );
  const zero = parseBackupReport(
    { ...finish, type: 'OBJECT_STORAGE', objectCount: 0, sizeBytes: 216 },
    now,
  );
  assert.equal(zero.objectCount, 0, 'a snapshot with no objects is 0, not missing');
  const sparse = parseBackupReport(
    { ...finish, sizeBytes: undefined, artifactReference: undefined, artifactSha256: undefined },
    now,
  );
  assert.deepEqual(
    [sparse.sizeBytes, sparse.artifactReference, sparse.artifactSha256],
    [null, null, null],
  );
});

test('anything unexpected is refused: unknown fields, wrong types, wrong values', () => {
  refused({ ...start, extra: 1 });
  refused({ ...start, type: 'SOMETHING' });
  refused({ ...start, phase: 'MIDDLE' });
  refused({ ...start, schemaVersion: 2 }, 400, 'UNSUPPORTED_SCHEMA');
  refused({ ...start, runId: 'short' });
  refused({ ...start, runId: '../../etc/passwd-x' });
  refused({ ...start, trigger: 'AUTOMATIC' });
  refused([start]);
  refused('text');
  refused(null);
  refused({ ...start, ...{ completedAt: '2026-12-12T20:31:00Z' } }, 400); // a start report carries no finish fields
});

test('times must make sense: not in the future, not old enough to be a replay, not backwards', () => {
  refused({ ...start, startedAt: '2026-12-12T22:00:00Z' }, 400, 'INVALID_TIME');
  refused({ ...start, startedAt: '2026-12-01T20:30:00Z' }, 400, 'STALE_REPORT');
  refused({ ...start, startedAt: 'yesterday' });
  refused({ ...finish, completedAt: '2026-12-12T20:29:00Z' }, 400, 'INVALID_TIME');
  refused(
    { ...finish, startedAt: '2026-12-10T00:00:00Z', completedAt: '2026-12-12T20:30:04Z' },
    400,
    'INVALID_TIME',
  );
});

test('a backup cannot be reported successful without its own checks, or with a failure category', () => {
  refused({ ...finish, integrity: 'FAILED' }, 400, 'SUCCESS_WITHOUT_VERIFICATION');
  assert.equal(
    parseBackupReport({ ...finish, integrity: 'NOT_CHECKED' }, now).integrity,
    'NOT_CHECKED',
    'a job with no check of its own says so',
  );
  refused({ ...finish, encryption: 'NOT_CHECKED' }, 400, 'SUCCESS_WITHOUT_VERIFICATION');
  refused({ ...finish, failureCategory: 'TIMEOUT' });
  const failed = parseBackupReport(
    {
      ...finish,
      status: 'FAILED',
      integrity: 'NOT_CHECKED',
      encryption: 'NOT_CHECKED',
      failureCategory: 'GUARD_REFUSED',
    },
    now,
  );
  assert.deepEqual([failed.status, failed.failureCategory], ['FAILED', 'GUARD_REFUSED']);
  refused({ ...finish, status: 'FAILED', failureCategory: 'my password is hunter2' });
});

test('nothing that could be a path, an address or a secret fits in the free-text fields', () => {
  for (const ref of [
    'https://bucket.example/key?sig=abc',
    'photo-backup/photos-2026.pack.age',
    'a b',
    'x'.repeat(121),
    'postgres://u:p@h/db',
  ])
    refused({ ...finish, artifactReference: ref });
  refused({ ...finish, artifactSha256: 'g'.repeat(64) });
  refused({ ...finish, artifactSha256: 'A'.repeat(64) });
  refused({ ...finish, sizeBytes: -1 });
  refused({ ...finish, sizeBytes: 1.5 });
  refused({ ...finish, objectCount: '3' });
});

test('an oversized report is refused before anything else', () => {
  refused({ ...start, runId: 'r'.repeat(MAX_REPORT_BYTES) }, 413, 'REPORT_TOO_LARGE');
});
