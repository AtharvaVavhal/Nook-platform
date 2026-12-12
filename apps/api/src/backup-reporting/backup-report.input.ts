// The report a backup job sends about its own run (V2.5d). Everything here is operational metadata. Validation is strict:
// unknown fields are refused, every value has a type and a range, and nothing that could carry a path, an address or a key fits.

export const BACKUP_TYPES = ['DATABASE', 'OBJECT_STORAGE'] as const;
export type BackupType = (typeof BACKUP_TYPES)[number];

/** A fixed list: the job maps its own message to one of these, so raw error text never reaches the database. */
export const FAILURE_CATEGORIES = [
  'CONFIGURATION',
  'GUARD_REFUSED',
  'DATABASE_UNREACHABLE',
  'DUMP_OR_ENCRYPTION_FAILED',
  'PUBLICATION_FAILED',
  'RETENTION_FAILED',
  'STORAGE_UNAVAILABLE',
  'NOTIFICATION_FAILED',
  'TIMEOUT',
  'TERMINATED',
  'OTHER',
] as const;

export const MAX_REPORT_BYTES = 4096;
/** A report is accepted only for a run that started recently; an old captured request cannot be replayed. */
export const MAX_REPORT_AGE_MS = 3 * 24 * 60 * 60 * 1000;
const CLOCK_SKEW_MS = 5 * 60 * 1000;
const MAX_RUN_MS = 24 * 60 * 60 * 1000;

export class ReportRejected extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
  ) {
    super(code);
  }
}

export interface BackupReport {
  readonly runId: string;
  readonly type: BackupType;
  readonly phase: 'START' | 'FINISH';
  readonly startedAt: Date;
  readonly trigger: 'SCHEDULED' | 'MANUAL' | null;
  // FINISH only
  readonly status: 'SUCCESS' | 'FAILED' | null;
  readonly completedAt: Date | null;
  readonly durationMs: number | null;
  readonly sizeBytes: number | null;
  readonly objectCount: number | null;
  readonly artifactReference: string | null;
  readonly artifactSha256: string | null;
  readonly integrity: 'VERIFIED' | 'FAILED' | 'NOT_CHECKED';
  readonly encryption: 'ENCRYPTED' | 'FAILED' | 'NOT_CHECKED';
  readonly failureCategory: (typeof FAILURE_CATEGORIES)[number] | null;
}

const ALLOWED = new Set([
  'schemaVersion',
  'runId',
  'type',
  'phase',
  'startedAt',
  'completedAt',
  'status',
  'trigger',
  'sizeBytes',
  'objectCount',
  'artifactReference',
  'artifactSha256',
  'integrity',
  'encryption',
  'failureCategory',
]);
const START_ONLY = new Set(['schemaVersion', 'runId', 'type', 'phase', 'startedAt', 'trigger']);
const bad = (code = 'INVALID_REPORT') => new ReportRejected(400, code);

const oneOf = <T extends string>(value: unknown, list: readonly T[]): T => {
  if (typeof value !== 'string' || !(list as readonly string[]).includes(value)) throw bad();
  return value as T;
};
const whole = (value: unknown, max: number): number | null => {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0 || value > max)
    throw bad();
  return value;
};
const time = (value: unknown): Date => {
  if (
    typeof value !== 'string' ||
    !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z$/.test(value)
  )
    throw bad();
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) throw bad();
  return date;
};

/** Parses and checks one report. Throws ReportRejected (400, or 413 when too big); never returns anything unchecked. */
export function parseBackupReport(body: unknown, now: Date = new Date()): BackupReport {
  if (JSON.stringify(body ?? null).length > MAX_REPORT_BYTES)
    throw new ReportRejected(413, 'REPORT_TOO_LARGE');
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw bad();
  const input = body as Record<string, unknown>;
  for (const key of Object.keys(input)) if (!ALLOWED.has(key)) throw bad();
  if (input.schemaVersion !== 1) throw bad('UNSUPPORTED_SCHEMA');
  const phase = oneOf(input.phase, ['START', 'FINISH'] as const);
  if (phase === 'START')
    for (const key of Object.keys(input)) if (!START_ONLY.has(key)) throw bad();
  const runId =
    typeof input.runId === 'string' && /^[A-Za-z0-9_-]{8,64}$/.test(input.runId)
      ? input.runId
      : (() => {
          throw bad();
        })();
  const startedAt = time(input.startedAt);
  if (startedAt.getTime() > now.getTime() + CLOCK_SKEW_MS) throw bad('INVALID_TIME');
  if (now.getTime() - startedAt.getTime() > MAX_REPORT_AGE_MS) throw bad('STALE_REPORT');
  const trigger =
    input.trigger === undefined || input.trigger === null
      ? null
      : oneOf(input.trigger, ['SCHEDULED', 'MANUAL'] as const);
  const base = { runId, type: oneOf(input.type, BACKUP_TYPES), phase, startedAt, trigger };
  if (phase === 'START') {
    return {
      ...base,
      status: null,
      completedAt: null,
      durationMs: null,
      sizeBytes: null,
      objectCount: null,
      artifactReference: null,
      artifactSha256: null,
      integrity: 'NOT_CHECKED',
      encryption: 'NOT_CHECKED',
      failureCategory: null,
    };
  }
  const status = oneOf(input.status, ['SUCCESS', 'FAILED'] as const);
  const completedAt = time(input.completedAt);
  const duration = completedAt.getTime() - startedAt.getTime();
  if (
    duration < 0 ||
    duration > MAX_RUN_MS ||
    completedAt.getTime() > now.getTime() + CLOCK_SKEW_MS
  )
    throw bad('INVALID_TIME');
  const reference =
    input.artifactReference === undefined || input.artifactReference === null
      ? null
      : typeof input.artifactReference === 'string' &&
          /^[A-Za-z0-9._-]{1,120}$/.test(input.artifactReference)
        ? input.artifactReference
        : (() => {
            throw bad();
          })();
  const sha =
    input.artifactSha256 === undefined || input.artifactSha256 === null
      ? null
      : typeof input.artifactSha256 === 'string' && /^[0-9a-f]{64}$/.test(input.artifactSha256)
        ? input.artifactSha256
        : (() => {
            throw bad();
          })();
  const failureCategory =
    input.failureCategory === undefined || input.failureCategory === null
      ? null
      : oneOf(input.failureCategory, FAILURE_CATEGORIES);
  if (status === 'SUCCESS' && failureCategory !== null) throw bad();
  const integrity =
    input.integrity === undefined
      ? 'NOT_CHECKED'
      : oneOf(input.integrity, ['VERIFIED', 'FAILED', 'NOT_CHECKED'] as const);
  const encryption =
    input.encryption === undefined
      ? 'NOT_CHECKED'
      : oneOf(input.encryption, ['ENCRYPTED', 'FAILED', 'NOT_CHECKED'] as const);
  // A backup is reported successful only when its encryption finished and no check failed. A job with no integrity check of its own
  // (the photo job) reports NOT_CHECKED, and the console says so instead of calling it verified.
  if (status === 'SUCCESS' && (integrity === 'FAILED' || encryption !== 'ENCRYPTED'))
    throw bad('SUCCESS_WITHOUT_VERIFICATION');
  return {
    ...base,
    status,
    completedAt,
    durationMs: duration,
    sizeBytes: whole(input.sizeBytes, 10 ** 13),
    objectCount: whole(input.objectCount, 10 ** 9),
    artifactReference: reference,
    artifactSha256: sha,
    integrity,
    encryption,
    failureCategory,
  };
}
