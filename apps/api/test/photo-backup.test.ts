import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import {
  ageDecrypt,
  ageEncrypt,
  compareSnapshot,
  comparisonIsClean,
  createSnapshot,
  expiredSnapshots,
  packSnapshot,
  snapshotKey,
  snapshotTime,
  unpackSnapshot,
} from '../src/resident-self/photo.backup.js';
import { MemoryPhotoStorage } from '../src/resident-self/photo.storage.js';

const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex');
const reverse = async (b: Buffer) => Buffer.from(b).reverse(); // stands in for encryption in the logic tests
const day = 86_400_000;

test('snapshot format round-trips and detects truncation, trailing bytes and foreign files', () => {
  const entries = [
    { key: 'residents/o/r/a.jpg', bytes: Buffer.from('picture-one') },
    { key: 'residents/o/r/a-thumb.jpg', bytes: Buffer.alloc(0) },
    { key: 'residents/o/r/ünï.jpg', bytes: Buffer.from([0, 1, 2, 255]) },
  ];
  const packed = packSnapshot(entries);
  assert.deepEqual(unpackSnapshot(packed), entries);
  assert.deepEqual(unpackSnapshot(packSnapshot([])), []);
  for (const cut of [1, 5, 20, packed.length - 1])
    assert.throws(
      () => unpackSnapshot(packed.subarray(0, packed.length - cut)),
      /truncated|Not a photograph/,
    );
  assert.throws(() => unpackSnapshot(Buffer.concat([packed, Buffer.from('x')])), /trailing/);
  assert.throws(() => unpackSnapshot(Buffer.from('not a snapshot at all')), /Not a photograph/);
});

test('snapshot names carry their time; only snapshots older than the period are expired', () => {
  const now = new Date('2026-12-20T10:00:00Z');
  const key = snapshotKey(now);
  assert.equal(key, 'photo-backup/photos-20261220T100000Z.pack.age');
  assert.equal(snapshotTime(key)?.toISOString(), now.toISOString());
  const keys = [
    snapshotKey(new Date(now.getTime() - 8 * day)),
    snapshotKey(new Date(now.getTime() - 7 * day - 1000)),
    snapshotKey(new Date(now.getTime() - 7 * day + 1000)),
    snapshotKey(new Date(now.getTime() - day)),
    'photo-backup/notes.txt',
    'residents/o/r/a.jpg',
    'photo-backup/photos-bad.pack.age',
  ];
  assert.deepEqual(expiredSnapshots(keys, now, 7), [keys[0], keys[1]]);
  assert.deepEqual(
    expiredSnapshots(keys, now),
    [keys[0], keys[1], keys[2]],
    'the default is 6 days',
  );
  assert.deepEqual(
    expiredSnapshots(keys, now, 1),
    [keys[0], keys[1], keys[2]],
    'exactly one day old is not older than one day',
  );
  assert.equal(snapshotTime('residents/o/r/a.jpg'), null);
});

test('a deleted photograph is absent from the next snapshot, and old snapshots are pruned after the new one is confirmed', async () => {
  const source = new MemoryPhotoStorage();
  const dest = new MemoryPhotoStorage();
  await source.put('residents/o/1/a.jpg', Buffer.from('one'));
  await source.put('residents/o/1/a-thumb.jpg', Buffer.from('t1'));
  await source.put('residents/o/2/b.jpg', Buffer.from('two'));
  const t0 = new Date('2026-12-10T00:00:00Z');
  const first = await createSnapshot(source, dest, reverse, t0);
  assert.equal(first.objects, 3);
  assert.equal(first.encryptedBytes > 0, true);
  // The resident removes photograph 1 (the service deletes the objects).
  await source.delete('residents/o/1/a.jpg');
  await source.delete('residents/o/1/a-thumb.jpg');
  const second = await createSnapshot(source, dest, reverse, new Date(t0.getTime() + day));
  assert.equal(second.objects, 1);
  const latest = unpackSnapshot(await reverse((await dest.get(second.snapshotKey))!));
  assert.deepEqual(
    latest.map((e) => e.key),
    ['residents/o/2/b.jpg'],
  );
  assert.deepEqual(second.pruned, [], 'the first snapshot is still inside the period');
  // 7 days after the first snapshot (6-day cutoff, daily runs: at most 7 days in all) the snapshot that held it is gone: nothing keeps a deleted photograph past the period.
  const third = await createSnapshot(source, dest, reverse, new Date(t0.getTime() + 7 * day));
  assert.deepEqual(third.pruned, [first.snapshotKey]);
  const remaining = (await dest.list('photo-backup/')).map((o) => o.key);
  assert.equal(remaining.includes(first.snapshotKey), false);
  assert.equal(remaining.length, 2);
});

