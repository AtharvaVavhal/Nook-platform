import { createHash } from 'node:crypto';
import { spawn } from 'node:child_process';
import { AGREEMENT_PREFIX } from '../agreement/agreement.rules.js';
import { PHOTO_PREFIX } from './photo.sweep.js';
import type { PhotoStorage } from './photo.storage.js';

/**
 * Encrypted snapshots of the resident photograph bucket, for recovery from losing the bucket.
 *
 * Design rules (docs/resident-portal/ONBOARDING_V2.md, "Photograph backups"):
 *  - every snapshot is COMPLETE, not incremental, so a photograph deleted today is absent from tomorrow's snapshot;
 *  - snapshots older than BACKUP_RETENTION_DAYS are deleted, so nothing is kept longer than that;
 *  - a snapshot is encrypted to public age recipients before it leaves the job; the private identity is never on the job;
 *  - nothing here runs on a request path and nothing runs automatically: an operator (or a schedule they approve) invokes it.
 */
/** The longest a snapshot may be kept. The privacy notice promises a removed photograph leaves backups within 7 days. */
export const BACKUP_MAX_DAYS = 7;
/**
 * Snapshots are deleted by the first run after they pass this age. With one run a day a snapshot can therefore live up to a day
 * longer than this, so 6 keeps the worst case at BACKUP_MAX_DAYS. A skipped run lengthens it: the heartbeat/alerting on the
 * schedule is what protects the promise, and the bucket's own 7-day expiry rule is the second safeguard.
 */
export const BACKUP_RETENTION_DAYS = 6;
export const SNAPSHOT_PREFIX = 'photo-backup/';
/** Snapshots are held in memory while they are built. Beyond this, use a streaming design instead of raising it blindly. */
export const MAX_SNAPSHOT_BYTES = 512 * 1024 * 1024;

const MAGIC = Buffer.from('NOOKPHOTOS1\n', 'utf8');

export interface SnapshotEntry {
  key: string;
  bytes: Buffer;
}

export function packSnapshot(entries: readonly SnapshotEntry[]): Buffer {
  const parts: Buffer[] = [MAGIC];
  for (const { key, bytes } of entries) {
    const name = Buffer.from(key, 'utf8');
    const head = Buffer.alloc(8);
    head.writeUInt32BE(name.length, 0);
    head.writeUInt32BE(bytes.length, 4);
    parts.push(head, name, bytes);
  }
  parts.push(Buffer.alloc(4)); // a zero-length key ends the snapshot, so a truncated file is detected
  return Buffer.concat(parts);
}

export function unpackSnapshot(buffer: Buffer): SnapshotEntry[] {
  if (buffer.length < MAGIC.length + 4 || !buffer.subarray(0, MAGIC.length).equals(MAGIC))
    throw new Error('Not a photograph snapshot');
  const entries: SnapshotEntry[] = [];
  let at = MAGIC.length;
  for (;;) {
    if (at + 4 > buffer.length) throw new Error('Snapshot is truncated');
    const keyLength = buffer.readUInt32BE(at);
    if (keyLength === 0) {
      if (at + 4 !== buffer.length) throw new Error('Snapshot has trailing data');
      return entries;
    }
    if (at + 8 + keyLength > buffer.length) throw new Error('Snapshot is truncated');
    const size = buffer.readUInt32BE(at + 4);
    const keyStart = at + 8;
    const dataStart = keyStart + keyLength;
    if (dataStart + size > buffer.length) throw new Error('Snapshot is truncated');
    entries.push({
      key: buffer.toString('utf8', keyStart, dataStart),
      bytes: Buffer.from(buffer.subarray(dataStart, dataStart + size)),
    });
    at = dataStart + size;
  }
}

const pad = (n: number, width = 2) => String(n).padStart(width, '0');
/** photo-backup/photos-20261212T031500Z.pack.age */
export function snapshotKey(now: Date): string {
  const d = now;
  const stamp = `${d.getUTCFullYear()}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}T${pad(d.getUTCHours())}${pad(d.getUTCMinutes())}${pad(d.getUTCSeconds())}Z`;
  return `${SNAPSHOT_PREFIX}photos-${stamp}.pack.age`;
}

