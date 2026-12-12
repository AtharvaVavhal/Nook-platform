/* eslint-disable @typescript-eslint/no-explicit-any -- hand-written fakes for the Prisma client */
import assert from 'node:assert/strict';
import test from 'node:test';
import { BackupsService, RESTORE_DRILLS } from '../src/platform/backups.service.js';

const now = new Date('2026-12-12T22:00:00.000Z');
const row = (o: Record<string, unknown>) => ({
  id: 'i',
  runId: 'run-aaaaaaaa',
  backupType: 'DATABASE',
  status: 'SUCCESS',
  trigger: 'SCHEDULED',
  startedAt: new Date('2026-12-12T20:30:00Z'),
  completedAt: new Date('2026-12-12T20:30:04Z'),
  durationMs: 4000,
  sizeBytes: 445281n,
  objectCount: null,
  artifactReference: 'nook-20261212T203000Z-abc',
  artifactSha256: 'a'.repeat(64),
  integrityStatus: 'VERIFIED',
  encryptionStatus: 'ENCRYPTED',
  failureCategory: null,
  reportedAt: new Date('2026-12-12T20:30:05Z'),
  schemaVersion: 1,
  ...o,
});
/** A fake database holding the given rows; it applies the filters the service sends so pagination can be checked. */
function service(rows: any[]) {
  const seen: any[] = [];
  const match = (r: any, w: any = {}) =>
    (!w.backupType || r.backupType === w.backupType) &&
    (!w.status || r.status === w.status) &&
    (!w.startedAt ||
      ((!w.startedAt.gte || r.startedAt >= w.startedAt.gte) &&
        (!w.startedAt.lte || r.startedAt <= w.startedAt.lte)));
  const db = {
    backupRun: {
      findMany: async (q: any) => {
        seen.push(q);
        const all = rows.filter((r) => match(r, q.where)).sort((a, b) => b.startedAt - a.startedAt);
        const skip = q.skip ?? 0;
        return all.slice(skip, skip + (q.take ?? all.length));
      },
      findFirst: async (q: any) =>
        rows
          .filter((r) => match(r, q.where))
          .sort((a, b) => (b.completedAt ?? 0) - (a.completedAt ?? 0))[0] ?? null,
      count: async (q: any) => rows.filter((r) => match(r, q.where)).length,
      aggregate: async (q: any) => ({
        _min: {
          reportedAt:
            rows
              .filter((r) => match(r, q.where))
              .map((r) => r.reportedAt)
              .sort((a, b) => a - b)[0] ?? null,
        },
      }),
    },
  };
  return { svc: new BackupsService({ db } as any), seen };
}
const jobOf = (report: any, key: string) => report.jobs.find((j: any) => j.key === key);

test('nothing reported: Not reported everywhere, no last success, no age, no size', async () => {
  const report = await service([]).svc.report({}, now);
  assert.equal(report.reporting.status, 'NOT_REPORTED');
  for (const job of report.jobs)
    assert.deepEqual([job.freshness, job.latest, job.lastSuccess], ['NEVER_REPORTED', null, null]);
  assert.equal(report.history.total, 0);
  assert.equal(report.warnings.length, 2);
});

test('a successful current backup shows its facts, with the age worked out from the completion time', async () => {
  const report = await service([row({})]).svc.report({}, now);
  const db = jobOf(report, 'database');
  assert.equal(db.freshness, 'CURRENT');
  assert.deepEqual(
    [
      db.lastSuccess.sizeBytes,
      db.lastSuccess.durationMs,
      db.lastSuccess.ageHours,
      db.lastSuccess.integrity,
      db.lastSuccess.encryption,
    ],
    [445281, 4000, 1, 'VERIFIED', 'ENCRYPTED'],
  );
  assert.equal(
    jobOf(report, 'photos').freshness,
    'NEVER_REPORTED',
    'the other job is judged by its own reports only',
  );
  assert.equal(report.reporting.status, 'ACTIVE');
  assert.equal(db.nextRunAt, '2026-12-13T20:30:00.000Z');
});

