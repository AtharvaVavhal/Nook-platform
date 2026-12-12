/**
 * Encrypted snapshots of the resident photograph bucket (see docs/resident-portal/ONBOARDING_V2.md, "Photograph backups").
 *
 *   backup   read every photograph and agreement document (agreements/) from PHOTO_STORAGE_*, write ONE complete encrypted snapshot, then delete snapshots older
 *            than 6 days (--days, at most 7).                         needs: AGE_RECIPIENTS (public), a destination
 *   verify   decrypt a snapshot and compare it with resident_photos and resident_agreements: every live photograph and every agreement
 *            document present and matching its recorded SHA-256.
 *            Read-only.                           needs: --identity FILE (private; operator's machine), DATABASE_URL, a destination
 *   prune    delete snapshots older than 7 days.  needs: a destination
 *   restore  write a snapshot's objects back into PHOTO_STORAGE_*. Refuses any bucket not named test/nonprod/staging/sandbox/
 *            restore unless --confirm-production-bucket <exact bucket name> is given.
 *
 * Destination: a private backup bucket (BACKUP_STORAGE_BUCKET, _ACCESS_KEY_ID, _SECRET_ACCESS_KEY, _ENDPOINT) or, for drills,
 * a directory (--dest-dir DIR). Options: --snapshot KEY|latest   --days N (default 6, never above 7)
 * Prints counts and opaque keys only. Credentials, the identity file and photograph bytes are never printed.
 */
import { mkdir, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, join, resolve, sep } from 'node:path';
import pg from 'pg';
import {
  newRunId,
  reportTarget,
  sendReport,
  warnNotDelivered,
  type FailureCategory,
} from '../../apps/api/src/backup-reporting/backup-report.client.js';
import {
  BACKUP_MAX_DAYS,
  BACKUP_RETENTION_DAYS,
  SNAPSHOT_PREFIX,
  ageDecrypt,
  ageEncrypt,
  agreementsAreClean,
  compareAgreements,
  compareSnapshot,
  comparisonIsClean,
  createSnapshot,
  expiredSnapshots,
  unpackSnapshot,
  type AgreementRow,
  type PhotoRow,
} from '../../apps/api/src/resident-self/photo.backup.ts';
import {
  contentTypeForKey,
  photoStorageFromEnv,
  type PhotoStorage,
  type StoredObject,
} from '../../apps/api/src/resident-self/photo.storage.ts';

class DirStorage implements PhotoStorage {
  constructor(private readonly root: string) {}
  private path(key: string) {
    const full = resolve(this.root, key);
    if (!full.startsWith(resolve(this.root) + sep)) throw new Error('key escapes the directory');
    return full;
  }
  async put(key: string, body: Buffer) {
    await mkdir(dirname(this.path(key)), { recursive: true, mode: 0o700 });
    await writeFile(this.path(key), body, { mode: 0o600 });
  }
  async get(key: string) {
    return readFile(this.path(key)).catch(() => null);
  }
  async delete(key: string) {
    await rm(this.path(key), { force: true });
  }
  async list(prefix: string): Promise<StoredObject[]> {
    const dir = this.path(prefix);
    const names = await readdir(dir).catch(() => [] as string[]);
    const out: StoredObject[] = [];
    for (const n of names)
      out.push({ key: prefix + n, lastModified: (await stat(join(dir, n))).mtime });
    return out;
  }
}

const argv = process.argv.slice(2);
const command = argv[0];
const flag = (name: string) => {
  const i = argv.indexOf(name);
  return i >= 0 ? argv[i + 1] : undefined;
};
class Stop extends Error {}
const fail = (message: string): never => {
  throw new Stop(message);
};

