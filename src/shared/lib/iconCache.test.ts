import { describe, expect, it, vi } from "vitest";
import { createIconCache } from "./iconCache";

describe("createIconCache", () => {
  it("caches hits and negative results, dedupes inflight loads", async () => {
    const load = vi.fn(async (path: string) =>
      path.endsWith(".exe") ? "data:image/png;base64,AAAA" : null
    );
    const icons = createIconCache(load, "test icon");

    const [a, b] = await Promise.all([icons.get(" C:\\a.exe "), icons.get("C:\\a.exe")]);
    expect(a).toBe("data:image/png;base64,AAAA");
    expect(b).toBe(a);
    expect(load).toHaveBeenCalledTimes(1);
    expect(icons.peek("C:\\a.exe")).toBe(a);

    expect(await icons.get("C:\\missing.txt")).toBeNull();
    expect(await icons.get("C:\\missing.txt")).toBeNull();
    expect(load).toHaveBeenCalledTimes(2);
    expect(icons.peek("C:\\never-seen.exe")).toBeUndefined();
    expect(await icons.get("")).toBeNull();
    expect(await icons.get(null)).toBeNull();
  });

  it("evicts instead of growing without bound", async () => {
    // ~40 KB of base64 per icon; 300 distinct paths must not all stay.
    const load = vi.fn(async () => `data:image/png;base64,${"A".repeat(40_000)}`);
    const icons = createIconCache(load, "test icon");
    for (let i = 0; i < 300; i++) {
      await icons.get(`C:\\apps\\app-${i}.exe`);
    }
    expect(icons.peek("C:\\apps\\app-0.exe")).toBeUndefined();
    expect(icons.peek("C:\\apps\\app-299.exe")).toBeDefined();
  });

  it("a failed load is not cached", async () => {
    const load = vi
      .fn()
      .mockRejectedValueOnce(new Error("ipc down"))
      .mockResolvedValueOnce("data:image/png;base64,BBBB");
    const icons = createIconCache(load, "test icon");
    vi.spyOn(console, "error").mockImplementation(() => {});
    expect(await icons.get("C:\\a.exe")).toBeNull();
    expect(await icons.get("C:\\a.exe")).toBe("data:image/png;base64,BBBB");
  });
});