test('a failed latest run and an older success are both shown, and the old success does not make it healthy', async () => {
  const older = row({
    runId: 'run-older-01',
    startedAt: new Date('2026-12-11T20:30:00Z'),
    completedAt: new Date('2026-12-11T20:30:04Z'),
  });
  const failed = row({
    runId: 'run-failed-1',
    status: 'FAILED',
    startedAt: new Date('2026-12-12T20:30:00Z'),
    completedAt: new Date('2026-12-12T20:30:02Z'),
    failureCategory: 'GUARD_REFUSED',
    sizeBytes: null,
    durationMs: 2000,
    artifactReference: null,
    artifactSha256: null,
    integrityStatus: 'NOT_CHECKED',
    encryptionStatus: 'NOT_CHECKED',
  });
  const db = jobOf(await service([older, failed]).svc.report({}, now), 'database');
  assert.deepEqual(
    [db.freshness, db.latest.status, db.latest.failureCategory, db.lastSuccess.runId],
    ['FAILED', 'FAILED', 'GUARD_REFUSED', 'run-older-01'],
  );
  const warnings = (await service([older, failed]).svc.report({}, now)).warnings.join(' ');
  assert.match(
    warnings,
    /latest run failed \(guard refused\)\. The last successful backup is older\./,
  );
});

test('overdue, running and lost runs are told apart', async () => {
  const stale = new Date('2026-12-15T10:00:00Z');
  assert.equal(
    jobOf(await service([row({})]).svc.report({}, stale), 'database').freshness,
    'OVERDUE',
  );
  const running = row({
    status: 'RUNNING',
    completedAt: null,
    durationMs: null,
    sizeBytes: null,
    artifactReference: null,
    artifactSha256: null,
    integrityStatus: 'NOT_CHECKED',
    encryptionStatus: 'NOT_CHECKED',
    startedAt: new Date('2026-12-12T21:50:00Z'),
  });
  assert.equal(
    jobOf(await service([running]).svc.report({}, now), 'database').freshness,
    'RUNNING',
  );
  assert.equal(
    jobOf(
      await service([{ ...running, startedAt: new Date('2026-12-12T15:00:00Z') }]).svc.report(
        {},
        now,
      ),
      'database',
    ).freshness,
    'NO_COMPLETION_REPORT',
  );
});

test('a zero-object snapshot is 0 objects, a manual run is labelled, and missing size or duration stay missing', async () => {
  const snap = row({
    backupType: 'OBJECT_STORAGE',
    objectCount: 0,
    sizeBytes: 216n,
    trigger: 'MANUAL',
    integrityStatus: 'NOT_CHECKED',
    durationMs: null,
    startedAt: new Date('2026-12-12T21:00:00Z'),
    completedAt: new Date('2026-12-12T21:00:05Z'),
  });
  const photos = jobOf(await service([snap]).svc.report({}, now), 'photos');
  assert.deepEqual(
    [
      photos.lastSuccess.objectCount,
      photos.lastSuccess.sizeBytes,
      photos.lastSuccess.trigger,
      photos.lastSuccess.durationMs,
      photos.lastSuccess.integrity,
    ],
    [0, 216, 'MANUAL', null, 'NOT_CHECKED'],
  );
  assert.equal(photos.freshness, 'OVERDUE', 'a manual run never proves the scheduled one happened');
});

