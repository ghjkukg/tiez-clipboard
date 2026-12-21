import { ByteLruCache, estimateStringBytes } from "./lruCache";

/**
 * Shared cache for system icons fetched over IPC as data URLs.
 *
 * Both icon caches used to be plain unbounded Maps: every distinct file
 * path / executable ever shown kept its base64 icon resident for the whole
 * session, so a long-lived window scrolling thousands of file rows grew
 * without limit. Icons are small and re-fetchable, so cap entries and
 * estimated bytes; evicted icons are simply requested again if the row
 * scrolls back. Negative results (no icon) are cached too, but they cost
 * almost nothing and are evicted first under byte pressure only by age.
 */
const ICON_CACHE_MAX_ENTRIES = 256;
const ICON_CACHE_MAX_BYTES = 4 * 1024 * 1024;

export interface IconCache {
  peek: (path?: string | null) => string | null | undefined;
  get: (path?: string | null) => Promise<string | null>;
}

export const createIconCache = (
  load: (path: string) => Promise<string | null>,
  label: string
): IconCache => {
  const cache = new ByteLruCache<string, string | null>({
    maxEntries: ICON_CACHE_MAX_ENTRIES,
    maxBytes: ICON_CACHE_MAX_BYTES,
    sizeOf: (icon) => estimateStringBytes(icon) + 64
  });
  const inflight = new Map<string, Promise<string | null>>();

  const peek = (path?: string | null): string | null | undefined => {
    const key = path?.trim();
    if (!key) return undefined;
    // A peek during render means the row is about to show it: promote.
    return cache.get(key);
  };

  const get = async (path?: string | null): Promise<string | null> => {
    const key = path?.trim();
    if (!key) return null;

    const cached = cache.get(key);
    if (cached !== undefined) return cached;

    const pending = inflight.get(key);
    if (pending) return pending;

    const request = load(key)
      .then((icon) => {
        const normalized = typeof icon === "string" && icon.trim() ? icon : null;
        cache.set(key, normalized);
        return normalized;
      })
      .catch((error) => {
        console.error(`Failed to load ${label}:`, error);
        return null;
      })
      .finally(() => {
        inflight.delete(key);
      });

    inflight.set(key, request);
    return request;
  };

  return { peek, get };
};
