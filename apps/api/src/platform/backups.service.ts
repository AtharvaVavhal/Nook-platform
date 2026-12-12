import { Inject, Injectable } from '@nestjs/common';
import {
  FRESHNESS_LABEL,
  assessFreshness,
  dueSlot,
  nextSlot,
  BACKUP_SCHEDULES,
  GRACE_MINUTES,
  type Freshness,
} from '../backup-reporting/backup-freshness.js';
import { BACKUP_TYPES, type BackupType } from '../backup-reporting/backup-report.input.js';
import { PrismaService } from '../database/prisma.service.js';
import type { BackupRun } from '../generated/client.js';
import { BACKUP_RETENTION_DAYS } from '../resident-self/photo.backup.js';
import { whole } from './insights.service.js';

/**
 * Read-only backup information for platform administrators.
 *
 * The backup jobs report their own runs to the API (V2.5d). This page shows exactly what they reported, and says "Not reported"
 * where nothing arrived. It never stores or shows backup content, a storage address, a key or an object name, and it offers no way
 * to restore, download or delete anything.
 */
export const RECORDED_ON = '2026-12-12';
/** Reported runs are kept 400 days (an operator may remove older rows); the page shows the last 90 by default. */
export const HISTORY_DAYS = 90;

export interface JobRecord {
  readonly type: BackupType;
  readonly key: 'database' | 'photos';
  readonly name: string;
  readonly covers: string;
  readonly ist: string;
  readonly retention: string;
  readonly integrity: string;
}
export const BACKUP_JOBS: readonly JobRecord[] = [
  {
    type: 'DATABASE',
    key: 'database',
    name: 'Database backup',
    covers: 'Every table, as an encrypted logical dump.',
    ist: '02:00 IST',
    retention:
      'Keeps 14 daily, 8 weekly and 12 monthly backups (the job defaults; not independently verified).',
    integrity:
      'The job encrypts each backup, checks its checksum and the encrypted pair, and only then counts it as published.',
  },
  {
    type: 'OBJECT_STORAGE',
    key: 'photos',
    name: 'Photos and agreements',
    covers:
      'Resident photographs and agreement documents, as an encrypted copy in a separate bucket.',
    ist: '02:30 IST',
    retention: `Keeps copies for ${BACKUP_RETENTION_DAYS} days.`,
    integrity: 'The job encrypts each copy and records how many objects it holds.',
  },
];

export interface RestoreDrill {
  readonly type: BackupType;
  readonly on: string;
  /** The backup or snapshot that was actually restored. */
  readonly subject: string;
  readonly scope: string;
  readonly result: string;
}

/**
 * Written by hand after a drill is run, from the release runbook. Each names the backup it tested; a drill that is not listed has not
 * been recorded, and an older drill is never presented as proof about a newer backup.
 */
export const RESTORE_DRILLS: readonly RestoreDrill[] = [
  {
    type: 'DATABASE',
    on: '2026-12-12',
    subject: 'nook-20261209T162825Z-78a317cbb43f2014bccc44155ec656b1',
    scope: 'Restored into a disposable local database, then migrated forward (V2.5c rehearsal).',
    result: 'Passed: all existing tables identical after the migration.',
  },
  {
    type: 'DATABASE',
    on: '2026-12-09',
    subject: 'nook-20261209T162825Z-78a317cbb43f2014bccc44155ec656b1',
    scope: 'Restored into a disposable local database after the V2.4 migration.',
    result: 'Passed: the restored row fingerprints matched.',
  },
  {
    type: 'OBJECT_STORAGE',
    on: '2026-12-08',
    subject: 'A synthetic test snapshot, not a production one',
    scope: 'Photo backup, restored with synthetic photographs.',
    result: 'Passed: 4 of 4 objects matched.',
  },
];

