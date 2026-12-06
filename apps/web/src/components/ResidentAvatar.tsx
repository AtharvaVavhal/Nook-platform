import { useEffect, useState } from 'react';
import { API_BASE, csrf } from '../apiConfig';

/**
 * A resident's photograph for staff, or their initials. The image is fetched with the staff session (it has no public address)
 * and cached for the page's life. A missing or failed image quietly falls back to initials.
 */
const cache = new Map<string, Promise<string | null>>();
const MAX_CACHED = 300;

function load(residentId: string, size: 'thumb' | 'full', version: number | null) {
  const key = `${residentId}:${size}:${version ?? ''}`;
  let hit = cache.get(key);
  if (!hit) {
    hit = csrf
      .request(`${API_BASE}/residents/${residentId}/photo?size=${size}`, { method: 'GET' })
      .then(async (response) => (response.ok ? URL.createObjectURL(await response.blob()) : null))
      .catch(() => null);
    if (cache.size >= MAX_CACHED) {
      const oldest = cache.keys().next().value;
      if (oldest !== undefined) {
        void cache.get(oldest)?.then((url) => url && URL.revokeObjectURL(url));
        cache.delete(oldest);
      }
    }
    cache.set(key, hit);
  }
  return hit;
}

export const initialsOf = (name: string) =>
  name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part[0]!.toUpperCase())
    .join('') || '?';

export function ResidentAvatar({
  residentId,
  name,
  hasPhoto,
  version = null,
  size = 'thumb',
  px = 32,
}: {
  residentId: string;
  name: string;
  hasPhoto: boolean | undefined;
  version?: number | null | undefined;
  size?: 'thumb' | 'full';
  px?: number;
}) {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    setUrl(null);
    if (hasPhoto) void load(residentId, size, version).then((u) => live && setUrl(u));
    return () => {
      live = false;
    };
  }, [residentId, hasPhoto, version, size]);
  return (
    <span
      className="res-avatar"
      style={{ width: px, height: px, fontSize: Math.round(px * 0.4) }}
      role="img"
      aria-label={url ? `Photo of ${name}` : `${name}, no photo`}
    >
      {url ? <img src={url} alt="" /> : <span aria-hidden="true">{initialsOf(name)}</span>}
    </span>
  );
}
