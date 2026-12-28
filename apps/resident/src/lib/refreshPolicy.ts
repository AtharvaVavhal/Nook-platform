/** How long a rent summary is trusted when the resident returns to Home. Short enough to stay current, long enough that quick back-and-forth does not refetch. */
export const HOME_REFRESH_AFTER_MS = 30_000;

/** Pure so it can be tested: refresh when nothing has loaded yet, or the last successful load is older than the limit (or the clock moved back). */
export function shouldRefresh(
  now: number,
  loadedAt: number | null,
  limitMs = HOME_REFRESH_AFTER_MS,
): boolean {
  return loadedAt === null || now < loadedAt || now - loadedAt > limitMs;
}
