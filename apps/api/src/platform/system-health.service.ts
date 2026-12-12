import { Inject, Injectable, Optional } from '@nestjs/common';
import { loadRuntimeConfig } from '../config.js';
import { PrismaService } from '../database/prisma.service.js';
import { PHOTO_STORAGE, type PhotoStorage } from '../resident-self/photo.storage.js';
import { FRESHNESS_LABEL, type Freshness } from '../backup-reporting/backup-freshness.js';
import { BackupsService } from './backups.service.js';

export type HealthStatus =
  | 'OPERATIONAL'
  | 'DEGRADED'
  | 'UNAVAILABLE'
  | 'UNKNOWN'
  | 'NOT_CONFIGURED';

export interface HealthComponent {
  readonly key: string;
  readonly name: string;
  readonly status: HealthStatus;
  /** How long the check took. Null when nothing was measured. */
  readonly responseMs: number | null;
  readonly lastCheckedAt: string | null;
  /** The last time this process saw the component answer well. Null until it has, and after a restart. */
  readonly lastSuccessAt: string | null;
  readonly note: string | null;
}

/** Each check is given this long. A slow dependency can slow this page down by at most this much. */
export const PROBE_TIMEOUT_MS = 3000;
/** The results are reused for this long, so the page cannot be used to hammer a dependency. */
export const CACHE_MS = 30_000;
/** "Check again" is honoured at most this often. */
export const REFRESH_MIN_MS = 5000;
const SLOW_DATABASE_MS = 500;
const SLOW_HTTP_MS = 2000;
const STARTED = Date.now();

/** Pure: how a measurement becomes a status. A failure is Unavailable, a slow answer Degraded, nothing else is guessed. */
export function classify(outcome: { ok: boolean; ms: number }, slowAfterMs: number): HealthStatus {
  if (!outcome.ok) return 'UNAVAILABLE';
  return outcome.ms > slowAfterMs ? 'DEGRADED' : 'OPERATIONAL';
}

const withTimeout = <T>(work: Promise<T>): Promise<T> =>
  new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('timeout')), PROBE_TIMEOUT_MS);
    work.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error: unknown) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });

/**
 * Real checks of what Nook depends on, with bounded timeouts and a short cache. It reports what it measured and nothing
 * else: no uptime percentage, no estimate, and "Unknown" or "Not configured" where it cannot or need not check.
 */