const iso = (d: Date | null) => (d ? d.toISOString() : null);
export const runView = (r: BackupRun, now: Date) => ({
  runId: r.runId,
  type: r.backupType as BackupType,
  status: r.status as 'RUNNING' | 'SUCCESS' | 'FAILED',
  trigger: r.trigger as 'SCHEDULED' | 'MANUAL' | null,
  startedAt: r.startedAt.toISOString(),
  completedAt: iso(r.completedAt),
  durationMs: r.durationMs,
  sizeBytes: r.sizeBytes === null ? null : Number(r.sizeBytes),
  objectCount: r.objectCount,
  artifactReference: r.artifactReference,
  artifactSha256: r.artifactSha256,
  integrity: r.integrityStatus as 'VERIFIED' | 'FAILED' | 'NOT_CHECKED',
  encryption: r.encryptionStatus as 'ENCRYPTED' | 'FAILED' | 'NOT_CHECKED',
  failureCategory: r.failureCategory,
  reportedAt: r.reportedAt.toISOString(),
  ageHours:
    r.status === 'SUCCESS' && r.completedAt
      ? Math.floor((now.getTime() - r.completedAt.getTime()) / 3_600_000)
      : null,
});
export type RunView = ReturnType<typeof runView>;

const utc = (hour: number, minute: number) =>
  `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')} UTC`;
const day = (value: unknown, endOfDay: boolean): Date | undefined => {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return undefined;
  const d = new Date(`${value}T${endOfDay ? '23:59:59.999' : '00:00:00.000'}Z`);
  return Number.isNaN(d.getTime()) ? undefined : d;
};

@Injectable()
export class BackupsService {
  constructor(@Inject(PrismaService) private readonly prisma: PrismaService) {}

  /** Latest attempt, last success and freshness for one backup type. The same calculation everywhere. */
  async state(type: BackupType, now: Date) {
    const db = this.prisma.db;
    const [recent, lastSuccess, count30, first] = await Promise.all([
      db.backupRun.findMany({
        where: { backupType: type },
        orderBy: [{ startedAt: 'desc' }],
        take: 40,
      }),
      db.backupRun.findFirst({
        where: { backupType: type, status: 'SUCCESS' },
        orderBy: [{ completedAt: 'desc' }],
      }),
      db.backupRun.count({
        where: { backupType: type, startedAt: { gte: new Date(now.getTime() - 30 * 86_400_000) } },
      }),
      db.backupRun.aggregate({ where: { backupType: type }, _min: { reportedAt: true } }),
    ]);
    const freshness = assessFreshness(
      type,
      recent.map((r) => ({
        status: r.status as 'RUNNING' | 'SUCCESS' | 'FAILED',
        trigger: r.trigger as 'SCHEDULED' | 'MANUAL' | null,
        startedAt: r.startedAt,
        completedAt: r.completedAt,
      })),
      now,
    );
    return {
      freshness,
      latest: recent[0] ? runView(recent[0], now) : null,
      lastSuccess: lastSuccess ? runView(lastSuccess, now) : null,
      runsLast30Days: count30,
      firstReportedAt: iso(first._min.reportedAt),
    };
  }

  /** Compact state of both jobs, for System health and the Overview. */
  async summary(now = new Date()) {
    const [database, photos] = await Promise.all(BACKUP_TYPES.map((type) => this.state(type, now)));
    return { database: database!, photos: photos! };
  }

  async history(query: Record<string, unknown>, now: Date) {
    const type = BACKUP_TYPES.find((t) => t === query.type);
    const outcome = (['RUNNING', 'SUCCESS', 'FAILED'] as const).find((o) => o === query.outcome);
    const from = day(query.from, false) ?? new Date(now.getTime() - HISTORY_DAYS * 86_400_000);
    const to = day(query.to, true);
    const where = {
      ...(type ? { backupType: type } : {}),
      ...(outcome ? { status: outcome } : {}),
      startedAt: { gte: from, ...(to ? { lte: to } : {}) },
    };
    const size = whole(query.pageSize, 20, 50);
    const total = await this.prisma.db.backupRun.count({ where });
    const lastPage = Math.max(1, Math.ceil(total / size));
    const page = Math.min(whole(query.page, 1, 100000), lastPage);
    const rows = await this.prisma.db.backupRun.findMany({
      where,
      orderBy: [{ startedAt: 'desc' }, { id: 'desc' }],
      skip: (page - 1) * size,
      take: size,
    });
    return { items: rows.map((r) => runView(r, now)), page, pageSize: size, total };
  }

