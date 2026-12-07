/* eslint-disable @typescript-eslint/no-explicit-any -- fixture SQL rows and CLI output */
import './helpers/preflight.js';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { seedBillingOrg, seedStay } from './helpers/billing-fixtures.js';
import { withMigratorClient } from './helpers/db.js';
import {
  compareSnapshot,
  comparisonIsClean,
  createSnapshot,
  SNAPSHOT_PREFIX,
  unpackSnapshot,
  type PhotoRow,
} from '../../src/resident-self/photo.backup.js';
import {
  MemoryPhotoStorage,
  photoStorageFromEnv,
  type PhotoStorage,
} from '../../src/resident-self/photo.storage.js';

/**
 * Photograph backups against a real database. In memory by default. With PHOTO_STORAGE_LIVE_TEST=1 (and PHOTO_STORAGE_* set to a
 * bucket named test/nonprod/staging/sandbox) it uses real Cloudflare R2 and also drives the operator CLI with real age.
 */
const sql = (query: string, values: unknown[] = []) =>
  withMigratorClient(async (c) => (await c.query(query, values)).rows);
const live = process.env.PHOTO_STORAGE_LIVE_TEST === '1';
if (live && !/(test|nonprod|staging|sandbox)/i.test(process.env.PHOTO_STORAGE_BUCKET ?? ''))
  throw new Error('Refusing to run against a bucket whose name does not mark it non-production');
const storage: PhotoStorage = (live && photoStorageFromEnv()) || new MemoryPhotoStorage();
const reverse = async (b: Buffer) => Buffer.from(b).reverse();
const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex');
const day = 86_400_000;
const touched: string[] = [];

test.after(async () => {
  if (!live) return;
  for (const prefix of [...touched.map((o) => `residents/${o}/`), SNAPSHOT_PREFIX])
    for (const o of await storage.list(prefix)) await storage.delete(o.key);
});

async function photo(orgId: string, residentId: string, name: string, bytes: Buffer) {
  const objectKey = `residents/${orgId}/${residentId}/${name}.jpg`;
  const thumbKey = `residents/${orgId}/${residentId}/${name}-thumb.jpg`;
  await storage.put(objectKey, bytes);
  await storage.put(thumbKey, Buffer.from(`thumb-${name}`));
  await sql(
    `INSERT INTO resident_photos(resident_id, organization_id, object_key, thumb_key, bytes, thumb_bytes, width, height, sha256, updated_at)
     VALUES ($1,$2,$3,$4,$5,10,512,512,$6, now())`,
    [residentId, orgId, objectKey, thumbKey, bytes.length, sha(bytes)],
  );
  return { objectKey, thumbKey };
}
const rows = async (orgId: string) =>
  (await sql(
    'SELECT object_key, thumb_key, sha256, removed_at FROM resident_photos WHERE organization_id=$1',
    [orgId],
  )) as PhotoRow[];
const entriesOf = async (dest: PhotoStorage, key: string) =>
  unpackSnapshot(await reverse((await dest.get(key))!));
const forOrg = (entries: { key: string }[], orgId: string) =>
  entries.filter((e) => e.key.startsWith(`residents/${orgId}/`)) as any[];

test('snapshot of real photograph rows verifies clean; a removed photograph is absent from the next snapshot; corruption is caught', async () => {
  const org = await seedBillingOrg();
  touched.push(org.orgId);
  const start = new Date('2024-06-01T00:00:00+05:30');
  const a = await seedStay(org, { name: 'Backup One', price: '6000.00', checkInAt: start });
  const b = await seedStay(org, { name: 'Backup Two', price: '6000.00', checkInAt: start });
  const picA = Buffer.from('synthetic-picture-A'.repeat(50));
  const picB = Buffer.from('synthetic-picture-B'.repeat(50));
  const pa = await photo(org.orgId, a.resident, 'a', picA);
  const pb = await photo(org.orgId, b.resident, 'b', picB);
  const dest = new MemoryPhotoStorage();

  const t0 = new Date(Date.now() - 2 * day);
  const first = await createSnapshot(storage, dest, reverse, t0);
  const e1 = forOrg(await entriesOf(dest, first.snapshotKey), org.orgId);
  assert.equal(e1.length, 4);
  const clean = compareSnapshot(e1, await rows(org.orgId));
  assert.equal(comparisonIsClean(clean), true);
  assert.equal(clean.matching, 2);

  // Resident A's photograph is removed the way the service removes it: objects deleted, row marked removed.
  await storage.delete(pa.objectKey);
  await storage.delete(pa.thumbKey);
  await sql('UPDATE resident_photos SET removed_at = now() WHERE resident_id=$1', [a.resident]);
  const second = await createSnapshot(storage, dest, reverse, new Date(t0.getTime() + day));
  const e2 = forOrg(await entriesOf(dest, second.snapshotKey), org.orgId);
  assert.deepEqual(e2.map((e: any) => e.key).sort(), [pb.objectKey, pb.thumbKey].sort());
  const after = compareSnapshot(e2, await rows(org.orgId));
  assert.equal(comparisonIsClean(after), true);
  assert.deepEqual(
    after.removedButPresent,
    [],
    'the removed photograph is not in the newer snapshot',
  );
  // The OLDER snapshot, compared with today's rows, shows exactly what removal means for old backups.
  assert.deepEqual(
    compareSnapshot(e1, await rows(org.orgId)).removedButPresent.sort(),
    [pa.objectKey, pa.thumbKey].sort(),
  );

  // Seven days on, the snapshot that still held the removed photograph has been deleted.
  const third = await createSnapshot(storage, dest, reverse, new Date(t0.getTime() + 7 * day));
  assert.ok(third.pruned.includes(first.snapshotKey));
  assert.equal(
    (await dest.list(SNAPSHOT_PREFIX)).some((o) => o.key === first.snapshotKey),
    false,
  );

  // A damaged or missing object is reported by restore verification.
  const damaged = e2.map((e: any) =>
    e.key === pb.objectKey ? { ...e, bytes: Buffer.from('damaged') } : e,
  );
  assert.deepEqual(compareSnapshot(damaged, await rows(org.orgId)).mismatched, [pb.objectKey]);
  assert.deepEqual(compareSnapshot([], await rows(org.orgId)).missing, [pb.objectKey]);
});