@Injectable()
export class SystemHealthService {
  /** Replaceable in tests. */
  fetcher: typeof fetch = (input, init) => fetch(input, init);
  private cached: { at: number; value: HealthComponent[] } | null = null;
  private running: Promise<HealthComponent[]> | null = null;
  private readonly lastSuccess = new Map<string, string>();

  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Optional() @Inject(PHOTO_STORAGE) private readonly storage?: PhotoStorage | null,
    @Optional() @Inject(BackupsService) private readonly backups?: BackupsService,
  ) {}

  private async timed(run: () => Promise<boolean>): Promise<{ ok: boolean; ms: number }> {
    const started = Date.now();
    try {
      const ok = await withTimeout(run());
      return { ok, ms: Date.now() - started };
    } catch {
      return { ok: false, ms: Date.now() - started }; // never the driver's or the network's message: it can carry addresses
    }
  }

  private finish(
    key: string,
    name: string,
    status: HealthStatus,
    ms: number | null,
    note: string | null,
    checkedAt: string,
  ): HealthComponent {
    if (status === 'OPERATIONAL' || status === 'DEGRADED') this.lastSuccess.set(key, checkedAt);
    return {
      key,
      name,
      status,
      responseMs: ms,
      lastCheckedAt: checkedAt,
      lastSuccessAt: this.lastSuccess.get(key) ?? null,
      note,
    };
  }

  private async portal(
    key: string,
    name: string,
    origin: string | undefined,
    at: string,
  ): Promise<HealthComponent> {
    if (!origin)
      return this.finish(
        key,
        name,
        'NOT_CONFIGURED',
        null,
        'The address of this site is not set on the API.',
        at,
      );
    const result = await this.timed(async () => {
      const response = await this.fetcher(origin, {
        method: 'GET',
        redirect: 'manual',
        signal: AbortSignal.timeout(PROBE_TIMEOUT_MS),
      });
      await response.body?.cancel().catch(() => undefined);
      return response.status >= 200 && response.status < 400;
    });
    return this.finish(key, name, classify(result, SLOW_HTTP_MS), result.ms, null, at);
  }

  /**
   * Backup services, from what the jobs reported. Unknown until both have reported at least once; Degraded when either latest run
   * failed, is overdue or never finished. "Last success" is the older of the two jobs' last successful backups.
   */
  private async backupComponent(at: string): Promise<HealthComponent> {
    const base = { key: 'backups', name: 'Backup services', responseMs: null, lastCheckedAt: at };
    if (!this.backups)
      return {
        ...base,
        status: 'UNKNOWN',
        lastSuccessAt: null,
        note: 'Backup reports are not available.',
      };
    try {
      const s = await this.backups.summary(new Date(at));
      const parts: [string, Freshness, string | null][] = [
        ['Database', s.database.freshness, s.database.lastSuccess?.completedAt ?? null],
        ['Photos and agreements', s.photos.freshness, s.photos.lastSuccess?.completedAt ?? null],
      ];
      const bad = parts.some(
        ([, f]) => f === 'FAILED' || f === 'OVERDUE' || f === 'NO_COMPLETION_REPORT',
      );
      const unknown = parts.some(([, f]) => f === 'NEVER_REPORTED');
      const times = parts
        .map(([, , t]) => t)
        .filter((t): t is string => t !== null)
        .sort();
      return {
        ...base,
        status: bad ? 'DEGRADED' : unknown ? 'UNKNOWN' : 'OPERATIONAL',
        lastSuccessAt: parts.every(([, , t]) => t !== null) ? times[0]! : null,
        note: parts.map(([name, f]) => `${name}: ${FRESHNESS_LABEL[f]}`).join(' · '),
      };
    } catch {
      return {
        ...base,
        status: 'UNKNOWN',
        lastSuccessAt: null,
        note: 'Backup reports could not be read.',
      };
    }
  }

  private async checkAll(): Promise<HealthComponent[]> {
    const config = loadRuntimeConfig();
    const at = new Date().toISOString();
    const database = await this.timed(async () => {
      await this.prisma.db.organization.findFirst({ select: { id: true } });
      return true;
    });
    const storage = this.storage
      ? await this.timed(async () => {
          // Lists a prefix nothing uses: proves the endpoint and credentials work, reads and changes no object.
          await this.storage!.list('.nook-health-probe/');
          return true;
        })
      : null;
    const sms = config.residentSmsProvider;
    return [
      this.finish(
        'api',
        'Nook API',
        'OPERATIONAL',
        null,
        `${config.appEnv} · version ${process.env.RAILWAY_GIT_COMMIT_SHA?.slice(0, 7) ?? 'unknown'} · up ${Math.round((Date.now() - STARTED) / 1000)} s`,
        at,
      ),
      this.finish(
        'database',
        'PostgreSQL',
        classify(database, SLOW_DATABASE_MS),
        database.ms,
        null,
        at,
      ),
      await this.portal('staff', 'Staff portal', config.webOrigin, at),
      await this.portal('resident', 'Resident portal', config.residentWebOrigin, at),
      await this.portal('admin', 'Super Admin portal', config.platformWebOrigin, at),
      storage
        ? this.finish(
            'storage',
            'Object storage',
            classify(storage, SLOW_HTTP_MS),
            storage.ms,
            null,
            at,
          )
        : this.finish(
            'storage',
            'Object storage',
            'NOT_CONFIGURED',
            null,
            'No photo storage is set on the API.',
            at,
          ),

      await this.backupComponent(at),
      !sms || sms === 'disabled'
        ? this.finish(
            'notifications',
            'Notifications',
            'NOT_CONFIGURED',
            null,
            'No message provider is switched on.',
            at,
          )
        : this.finish(
            'notifications',
            'Notifications',
            'UNKNOWN',
            null,
            sms === 'mock'
              ? 'A test provider is set. It sends nothing.'
              : 'A provider is configured. Delivery is not probed, so no message is sent.',
            at,
          ),
    ];
  }

  async check(refresh = false) {
    const now = Date.now();
    const age = this.cached ? now - this.cached.at : Infinity;
    const fresh = this.cached && (refresh ? age < REFRESH_MIN_MS : age < CACHE_MS);
    if (!fresh) {
      this.running ??= this.checkAll()
        .then((value) => {
          this.cached = { at: Date.now(), value };
          return value;
        })
        .finally(() => {
          this.running = null;
        });
      await this.running;
    }
    const config = loadRuntimeConfig();
    return {
      checkedAt: new Date(this.cached!.at).toISOString(),
      cachedForSeconds: CACHE_MS / 1000,
      platform: { management: config.platformManagementEnabled === true },
      components: this.cached!.value,
    };
  }
}
