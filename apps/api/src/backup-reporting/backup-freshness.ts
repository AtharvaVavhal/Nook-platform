// How current a backup is, from the runs the jobs reported. Pure functions: the Backups page, System health and the Overview all
// use these, so they can never disagree. Nothing here reads a clock but the `now` it is given.
import type { BackupType } from './backup-report.input.js';

/** Daily schedules in UTC (read from Railway's cron settings on 2026-12-12). */
export const BACKUP_SCHEDULES: Record<BackupType, { hour: number; minute: number }> = {
  DATABASE: { hour: 20, minute: 30 },
  OBJECT_STORAGE: { hour: 21, minute: 0 },
};
/** A scheduled run is overdue this long after its time. The jobs take seconds; an hour is generous. */
export const GRACE_MINUTES = 60;
/** A run reported as started but never finished is treated as lost after this long. */
export const RUNNING_STALE_MINUTES = 120;
/** A run that began this long before a slot still counts as that slot's run (clock and scheduler jitter). */
const EARLY_MINUTES = 15;

export type Freshness =
  | 'CURRENT'
  | 'TRIGGER_UNKNOWN'
  | 'RUNNING'
  | 'FAILED'
  | 'OVERDUE'
  | 'NO_COMPLETION_REPORT'
  | 'NEVER_REPORTED';

export interface RunFacts {
  readonly status: 'RUNNING' | 'SUCCESS' | 'FAILED';
  readonly trigger: 'SCHEDULED' | 'MANUAL' | null;
  readonly startedAt: Date;
  readonly completedAt: Date | null;
}

const MINUTE = 60_000;

/** The most recent scheduled time at or before `now`, or the one `back` days earlier. */
export function slotAtOrBefore(type: BackupType, now: Date, skip = 0): Date {
  const { hour, minute } = BACKUP_SCHEDULES[type];
  const slot = new Date(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), hour, minute),
  );
  if (slot.getTime() > now.getTime()) slot.setUTCDate(slot.getUTCDate() - 1);
  slot.setUTCDate(slot.getUTCDate() - skip);
  return slot;
}

export const nextSlot = (type: BackupType, now: Date): Date => {
  const slot = slotAtOrBefore(type, now);
  slot.setUTCDate(slot.getUTCDate() + 1);
  return slot;
};

/** The latest scheduled time whose grace period has already ended: the one a backup must exist for. */
export function dueSlot(type: BackupType, now: Date): Date {
  const first = slotAtOrBefore(type, now);
  return first.getTime() + GRACE_MINUTES * MINUTE <= now.getTime()
    ? first
    : slotAtOrBefore(type, now, 1);
}

/** Whether a successful run began inside a slot's window: a little early, or within the grace period, never later. */
export function inSlotWindow(run: RunFacts, slot: Date): boolean {
  if (run.status !== 'SUCCESS') return false;
  const from = slot.getTime() - EARLY_MINUTES * MINUTE;
  const to = slot.getTime() + GRACE_MINUTES * MINUTE;
  return run.startedAt.getTime() >= from && run.startedAt.getTime() <= to;
}

/**
 * Whether a run is that slot's scheduled run. Only a run marked SCHEDULED is: a MANUAL or unmarked run can never confirm
 * that the schedule fired.
 */
export function coversSlot(run: RunFacts, slot: Date): boolean {
  return run.trigger === 'SCHEDULED' && inSlotWindow(run, slot);
}

/** `runs` newest first by start time. The latest attempt and the last success are kept apart on purpose. */
export function assessFreshness(type: BackupType, runs: readonly RunFacts[], now: Date): Freshness {
  const latest = runs[0];
  if (!latest) return 'NEVER_REPORTED';
  if (latest.status === 'RUNNING') {
    return now.getTime() - latest.startedAt.getTime() <= RUNNING_STALE_MINUTES * MINUTE
      ? 'RUNNING'
      : 'NO_COMPLETION_REPORT';
  }
  if (latest.status === 'FAILED') return 'FAILED';
  const slot = dueSlot(type, now);
  if (runs.some((r) => coversSlot(r, slot))) return 'CURRENT';
  // A backup did succeed at the scheduled time, but nothing says the scheduler started it.
  return runs.some((r) => r.trigger === null && inSlotWindow(r, slot))
    ? 'TRIGGER_UNKNOWN'
    : 'OVERDUE';
}

export const FRESHNESS_LABEL: Record<Freshness, string> = {
  CURRENT: 'Successful and current',
  TRIGGER_UNKNOWN: 'Successful, trigger unknown',
  RUNNING: 'Running',
  FAILED: 'Latest backup failed',
  OVERDUE: 'Backup overdue',
  NO_COMPLETION_REPORT: 'No completion report',
  NEVER_REPORTED: 'Not reported',
};
