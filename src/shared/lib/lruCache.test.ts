import { describe, expect, it } from "vitest";
import { ByteLruCache, estimateStringBytes } from "./lruCache";

describe("ByteLruCache", () => {
  it("evicts least recently used, and a hit promotes", () => {
    const cache = new ByteLruCache<string, string>({ maxEntries: 3, maxBytes: 1_000_000 });
    cache.set("a", "1");
    cache.set("b", "2");
    cache.set("c", "3");
    expect(cache.get("a")).toBe("1"); // a is now most recent
    cache.set("d", "4");
    expect(cache.peek("b")).toBeUndefined();
    expect(cache.peek("a")).toBe("1");
    expect(cache.size).toBe(3);
  });

  it("peek does not promote", () => {
    const cache = new ByteLruCache<string, string>({ maxEntries: 2, maxBytes: 1_000_000 });
    cache.set("a", "1");
    cache.set("b", "2");
    expect(cache.peek("a")).toBe("1");
    cache.set("c", "3");
    expect(cache.peek("a")).toBeUndefined();
  });

  it("enforces the byte cap", () => {
    const cache = new ByteLruCache<string, string>({ maxEntries: 100, maxBytes: 100 });
    // 30 chars -> 60 estimated bytes each; only one fits in 100.
    cache.set("a", "x".repeat(30));
    cache.set("b", "y".repeat(30));
    expect(cache.peek("a")).toBeUndefined();
    expect(cache.peek("b")).toBeDefined();
    expect(cache.byteSize).toBeLessThanOrEqual(100);
  });

  it("does not store a single value larger than the byte cap", () => {
    const cache = new ByteLruCache<string, string>({ maxEntries: 100, maxBytes: 100 });
    cache.set("small", "ok");
    expect(cache.set("huge", "x".repeat(100))).toBe(false);
    expect(cache.peek("huge")).toBeUndefined();
    // The oversized insert must not flush what was already cached.
    expect(cache.peek("small")).toBe("ok");
  });

  it("replacing a key re-accounts bytes and promotes", () => {
    const cache = new ByteLruCache<string, string>({ maxEntries: 2, maxBytes: 1_000_000 });
    cache.set("a", "x".repeat(10));
    cache.set("b", "y");
    cache.set("a", "z");
    expect(cache.byteSize).toBe(estimateStringBytes("y") + estimateStringBytes("z"));
    cache.set("c", "w");
    expect(cache.peek("b")).toBeUndefined();
    expect(cache.peek("a")).toBe("z");
  });

  it("delete and clear release byte accounting", () => {
    const cache = new ByteLruCache<string, string | null>({
      maxEntries: 10,
      maxBytes: 1_000,
      sizeOf: (v) => estimateStringBytes(v)
    });
    cache.set("a", "xx");
    cache.set("b", null);
    expect(cache.delete("a")).toBe(true);
    expect(cache.byteSize).toBe(0);
    cache.clear();
    expect(cache.size).toBe(0);
    expect(cache.byteSize).toBe(0);
  });
});