test('a failed backup deletes nothing: no pruning when encryption or the write check fails', async () => {
  const source = new MemoryPhotoStorage();
  const dest = new MemoryPhotoStorage();
  await source.put('residents/o/1/a.jpg', Buffer.from('one'));
  const old = snapshotKey(new Date('2026-12-01T00:00:00Z'));
  await dest.put(old, Buffer.from('previous recovery point'));
  const now = new Date('2026-12-20T00:00:00Z');
  await assert.rejects(
    createSnapshot(
      source,
      dest,
      async () => {
        throw new Error('age failed');
      },
      now,
    ),
    /age failed/,
  );
  assert.ok(await dest.get(old), 'the older recovery point survives a failed run');
  const lying: MemoryPhotoStorage = new MemoryPhotoStorage();
  const put = lying.put.bind(lying);
  lying.put = async (k, b) => put(k, Buffer.concat([b, Buffer.from('x')])); // stored bytes differ from what was written
  await lying.put(old, Buffer.from('previous'));
  await assert.rejects(createSnapshot(source, lying, reverse, now), /does not match/);
  assert.ok(await lying.get(old));
  assert.equal((await lying.list('photo-backup/')).length, 1, 'the bad snapshot was removed again');
});

test('restore verification: matching, missing, altered, thumbnails, leftovers and removed rows', () => {
  const pic = Buffer.from('picture');
  const entries = [
    { key: 'k/a.jpg', bytes: pic },
    { key: 'k/a-t.jpg', bytes: Buffer.from('t') },
    { key: 'k/b.jpg', bytes: Buffer.from('altered') },
    { key: 'k/b-t.jpg', bytes: Buffer.from('t') },
    { key: 'k/leftover.jpg', bytes: Buffer.from('x') },
    { key: 'k/gone.jpg', bytes: Buffer.from('x') },
  ];
  const row = (o: string, t: string, hash: string, removed = false) => ({
    object_key: o,
    thumb_key: t,
    sha256: hash,
    removed_at: removed ? new Date() : null,
  });
  const c = compareSnapshot(entries, [
    row('k/a.jpg', 'k/a-t.jpg', sha(pic)),
    row('k/b.jpg', 'k/b-t.jpg', sha(Buffer.from('original'))),
    row('k/c.jpg', 'k/c-t.jpg', sha(Buffer.from('c'))),
    row('k/gone.jpg', 'k/gone-t.jpg', sha(Buffer.from('x')), true),
  ]);
  assert.equal(c.matching, 1);
  assert.deepEqual(c.mismatched, ['k/b.jpg']);
  assert.deepEqual(c.missing, ['k/c.jpg']);
  assert.deepEqual(c.missingThumbnails, ['k/c-t.jpg']);
  assert.deepEqual(c.unreferenced, ['k/leftover.jpg']);
  assert.deepEqual(c.removedButPresent, ['k/gone.jpg']);
  assert.equal(comparisonIsClean(c), false);
  assert.equal(
    comparisonIsClean(
      compareSnapshot(entries.slice(0, 2), [row('k/a.jpg', 'k/a-t.jpg', sha(pic))]),
    ),
    true,
  );
});

test('recipients must be public age keys', () => {
  for (const bad of [[], ['AGE-SECRET-KEY-1ABC'], ['not-a-key'], ['age1short']])
    assert.throws(() => ageEncrypt(bad), /public age recipients/);
});

const hasAge =
  spawnSync('age', ['--version']).status === 0 &&
  spawnSync('age-keygen', ['--version']).status === 0;
test(
  'real age: encrypted to a public key, unreadable without the identity, restores byte for byte',
  { skip: !hasAge && 'age is not installed' },
  async () => {
    const dir = mkdtempSync(join(tmpdir(), 'nook-age-'));
    const identity = join(dir, 'identity.txt');
    const other = join(dir, 'other.txt');
    execFileSync('age-keygen', ['-o', identity], { stdio: 'pipe' });
    execFileSync('age-keygen', ['-o', other], { stdio: 'pipe' });
    const recipient = execFileSync('age-keygen', ['-y', identity]).toString().trim();
    const source = new MemoryPhotoStorage();
    const dest = new MemoryPhotoStorage();
    const synthetic = Buffer.from('synthetic-photograph-bytes'.repeat(100));
    await source.put('residents/o/1/a.jpg', synthetic);
    const result = await createSnapshot(
      source,
      dest,
      ageEncrypt([recipient]),
      new Date('2026-12-12T00:00:00Z'),
    );
    const sealed = (await dest.get(result.snapshotKey))!;
    assert.equal(
      sealed.includes(Buffer.from('synthetic-photograph')),
      false,
      'plaintext is not in the stored snapshot',
    );
    await assert.rejects(ageDecrypt(other)(sealed), /age failed/);
    const restored = unpackSnapshot(await ageDecrypt(identity)(sealed));
    assert.deepEqual(restored, [{ key: 'residents/o/1/a.jpg', bytes: synthetic }]);
  },
);
