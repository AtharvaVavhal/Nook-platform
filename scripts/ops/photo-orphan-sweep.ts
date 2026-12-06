/**
 * Finds resident photograph objects that no database row refers to, and deletes them only with --apply.
 *
 *   DATABASE_URL=... PHOTO_STORAGE_*=... node --import tsx scripts/ops/photo-orphan-sweep.ts [--apply] [--grace-minutes N]
 *
 * Read-only by default. Needs only SELECT on resident_photos and list/delete on the photo bucket. Prints counts and
 * opaque object keys (organization and resident ids, never names or phone numbers). Credentials are never printed.
 */
import pg from 'pg';
import { findOrphans } from '../../apps/api/src/resident-self/photo.sweep.ts';
import { photoStorageFromEnv } from '../../apps/api/src/resident-self/photo.storage.ts';

const apply = process.argv.includes('--apply');
const graceIndex = process.argv.indexOf('--grace-minutes');
const graceMinutes = graceIndex >= 0 ? Number(process.argv[graceIndex + 1]) : 60;
if (!Number.isFinite(graceMinutes) || graceMinutes < 0)
  throw new Error('--grace-minutes must be a number');
const storage = photoStorageFromEnv();
if (!storage) throw new Error('PHOTO_STORAGE_* is not configured');
if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL is required');

const client = new pg.Client({ connectionString: process.env.DATABASE_URL });
await client.connect();
try {
  const rows = (
    await client.query('SELECT object_key, thumb_key FROM resident_photos WHERE removed_at IS NULL')
  ).rows as { object_key: string; thumb_key: string }[];
  const referenced = new Set(rows.flatMap((r) => [r.object_key, r.thumb_key]));
  const orphans = await findOrphans(storage, referenced, new Date(), graceMinutes * 60_000);
  console.log(
    JSON.stringify({ referencedObjects: referenced.size, orphans: orphans.length, apply }),
  );
  for (const key of orphans) {
    console.log(apply ? `delete ${key}` : `orphan ${key}`);
    if (apply) await storage.delete(key);
  }
} finally {
  await client.end();
}
