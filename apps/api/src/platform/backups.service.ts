import { Injectable } from '@nestjs/common';
import { BACKUP_RETENTION_DAYS } from '../resident-self/photo.backup.js';

/**
 * Read-only backup information for platform administrators.
 *
 * What it can and cannot know: the backup jobs run in their own Railway services with their own storage, and the API holds no
 * credential for either, so it cannot see whether a run succeeded, how old the newest backup is, or how big it is. Those are
 * reported as "Not reported", never guessed. What it does know is below: the schedules (read from Railway's own cron settings
 * and recorded here), the retention each job is configured for, and restore drills that people ran and wrote down.
 */
export interface BackupJobRecord {
  readonly key: 'database' | 'photos';
  readonly name: string;
  readonly covers: string;
  /** Daily, in UTC. */
  readonly at: { readonly hour: number; readonly minute: number };
  readonly ist: string;
  readonly retention: string;
  readonly integrity: string;
}

export const RECORDED_ON = '2026-12-12';
export const BACKUP_JOBS: readonly BackupJobRecord[] = [
  {
    key: 'database',
    name: 'Database backup',
    covers: 'Every table, as an encrypted logical dump.',
    at: { hour: 20, minute: 30 },
    ist: '02:00 IST',
    retention:
      'Keeps 14 daily, 8 weekly and 12 monthly backups (the job defaults; not independently verified).',
    integrity:
      'The job encrypts each backup, writes a checksum and checks the pair before it counts the backup as published.',
  },
  {
    key: 'photos',
    name: 'Photos and agreements',
    covers:
      'Resident photographs and agreement documents, as an encrypted copy in a separate bucket.',
    at: { hour: 21, minute: 0 },
    ist: '02:30 IST',
    retention: `Keeps copies for ${BACKUP_RETENTION_DAYS} days.`,
    integrity: 'The job encrypts each copy and records how many objects it holds.',
  },
];

export interface RestoreDrill {
  readonly on: string;
  readonly scope: string;
  readonly result: string;
}

/** Written by hand after a drill is run, from the release runbook. A drill that is not listed here has not been recorded. */
export const RESTORE_DRILLS: readonly RestoreDrill[] = [
  {
    on: '2026-12-09',
    scope: 'Database backup, restored into a disposable local database after the V2.4 migration.',
    result: 'Passed: the restored row fingerprints matched.',
  },
  {
    on: '2026-12-08',
    scope: 'Photo backup, restored with synthetic photographs.',
    result: 'Passed: 4 of 4 objects matched.',
  },
];

/** The next daily run after `now`, in UTC. */
export function nextDailyRun(at: { hour: number; minute: number }, now: Date): Date {
  const next = new Date(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), at.hour, at.minute),
  );
  if (next.getTime() <= now.getTime()) next.setUTCDate(next.getUTCDate() + 1);
  return next;
}

@Injectable()
export class BackupsService {
  report(now = new Date()) {
    return {
      asOf: now.toISOString(),
      reporting: {
        status: 'NOT_REPORTED' as const,
        note: 'The backup jobs do not report their results to the console yet, so the last successful backup, its age and its size cannot be shown here. The schedules and retention below are what the jobs are set to.',
      },
      jobs: BACKUP_JOBS.map((job) => ({
        key: job.key,
        name: job.name,
        covers: job.covers,
        schedule: {
          utc: `${String(job.at.hour).padStart(2, '0')}:${String(job.at.minute).padStart(2, '0')} UTC`,
          ist: job.ist,
          source: `Railway cron setting, read on ${RECORDED_ON}`,
        },
        nextRunAt: nextDailyRun(job.at, now).toISOString(),
        lastSuccessfulAt: null,
        ageHours: null,
        sizeBytes: null,
        retention: job.retention,
        integrity: job.integrity,
      })),
      restoreDrills: RESTORE_DRILLS,
      warnings: [
        'Backup freshness cannot be checked from the console. Confirm the latest run in the backup service log.',
      ],
    };
  }
}
