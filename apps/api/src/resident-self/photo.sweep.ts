import type { PhotoStorage } from './photo.storage.js';

/** Objects younger than this are left alone: an upload may still be between its storage write and its database commit. */
export const SWEEP_GRACE_MS = 3_600_000;

export const PHOTO_PREFIX = 'residents/';

/**
 * Photograph objects that no live database row points at: leftovers of a failed upload, a replacement or a removal whose
 * cleanup could not reach storage. `referenced` holds the object and thumbnail keys of every photo row that is not removed.
 */
export async function findOrphans(
  storage: PhotoStorage,
  referenced: ReadonlySet<string>,
  now: Date = new Date(),
  graceMs: number = SWEEP_GRACE_MS,
): Promise<string[]> {
  const objects = await storage.list(PHOTO_PREFIX);
  return objects
    .filter((o) => !referenced.has(o.key) && now.getTime() - o.lastModified.getTime() >= graceMs)
    .map((o) => o.key)
    .sort();
}

/** Hostel policy: a photograph is removed when no longer needed, normally within this many days after checkout. */
export const RETENTION_DAYS = 30;

/**
 * Residents whose photograph is still held although their last stay ended more than N days ago and they have no active stay.
 * Read-only. Retention is a hostel policy carried out by staff (the "Remove photograph" action in the owner portal); nothing
 * removes a photograph automatically.
 */
export const RETENTION_DUE_SQL = `
  SELECT p.organization_id, p.resident_id, max(co.check_out_at) AS last_check_out
  FROM resident_photos p
  JOIN check_outs co ON co.resident_id = p.resident_id AND co.organization_id = p.organization_id
  WHERE p.removed_at IS NULL
    AND NOT EXISTS (
      SELECT 1 FROM check_ins ci
      WHERE ci.resident_id = p.resident_id AND ci.organization_id = p.organization_id AND ci.status = 'ACTIVE')
  GROUP BY p.organization_id, p.resident_id
  HAVING max(co.check_out_at) < now() - make_interval(days => $1::int)
  ORDER BY last_check_out`;
