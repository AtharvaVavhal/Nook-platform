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