try {
  const days = flag('--days') === undefined ? BACKUP_RETENTION_DAYS : Number(flag('--days'));
  if (!Number.isInteger(days) || days < 1 || days > BACKUP_MAX_DAYS)
    fail(`--days must be a whole number from 1 to ${BACKUP_MAX_DAYS}`);

  function destination(): PhotoStorage {
    const dir = flag('--dest-dir');
    if (dir) return new DirStorage(dir);
    const e = process.env;
    const s = photoStorageFromEnv({
      PHOTO_STORAGE_BUCKET: e.BACKUP_STORAGE_BUCKET,
      PHOTO_STORAGE_ACCESS_KEY_ID: e.BACKUP_STORAGE_ACCESS_KEY_ID,
      PHOTO_STORAGE_SECRET_ACCESS_KEY: e.BACKUP_STORAGE_SECRET_ACCESS_KEY,
      PHOTO_STORAGE_ENDPOINT: e.BACKUP_STORAGE_ENDPOINT,
      PHOTO_STORAGE_REGION: e.BACKUP_STORAGE_REGION,
    });
    if (!s) fail('set BACKUP_STORAGE_* (a private backup bucket) or pass --dest-dir');
    if (
      process.env.BACKUP_STORAGE_BUCKET &&
      process.env.BACKUP_STORAGE_BUCKET === process.env.PHOTO_STORAGE_BUCKET &&
      !/(test|nonprod|staging|sandbox)/i.test(process.env.BACKUP_STORAGE_BUCKET)
    )
      fail('the backup destination must not be the photograph bucket itself');
    return s!;
  }

  async function pickSnapshot(dest: PhotoStorage): Promise<string> {
    const wanted = flag('--snapshot') ?? 'latest';
    const keys = (await dest.list(SNAPSHOT_PREFIX)).map((o) => o.key).sort();
    if (wanted === 'latest') return keys.at(-1) ?? fail('there is no snapshot');
    return keys.includes(wanted) ? wanted : fail('that snapshot does not exist');
  }

  async function openSnapshot(dest: PhotoStorage) {
    const identity = flag('--identity') ?? fail('--identity <age identity file> is required');
    const key = await pickSnapshot(dest);
    const sealed = (await dest.get(key)) ?? fail('could not read the snapshot');
    return { key, entries: unpackSnapshot(await ageDecrypt(identity)(sealed)) };
  }

  if (command === 'backup') {
    // The run reports itself to the Nook API (best effort, bounded). A reporting problem never changes this job's result.
    const target = reportTarget(process.env);
    const runId = newRunId();
    const startedAt = new Date();
    const trigger = ['SCHEDULED', 'MANUAL'].includes(process.env.BACKUP_RUN_TRIGGER ?? '')
      ? process.env.BACKUP_RUN_TRIGGER
      : undefined;
    const common = {
      schemaVersion: 1,
      runId,
      type: 'OBJECT_STORAGE',
      startedAt: startedAt.toISOString(),
      ...(trigger ? { trigger } : {}),
    };
    const started = sendReport(target, { ...common, phase: 'START' });
    const finish = async (body: Record<string, unknown>) => {
      const outcomes = await Promise.race([
        Promise.all([
          started,
          sendReport(target, {
            ...common,
            phase: 'FINISH',
            completedAt: new Date().toISOString(),
            ...body,
          }),
        ]),
        new Promise<'timeout'[]>((resolve) =>
          setTimeout(() => resolve(['timeout', 'timeout']), 12_000),
        ),
      ]);
      for (const outcome of outcomes) warnNotDelivered(outcome);
    };
    try {
      const source = photoStorageFromEnv() ?? fail('PHOTO_STORAGE_* is not configured');
      const recipients = (process.env.AGE_RECIPIENTS ?? '').split(/[\s,]+/).filter(Boolean);
      const result = await createSnapshot(
        source!,
        destination(),
        ageEncrypt(recipients),
        new Date(),
        days,
      );
      console.log(JSON.stringify({ command, ...result }));
      await finish({
        status: 'SUCCESS',
        sizeBytes: result.encryptedBytes,
        objectCount: result.objects,
        artifactReference: result.snapshotKey.slice(result.snapshotKey.lastIndexOf('/') + 1),
        encryption: 'ENCRYPTED',
        // The job has no integrity check of its own; restoring and comparing is the separate verify command.
        integrity: 'NOT_CHECKED',
      });
    } catch (error) {
      const message =
        error instanceof Stop ? error.message : String((error as Error)?.message ?? error);
      const category: FailureCategory =
        error instanceof Stop
          ? 'CONFIGURATION'
          : /age|encrypt/i.test(message)
            ? 'DUMP_OR_ENCRYPTION_FAILED'
            : 'STORAGE_UNAVAILABLE';
      await finish({ status: 'FAILED', failureCategory: category });
      throw error;
    }
  } else if (command === 'prune') {
    const dest = destination();
    const old = expiredSnapshots(
      (await dest.list(SNAPSHOT_PREFIX)).map((o) => o.key),
      new Date(),
      days,
    );
    for (const key of old) await dest.delete(key);
    console.log(JSON.stringify({ command, pruned: old }));
  } else if (command === 'verify') {
    const url = process.env.DATABASE_URL ?? fail('DATABASE_URL is required');
    const { key, entries } = await openSnapshot(destination());
    const client = new pg.Client({ connectionString: url });
    await client.connect();
    try {
      const rows = (
        await client.query('SELECT object_key, thumb_key, sha256, removed_at FROM resident_photos')
      ).rows as PhotoRow[];
      const c = compareSnapshot(entries, rows);
      const documents = (
        await client.query('SELECT document_key, document_sha256 FROM resident_agreements')
      ).rows as AgreementRow[];
      const a = compareAgreements(entries, documents);
      console.log(
        JSON.stringify({
          command,
          snapshot: key,
          objects: entries.length,
          matching: c.matching,
          missing: c.missing.length,
          mismatched: c.mismatched.length,
          missingThumbnails: c.missingThumbnails.length,
          unreferenced: c.unreferenced.length,
          removedButPresent: c.removedButPresent.length,
          agreementDocuments: documents.length,
          agreementsMatching: a.matching,
          agreementsMissing: a.missing.length,
          agreementsMismatched: a.mismatched.length,
          clean: comparisonIsClean(c) && agreementsAreClean(a),
        }),
      );
      process.exitCode = comparisonIsClean(c) && agreementsAreClean(a) ? 0 : 1;
    } finally {
      await client.end();
    }
  } else if (command === 'restore') {
    const target =
      photoStorageFromEnv() ??
      fail('PHOTO_STORAGE_* (the bucket to restore INTO) is not configured');
    const bucket = process.env.PHOTO_STORAGE_BUCKET ?? '';
    if (
      !/(test|nonprod|staging|sandbox|restore)/i.test(bucket) &&
      flag('--confirm-production-bucket') !== bucket
    )
      fail(
        'refusing to restore into a bucket not named test/nonprod/staging/sandbox/restore without --confirm-production-bucket <exact name>',
      );
    const { key, entries } = await openSnapshot(destination());
    for (const e of entries) await target!.put(e.key, e.bytes, contentTypeForKey(e.key));
    console.log(JSON.stringify({ command, snapshot: key, restored: entries.length }));
  } else {
    fail('usage: photo-backup.ts backup|verify|prune|restore (see the header of this file)');
  }
} catch (error) {
  // A refused setting prints one STOP line and exits 1, exactly as before.
  if (error instanceof Stop) {
    console.error(`STOP: ${error.message}`);
    process.exit(1);
  }
  throw error;
}