export function snapshotTime(key: string): Date | null {
  const m = /^photo-backup\/photos-(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z\.pack\.age$/.exec(
    key,
  );
  if (!m) return null;
  const [, y, mo, d, h, mi, s] = m.map(Number) as number[];
  return new Date(Date.UTC(y!, mo! - 1, d!, h!, mi!, s!));
}

/** Snapshots older than the retention period. Anything that is not a snapshot is never returned. */
export function expiredSnapshots(
  keys: readonly string[],
  now: Date,
  days: number = BACKUP_RETENTION_DAYS,
): string[] {
  const cutoff = now.getTime() - days * 86_400_000;
  return keys.filter((k) => {
    const at = snapshotTime(k);
    return at !== null && at.getTime() < cutoff;
  });
}

export type Encrypt = (plain: Buffer) => Promise<Buffer>;
export type Decrypt = (cipher: Buffer) => Promise<Buffer>;

export interface BackupResult {
  snapshotKey: string;
  objects: number;
  plainBytes: number;
  encryptedBytes: number;
  pruned: string[];
}

/**
 * Reads every photograph object from `source`, writes one encrypted snapshot to `destination`, confirms it can be read back
 * at the stored size, then removes snapshots older than the retention period. The prune happens only after the new snapshot is
 * confirmed, so a failed run never leaves fewer recovery points than it found.
 */
export async function createSnapshot(
  source: PhotoStorage,
  destination: PhotoStorage,
  encrypt: Encrypt,
  now: Date = new Date(),
  retentionDays: number = BACKUP_RETENTION_DAYS,
): Promise<BackupResult> {
  // Photographs and agreement documents. Every snapshot is complete, so an agreement is in each one for as long as it exists.
  const listed = (await Promise.all([source.list(PHOTO_PREFIX), source.list(AGREEMENT_PREFIX)]))
    .flat()
    .map((o) => o.key)
    .sort();
  const entries: SnapshotEntry[] = [];
  let total = 0;
  for (const key of listed) {
    const bytes = await source.get(key);
    if (!bytes) continue; // removed between the listing and the read: correctly absent from the snapshot
    total += bytes.length;
    if (total > MAX_SNAPSHOT_BYTES) throw new Error('Snapshot would exceed the in-memory limit');
    entries.push({ key, bytes });
  }
  const sealed = await encrypt(packSnapshot(entries));
  const key = snapshotKey(now);
  await destination.put(key, sealed);
  const back = await destination.get(key);
  if (!back || !back.equals(sealed)) {
    await destination.delete(key).catch(() => undefined);
    throw new Error('The stored snapshot does not match what was written');
  }
  const existing = (await destination.list(SNAPSHOT_PREFIX)).map((o) => o.key);
  const pruned = expiredSnapshots(existing, now, retentionDays);
  for (const old of pruned) await destination.delete(old);
  return {
    snapshotKey: key,
    objects: entries.length,
    plainBytes: total,
    encryptedBytes: sealed.length,
    pruned,
  };
}

export interface PhotoRow {
  object_key: string;
  thumb_key: string;
  sha256: string;
  removed_at: Date | null;
}

export interface SnapshotComparison {
  matching: number;
  /** A live photograph row whose picture is not in the snapshot. */
  missing: string[];
  /** A live photograph row whose picture differs from what was recorded when it was uploaded. */
  mismatched: string[];
  /** A live row whose thumbnail is not in the snapshot. */
  missingThumbnails: string[];
  /** In the snapshot but not referenced by any live row (leftovers; the orphan sweep removes them from the bucket). */
  unreferenced: string[];
  /** The snapshot holds a picture whose row has since been removed: expected for a snapshot older than the removal. */
  removedButPresent: string[];
}

/** Restore verification: every live photograph must be present and hash to the SHA-256 recorded at upload time. */
export function compareSnapshot(
  entries: readonly SnapshotEntry[],
  rows: readonly PhotoRow[],
): SnapshotComparison {
  const byKey = new Map(entries.map((e) => [e.key, e.bytes]));
  const result: SnapshotComparison = {
    matching: 0,
    missing: [],
    mismatched: [],
    missingThumbnails: [],
    unreferenced: [],
    removedButPresent: [],
  };
  const live = new Set<string>();
  for (const row of rows) {
    if (row.removed_at) {
      if (byKey.has(row.object_key)) result.removedButPresent.push(row.object_key);
      if (byKey.has(row.thumb_key)) result.removedButPresent.push(row.thumb_key);
      continue;
    }
    live.add(row.object_key);
    live.add(row.thumb_key);
    const picture = byKey.get(row.object_key);
    if (!picture) result.missing.push(row.object_key);
    else if (createHash('sha256').update(picture).digest('hex') !== row.sha256)
      result.mismatched.push(row.object_key);
    else result.matching += 1;
    if (!byKey.has(row.thumb_key)) result.missingThumbnails.push(row.thumb_key);
  }
  for (const e of entries)
    if (
      !e.key.startsWith(AGREEMENT_PREFIX) &&
      !live.has(e.key) &&
      !result.removedButPresent.includes(e.key)
    )
      result.unreferenced.push(e.key);
  return result;
}

export interface AgreementRow {
  document_key: string;
  document_sha256: string;
}

export interface AgreementComparison {
  matching: number;
  /** A recorded agreement document that is not in the snapshot. Never expected: agreements are not deleted. */
  missing: string[];
  /** A document whose bytes no longer hash to the SHA-256 recorded when it was issued. */
  mismatched: string[];
}

/** Restore verification for agreements: every document, whatever the agreement's status, must be present and hash to its recorded SHA-256. */
export function compareAgreements(
  entries: readonly SnapshotEntry[],
  rows: readonly AgreementRow[],
): AgreementComparison {
  const byKey = new Map(entries.map((e) => [e.key, e.bytes]));
  const result: AgreementComparison = { matching: 0, missing: [], mismatched: [] };
  for (const row of rows) {
    const bytes = byKey.get(row.document_key);
    if (!bytes) result.missing.push(row.document_key);
    else if (createHash('sha256').update(bytes).digest('hex') !== row.document_sha256)
      result.mismatched.push(row.document_key);
    else result.matching += 1;
  }
  return result;
}

export const agreementsAreClean = (c: AgreementComparison) =>
  c.missing.length === 0 && c.mismatched.length === 0;

export const comparisonIsClean = (c: SnapshotComparison) =>
  c.missing.length === 0 && c.mismatched.length === 0 && c.missingThumbnails.length === 0;

/** age(1) with public recipients only. The private identity is used only by `ageDecrypt`, on the operator's own machine. */
export function ageEncrypt(recipients: readonly string[]): Encrypt {
  if (recipients.length === 0 || recipients.some((r) => !/^age1[0-9a-z]{50,}$/.test(r)))
    throw new Error('AGE_RECIPIENTS must hold one or more public age recipients (age1...)');
  return (plain) => runAge(['--encrypt', ...recipients.flatMap((r) => ['-r', r])], plain);
}

export function ageDecrypt(identityFile: string): Decrypt {
  return (cipher) => runAge(['--decrypt', '-i', identityFile], cipher);
}

function runAge(args: string[], input: Buffer): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const child = spawn('age', args, { stdio: ['pipe', 'pipe', 'pipe'] });
    const out: Buffer[] = [];
    let failed = '';
    child.stdout.on('data', (c: Buffer) => out.push(c));
    child.stderr.on('data', (c: Buffer) => (failed += c.toString().slice(0, 200)));
    child.on('error', () => reject(new Error('age is not installed or could not be started')));
    child.on('close', (code) =>
      code === 0
        ? resolve(Buffer.concat(out))
        : reject(new Error(`age failed (${code}): ${failed.trim()}`)),
    );
    child.stdin.on('error', () => undefined);
    child.stdin.end(input);
  });
}
