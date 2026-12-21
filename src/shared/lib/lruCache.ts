/**
 * Byte-bounded LRU cache for render-side string caches (rich-text snapshots,
 * file/source-app icons).
 *
 * The caches this replaces were either unbounded Maps (icons: one data URL
 * per distinct path, kept for the whole session) or FIFO with a generous
 * byte cap (snapshots: 120 entries / 24 MiB estimated, and a hit did not
 * promote, so the rows on screen could be evicted by rows scrolled past).
 * Here a hit promotes, and both an entry cap and an estimated-byte cap are
 * enforced on every insert. A single value larger than the whole byte cap
 * is not stored at all, so one huge snapshot cannot flush the cache and
 * then sit in it alone.
 *
 * Sizes are estimates: `estimateStringBytes` counts 2 bytes per UTF-16 code
 * unit. Base64/ASCII payloads are one-byte strings in V8/WebKit, so the
 * real heap cost is usually about half the estimate; the cap is therefore
 * conservative, which is the safe direction for a memory bound.
 */

export const estimateStringBytes = (value: string | null | undefined): number =>
  value ? value.length * 2 : 0;

export interface ByteLruCacheOptions<V> {
  maxEntries: number;
  maxBytes: number;
  /** Estimated resident bytes for one value. Defaults to string estimate. */
  sizeOf?: (value: V) => number;
}

export class ByteLruCache<K, V> {
  private readonly map = new Map<K, { value: V; bytes: number }>();
  private bytes = 0;
  private readonly maxEntries: number;
  private readonly maxBytes: number;
  private readonly sizeOf: (value: V) => number;

  constructor(options: ByteLruCacheOptions<V>) {
    this.maxEntries = Math.max(1, Math.floor(options.maxEntries));
    this.maxBytes = Math.max(1, Math.floor(options.maxBytes));
    this.sizeOf =
      options.sizeOf ??
      ((value: V) => (typeof value === "string" ? estimateStringBytes(value) : 64));
  }

  get size(): number {
    return this.map.size;
  }

  /** Estimated resident bytes of all cached values. */
  get byteSize(): number {
    return this.bytes;
  }

  /** Look up and promote to most-recently-used. */
  get(key: K): V | undefined {
    const entry = this.map.get(key);
    if (!entry) return undefined;
    this.map.delete(key);
    this.map.set(key, entry);
    return entry.value;
  }

  /** Look up without promoting (for render-time peeks that may not mount). */
  peek(key: K): V | undefined {
    return this.map.get(key)?.value;
  }

  has(key: K): boolean {
    return this.map.has(key);
  }

  /**
   * Insert or replace. Returns false when the value alone exceeds the byte
   * cap and was therefore not stored (the caller still uses the value; it
   * just is not kept resident after the row unmounts).
   */
  set(key: K, value: V): boolean {
    const bytes = Math.max(0, this.sizeOf(value));
    const existing = this.map.get(key);
    if (existing) {
      this.bytes -= existing.bytes;
      this.map.delete(key);
    }
    if (bytes > this.maxBytes) return false;
    this.map.set(key, { value, bytes });
    this.bytes += bytes;
    this.trim();
    return true;
  }

  delete(key: K): boolean {
    const entry = this.map.get(key);
    if (!entry) return false;
    this.bytes -= entry.bytes;
    return this.map.delete(key);
  }

  clear(): void {
    this.map.clear();
    this.bytes = 0;
  }

  private trim(): void {
    while (this.map.size > this.maxEntries || this.bytes > this.maxBytes) {
      const oldest = this.map.keys().next();
      if (oldest.done) return;
      const entry = this.map.get(oldest.value);
      if (entry) this.bytes -= entry.bytes;
      this.map.delete(oldest.value);
    }
  }
}