  async report(query: Record<string, unknown> = {}, now = new Date()) {
    const [database, photos, history] = await Promise.all([
      this.state('DATABASE', now),
      this.state('OBJECT_STORAGE', now),
      this.history(query, now),
    ]);
    const states = { DATABASE: database, OBJECT_STORAGE: photos };
    const reported = database.firstReportedAt !== null || photos.firstReportedAt !== null;
    const jobs = BACKUP_JOBS.map((job) => {
      const s = states[job.type];
      const at = BACKUP_SCHEDULES[job.type];
      return {
        key: job.key,
        type: job.type,
        name: job.name,
        covers: job.covers,
        schedule: {
          utc: utc(at.hour, at.minute),
          ist: job.ist,
          source: `Railway cron setting, read on ${RECORDED_ON}`,
        },
        nextRunAt: nextSlot(job.type, now).toISOString(),
        graceMinutes: GRACE_MINUTES,
        freshness: s.freshness,
        freshnessLabel: FRESHNESS_LABEL[s.freshness],
        latest: s.latest,
        lastSuccess: s.lastSuccess,
        coverage: { runsLast30Days: s.runsLast30Days, firstReportedAt: s.firstReportedAt },
        retention: job.retention,
        integrity: job.integrity,
      };
    });
    const restoration = BACKUP_JOBS.map((job) => {
      const drill =
        RESTORE_DRILLS.filter((d) => d.type === job.type).sort((a, b) =>
          a.on < b.on ? 1 : -1,
        )[0] ?? null;
      const latestArtifact = states[job.type].lastSuccess?.artifactReference ?? null;
      return {
        key: job.key,
        type: job.type,
        lastDrill: drill
          ? { ...drill, recordedBy: 'Written by hand from the release runbook' }
          : null,
        // Only a drill that restored the newest successful backup proves anything about it.
        testedLatestBackup:
          drill && latestArtifact ? drill.subject.startsWith(latestArtifact) : null,
      };
    });
    const warnings: string[] = [];
    for (const job of jobs) {
      const due = dueSlot(job.type, now);
      if (job.freshness === 'FAILED')
        warnings.push(
          `${job.name}: the latest run failed${job.latest?.failureCategory ? ` (${job.latest.failureCategory.toLowerCase().replaceAll('_', ' ')})` : ''}. ${job.lastSuccess ? 'The last successful backup is older.' : 'No successful backup has been reported.'}`,
        );
      if (job.freshness === 'OVERDUE')
        warnings.push(
          `${job.name}: no successful scheduled run was reported for ${due.toISOString().slice(0, 16).replace('T', ' ')} UTC. Check the backup service log.`,
        );
      if (job.freshness === 'NO_COMPLETION_REPORT')
        warnings.push(`${job.name}: a run started but never reported that it finished.`);
      if (job.freshness === 'NEVER_REPORTED')
        warnings.push(
          `${job.name}: no report has been received yet. Confirm the latest run in the backup service log.`,
        );
    }
    return {
      asOf: now.toISOString(),
      reporting: {
        status: reported ? ('ACTIVE' as const) : ('NOT_REPORTED' as const),
        note: reported
          ? 'Results below are what the backup jobs reported about their own runs. A successful backup is not proof that it can be restored; see Restore drills.'
          : 'No backup job has reported a result yet, so nothing is shown as successful. The schedules and retention below are what the jobs are set to.',
      },
      jobs,
      history,
      restoration,
      restoreDrills: RESTORE_DRILLS,
      warnings,
    };
  }
}

export { dueSlot };
export type { Freshness };
