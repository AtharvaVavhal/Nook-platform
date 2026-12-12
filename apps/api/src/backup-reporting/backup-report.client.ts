// Sends a backup job's own result to the Nook API (V2.5d). Used by the photo backup job (scripts/ops/photo-backup.ts); the database job does the same in Python
// inside its supervisor, with the same contract (docs/platform/SUPERADMIN_V2_5D.md).
//
// Reporting must never get in the way of a backup: every call is bounded, retries are few, nothing here throws, and the caller's
// exit status is never changed by it. The address and the token are never printed.
import { randomUUID } from 'node:crypto';

export type ReportType = 'DATABASE' | 'OBJECT_STORAGE';
export type FailureCategory =
  | 'CONFIGURATION'
  | 'GUARD_REFUSED'
  | 'DATABASE_UNREACHABLE'
  | 'DUMP_OR_ENCRYPTION_FAILED'
  | 'PUBLICATION_FAILED'
  | 'RETENTION_FAILED'
  | 'STORAGE_UNAVAILABLE'
  | 'NOTIFICATION_FAILED'
  | 'TIMEOUT'
  | 'TERMINATED'
  | 'OTHER';

export interface ReportTarget {
  readonly url: string;
  readonly token: string;
}
export interface Delivery {
  readonly attempts?: number;
  readonly timeoutMs?: number;
  readonly retryMs?: number;
  readonly fetcher?: typeof fetch;
}

/** Why a report was not delivered, in words that cannot carry an address or a secret. */
export type Outcome =
  | 'delivered'
  | 'not-configured'
  | 'timeout'
  | 'network'
  | 'rejected'
  | 'server-error';

const PRIVATE_HOST = /^(?:[a-z0-9-]+\.)*railway\.internal$/i;

/** The address must be https, or plain http only on Railway's private network or the loopback address. */
export function reportTarget(env: NodeJS.ProcessEnv): ReportTarget | null {
  const url = env.BACKUP_REPORT_URL?.trim();
  const token = env.BACKUP_REPORT_TOKEN?.trim();
  if (!url || !token || token.length < 32 || /\s/.test(url)) return null;
  try {
    const parsed = new URL(url);
    const plainOk =
      parsed.protocol === 'http:' &&
      (PRIVATE_HOST.test(parsed.hostname) ||
        ['127.0.0.1', 'localhost', '[::1]'].includes(parsed.hostname));
    if (parsed.protocol !== 'https:' && !plainOk) return null;
    if (parsed.username || parsed.password || parsed.search || parsed.hash) return null;
    return { url: parsed.toString(), token };
  } catch {
    return null;
  }
}

/**
 * The fixed category for a photo backup error. Matches only the job's own encryption messages: a looser search for "age"
 * also matches "storage".
 */
export function photoFailureCategory(message: string): FailureCategory {
  if (/AGE_RECIPIENTS/.test(message)) return 'CONFIGURATION';
  return /^age (failed|is not installed)/.test(message)
    ? 'DUMP_OR_ENCRYPTION_FAILED'
    : 'STORAGE_UNAVAILABLE';
}

export const newRunId = () => randomUUID().replaceAll('-', '');

export async function sendReport(
  target: ReportTarget | null,
  body: Record<string, unknown>,
  options: Delivery = {},
): Promise<Outcome> {
  if (!target) return 'not-configured';
  const attempts = options.attempts ?? 2;
  const doFetch = options.fetcher ?? fetch;
  let last: Outcome = 'network';
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    if (attempt > 0) await new Promise((resolve) => setTimeout(resolve, options.retryMs ?? 1000));
    try {
      const response = await doFetch(target.url, {
        method: 'POST',
        redirect: 'manual',
        headers: { Authorization: `Bearer ${target.token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(options.timeoutMs ?? 3000),
      });
      await response.body?.cancel().catch(() => undefined);
      if (response.status === 200) return 'delivered';
      if (response.status === 429 || response.status >= 500) {
        last = 'server-error';
        continue;
      }
      return 'rejected'; // a 4xx will not change by trying again
    } catch (error) {
      last =
        (error as { name?: string }).name === 'TimeoutError' ||
        (error as { name?: string }).name === 'AbortError'
          ? 'timeout'
          : 'network';
    }
  }
  return last;
}

export const warnNotDelivered = (outcome: Outcome) => {
  if (outcome !== 'delivered' && outcome !== 'not-configured')
    console.error(
      `WARNING: the backup report was not delivered (${outcome}); the backup itself is unaffected`,
    );
};