test('history is paginated and filtered by type, outcome and date, and shows only the last 90 days by default', async () => {
  const rows = Array.from({ length: 45 }, (_, i) =>
    row({
      runId: `run-${String(i).padStart(8, '0')}`,
      backupType: i % 3 === 0 ? 'OBJECT_STORAGE' : 'DATABASE',
      status: i % 5 === 0 ? 'FAILED' : 'SUCCESS',
      failureCategory: i % 5 === 0 ? 'OTHER' : null,
      startedAt: new Date(Date.parse('2026-12-12T20:30:00Z') - i * 86_400_000),
      completedAt: new Date(Date.parse('2026-12-12T20:30:04Z') - i * 86_400_000),
    }),
  );
  const { svc } = service(rows);
  const first = (await svc.report({ pageSize: '10' }, now)).history;
  assert.deepEqual([first.items.length, first.page, first.pageSize, first.total], [10, 1, 10, 45]);
  assert.equal((await svc.report({ pageSize: '10', page: '5' }, now)).history.items.length, 5);
  assert.equal(
    (await svc.report({ pageSize: '10', page: '99' }, now)).history.page,
    5,
    'a page past the end is clamped',
  );
  assert.equal((await svc.report({ pageSize: '500' }, now)).history.pageSize, 50);
  const failed = (await svc.report({ outcome: 'FAILED', pageSize: '50' }, now)).history;
  assert.ok(failed.items.length > 0 && failed.items.every((r) => r.status === 'FAILED'));
  const photos = (await svc.report({ type: 'OBJECT_STORAGE', pageSize: '50' }, now)).history;
  assert.ok(photos.items.every((r) => r.type === 'OBJECT_STORAGE'));
  const ranged = (await svc.report({ from: '2026-12-08', to: '2026-12-10', pageSize: '50' }, now))
    .history;
  assert.deepEqual(ranged.items.map((r) => r.startedAt.slice(0, 10)).sort(), [
    '2026-12-08',
    '2026-12-09',
    '2026-12-10',
  ]);
  const old = rows.concat([
    row({
      runId: 'run-ancient-1',
      startedAt: new Date('2026-01-01T20:30:00Z'),
      completedAt: new Date('2026-01-01T20:30:04Z'),
    }),
  ]);
  assert.equal(
    (await service(old).svc.report({ pageSize: '50' }, now)).history.items.some(
      (r) => r.runId === 'run-ancient-1',
    ),
    false,
  );
  assert.equal(
    (await service(old).svc.report({ from: '2025-12-01', pageSize: '50' }, now)).history.items.some(
      (r) => r.runId === 'run-ancient-1',
    ),
    true,
  );
  assert.equal(
    (await svc.report({ type: 'EVIL', outcome: 'x', from: 'nope' }, now)).history.total,
    45,
    'unrecognised filters are ignored',
  );
});

test('restoration is shown apart from backups, names the backup it tested, and never vouches for a newer one', async () => {
  const same = row({ artifactReference: 'nook-20261209T162825Z-78a317cbb43f2014bccc44155ec656b1' });
  const matching = (await service([same]).svc.report({}, now)).restoration.find(
    (r) => r.key === 'database',
  )!;
  assert.equal(matching.testedLatestBackup, true);
  const newer = (await service([row({})]).svc.report({}, now)).restoration.find(
    (r) => r.key === 'database',
  )!;
  assert.equal(newer.testedLatestBackup, false, 'the drill used an older backup');
  assert.equal(newer.lastDrill!.on, '2026-12-12');
  assert.match(newer.lastDrill!.recordedBy, /by hand/);
  const none = (await service([]).svc.report({}, now)).restoration.find(
    (r) => r.key === 'database',
  )!;
  assert.equal(none.testedLatestBackup, null);
  assert.ok(RESTORE_DRILLS.every((d) => d.subject.length > 5 && /^\d{4}-\d{2}-\d{2}$/.test(d.on)));
});

test('the report holds no key, address, object name or password', async () => {
  const text = JSON.stringify(await service([row({})]).svc.report({}, now));
  assert.doesNotMatch(
    text,
    /age1|BEGIN|secret|password|token|https?:\/\/|photo-backup\/|\.pack\.age|\.dump\.age/i,
  );
});
