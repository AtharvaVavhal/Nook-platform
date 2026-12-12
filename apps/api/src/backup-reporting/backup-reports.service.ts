import { ConflictException, HttpException, Inject, Injectable } from '@nestjs/common';
import { createHash, timingSafeEqual } from 'node:crypto';
import { PrismaService } from '../database/prisma.service.js';
import {
  BACKUP_TYPES,
  ReportRejected,
  parseBackupReport,
  type BackupReport,
  type BackupType,
} from './backup-report.input.js';

const TOKEN_ENV: Record<BackupType, string> = {
  DATABASE: 'BACKUP_REPORT_TOKEN_DATABASE',
  OBJECT_STORAGE: 'BACKUP_REPORT_TOKEN_OBJECT_STORAGE',
};
const digest = (value: string) => createHash('sha256').update(value, 'utf8').digest();

/** A short sliding window: at most `limit` hits in `ms`. */
class Window {
  private hits: number[] = [];
  allow(limit: number, ms: number, now: number): boolean {
    this.hits = this.hits.filter((t) => now - t < ms);
    if (this.hits.length >= limit) return false;
    this.hits.push(now);
    return true;
  }
}

/**
 * Receives the reports the backup jobs send about their own runs. Each job holds its own token, valid only for its own backup
 * type, so one job cannot write the other's history. The token is not a platform credential, a database password or a backup
 * key, and it opens exactly one route that only writes: nothing here can read history back.
 */
@Injectable()
export class BackupReportsService {
  private readonly failedByAddress = new Map<string, Window>();
  private readonly byType = new Map<BackupType, Window>();

  constructor(@Inject(PrismaService) private readonly prisma: PrismaService) {}

  /** Which backup type this token may report for, or null. Both tokens must be set, long, and different, or none is accepted. */
  authenticate(header: string | undefined): BackupType | null {
    const match = /^Bearer ([A-Za-z0-9._~+/=-]{32,200})$/.exec(header ?? '');
    if (!match) return null;
    const configured = BACKUP_TYPES.map(
      (type) => [type, process.env[TOKEN_ENV[type]] ?? ''] as const,
    );
    if (
      configured.some(([, token]) => token.length < 32) ||
      configured[0]![1] === configured[1]![1]
    )
      return null;
    const given = digest(match[1]!);
    let found: BackupType | null = null;
    for (const [type, token] of configured) if (timingSafeEqual(given, digest(token))) found = type; // compare all: no early exit
    return found;
  }

  /** Counts a refused attempt against its address. Returns false once an address has used up its allowance. */
  allowAttempt(address: string, now = Date.now()): boolean {
    if (this.failedByAddress.size > 5000) this.failedByAddress.clear();
    const window = this.failedByAddress.get(address) ?? new Window();
    this.failedByAddress.set(address, window);
    return window.allow(20, 60_000, now);
  }

  /** At most this many accepted reports per minute for one backup type. Two jobs send a handful a day. */
  allowReport(type: BackupType, now = Date.now()): boolean {
    const window = this.byType.get(type) ?? new Window();
    this.byType.set(type, window);
    return window.allow(60, 60_000, now);
  }

  async submit(
    authorized: BackupType,
    body: unknown,
    now = new Date(),
  ): Promise<{ duplicate: boolean }> {
    const report = parseBackupReport(body, now);
    if (report.type !== authorized) throw new HttpException({ code: 'WRONG_BACKUP_TYPE' }, 403);
    return report.phase === 'START' ? this.start(report) : this.finish(report);
  }

  /** A start report creates the run once; a repeat, or one arriving after the finish, changes nothing. */
  private async start(r: BackupReport) {
    const rows = await this.prisma.db.$executeRaw`
      INSERT INTO backup_runs (run_id, backup_type, status, trigger, started_at, reported_at)
      VALUES (${r.runId}, ${r.type}, 'RUNNING', ${r.trigger}, ${r.startedAt}, now())
      ON CONFLICT (backup_type, run_id) DO NOTHING`;
    return { duplicate: rows === 0 };
  }

  /**
   * A finish report completes a running row, or creates the row when the start never arrived. A row that is already finished is
   * never overwritten: the same report again is accepted as a duplicate, a different one is refused.
   */
  private async finish(r: BackupReport) {
    const size = r.sizeBytes === null ? null : BigInt(r.sizeBytes);
    const rows = await this.prisma.db.$queryRaw<{ id: string }[]>`
      INSERT INTO backup_runs (run_id, backup_type, status, trigger, started_at, completed_at, duration_ms, size_bytes, object_count,
        artifact_reference, artifact_sha256, integrity_status, encryption_status, failure_category, reported_at)
      VALUES (${r.runId}, ${r.type}, ${r.status}, ${r.trigger}, ${r.startedAt}, ${r.completedAt}, ${r.durationMs}::int, ${size}::bigint,
        ${r.objectCount}::int, ${r.artifactReference}, ${r.artifactSha256}, ${r.integrity}, ${r.encryption}, ${r.failureCategory}, now())
      ON CONFLICT (backup_type, run_id) DO UPDATE SET
        status = EXCLUDED.status, trigger = COALESCE(backup_runs.trigger, EXCLUDED.trigger), completed_at = EXCLUDED.completed_at,
        duration_ms = EXCLUDED.duration_ms, size_bytes = EXCLUDED.size_bytes, object_count = EXCLUDED.object_count,
        artifact_reference = EXCLUDED.artifact_reference, artifact_sha256 = EXCLUDED.artifact_sha256,
        integrity_status = EXCLUDED.integrity_status, encryption_status = EXCLUDED.encryption_status,
        failure_category = EXCLUDED.failure_category, reported_at = now()
      WHERE backup_runs.status = 'RUNNING'
      RETURNING id`;
    if (rows.length > 0) return { duplicate: false };
    const existing = await this.prisma.db.backupRun.findUnique({
      where: { backupType_runId: { backupType: r.type, runId: r.runId } },
    });
    const same =
      existing &&
      existing.status === r.status &&
      existing.completedAt?.getTime() === r.completedAt?.getTime() &&
      (existing.sizeBytes === null ? null : Number(existing.sizeBytes)) === r.sizeBytes &&
      existing.objectCount === r.objectCount &&
      existing.artifactReference === r.artifactReference &&
      existing.artifactSha256 === r.artifactSha256 &&
      existing.integrityStatus === r.integrity &&
      existing.encryptionStatus === r.encryption &&
      existing.failureCategory === r.failureCategory;
    if (same) return { duplicate: true };
    throw new ConflictException({ code: 'REPORT_CONFLICT' });
  }
}

export { ReportRejected };