const hasAge =
  spawnSync('age', ['--version']).status === 0 &&
  spawnSync('age-keygen', ['--version']).status === 0;
test(
  'operator CLI with real age and real R2: backup, verify against the database, drill restore, prune',
  { skip: !live ? 'live R2 only (PHOTO_STORAGE_LIVE_TEST=1)' : !hasAge && 'age is not installed' },
  async () => {
    const org = await seedBillingOrg();
    touched.push(org.orgId);
    const a = await seedStay(org, {
      name: 'Cli One',
      price: '6000.00',
      checkInAt: new Date('2024-06-01T00:00:00+05:30'),
    });
    const pic = Buffer.from('synthetic-cli-picture'.repeat(40));
    const p = await photo(org.orgId, a.resident, 'cli', pic);
    const dir = mkdtempSync(join(tmpdir(), 'nook-backup-drill-'));
    const identity = join(dir, 'identity.txt');
    execFileSync('age-keygen', ['-o', identity], { stdio: 'pipe' });
    const recipient = execFileSync('age-keygen', ['-y', identity]).toString().trim();
    const env = {
      ...process.env,
      AGE_RECIPIENTS: recipient,
      BACKUP_STORAGE_BUCKET: process.env.PHOTO_STORAGE_BUCKET,
      BACKUP_STORAGE_ACCESS_KEY_ID: process.env.PHOTO_STORAGE_ACCESS_KEY_ID,
      BACKUP_STORAGE_SECRET_ACCESS_KEY: process.env.PHOTO_STORAGE_SECRET_ACCESS_KEY,
      BACKUP_STORAGE_ENDPOINT: process.env.PHOTO_STORAGE_ENDPOINT,
    };
    const cli = (args: string[], extra: Record<string, string> = {}) => {
      const r = spawnSync(
        'node',
        ['--import', 'tsx', '../../scripts/ops/photo-backup.ts', ...args],
        {
          env: { ...env, ...extra },
          encoding: 'utf8',
        },
      );
      return { status: r.status, out: r.stdout.trim(), err: r.stderr.trim() };
    };
    const json = (r: { out: string }) => JSON.parse(r.out.split('\n').at(-1)!);

    // Backup to a second location (a directory) and to the bucket's snapshot prefix.
    const toDir = cli(['backup', '--dest-dir', dir]);
    assert.equal(toDir.status, 0, toDir.err);
    assert.ok(json(toDir).objects >= 2);
    const toBucket = cli(['backup']);
    assert.equal(toBucket.status, 0, toBucket.err);
    const key = json(toBucket).snapshotKey as string;
    const sealed = (await storage.get(key))!;
    assert.equal(
      sealed.includes(Buffer.from('synthetic-cli-picture')),
      false,
      'the stored snapshot is encrypted',
    );

    // Verification needs the private identity; without it nothing can be read.
    const noIdentity = cli(['verify']);
    assert.notEqual(noIdentity.status, 0);
    const verified = cli(['verify', '--identity', identity]);
    const summary = json(verified);
    assert.equal(summary.missing, 0);
    assert.equal(summary.mismatched, 0);
    assert.ok(summary.matching >= 1);

    // Drill restore: lose the object, restore it from the snapshot, and the bytes are identical.
    await storage.delete(p.objectKey);
    assert.equal(await storage.get(p.objectKey), null);
    const refused = cli(['restore', '--identity', identity], {
      PHOTO_STORAGE_BUCKET: 'nook-photos-production',
    });
    assert.notEqual(refused.status, 0, 'a production-named bucket is refused');
    assert.match(refused.err, /refusing to restore/);
    const restored = cli(['restore', '--identity', identity]);
    assert.equal(restored.status, 0, restored.err);
    assert.ok((await storage.get(p.objectKey))!.equals(pic));

    // Retention is capped at seven days.
    assert.notEqual(cli(['prune', '--days', '8']).status, 0);
    const pruned = cli(['prune', '--days', '7']);
    assert.equal(pruned.status, 0, pruned.err);
    assert.deepEqual(json(pruned).pruned, []);
    assert.equal(json(cli(['prune', '--days', '7'])).pruned.length, 0);
    assert.doesNotMatch(
      `${toDir.out}${toDir.err}${toBucket.out}${toBucket.err}${verified.out}`,
      new RegExp(process.env.PHOTO_STORAGE_SECRET_ACCESS_KEY!.slice(0, 12)),
    );
  },
);
