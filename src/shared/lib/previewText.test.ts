import { describe, expect, it } from "vitest";
import type { ClipboardEntry } from "../types";
import {
  LIST_PREVIEW_MAX_CHARS,
  estimateClipboardEntryBytes,
  toListPreviewEntry,
  truncatePreviewText
} from "./previewText";

const entry = (overrides: Partial<ClipboardEntry>): ClipboardEntry => ({
  id: 1,
  content_type: "text",
  content: "body",
  source_app: "app",
  timestamp: 0,
  preview: "body",
  is_pinned: false,
  tags: [],
  ...overrides
});

describe("truncatePreviewText", () => {
  it("returns short text unchanged", () => {
    expect(truncatePreviewText("abc")).toBe("abc");
    expect(truncatePreviewText("")).toBe("");
  });

  it("bounds long text and marks the cut", () => {
    const out = truncatePreviewText("x".repeat(5000));
    expect(out.length).toBe(LIST_PREVIEW_MAX_CHARS + 1);
    expect(out.endsWith("…")).toBe(true);
  });

  it("does not split a surrogate pair at the cut", () => {
    const text = `${"x".repeat(9)}😀${"y".repeat(50)}`;
    const out = truncatePreviewText(text, 10);
    expect(out).toBe(`${"x".repeat(9)}…`);
  });
});

describe("toListPreviewEntry", () => {
  it("returns the same object when the preview is already bounded", () => {
    const item = entry({ preview: "short" });
    expect(toListPreviewEntry(item)).toBe(item);
  });

  it("copies with a truncated preview and leaves content intact", () => {
    const content = "c".repeat(5000);
    const item = entry({ content, preview: "p".repeat(5000) });
    const out = toListPreviewEntry(item);
    expect(out).not.toBe(item);
    expect(out.preview.length).toBe(LIST_PREVIEW_MAX_CHARS + 1);
    expect(out.content).toBe(content);
  });
});

describe("estimateClipboardEntryBytes", () => {
  it("grows with the big string fields", () => {
    const small = estimateClipboardEntryBytes(entry({}));
    const image = estimateClipboardEntryBytes(
      entry({ content_type: "image", content: `data:image/png;base64,${"A".repeat(300_000)}` })
    );
    expect(image).toBeGreaterThan(small + 600_000);
  });
});
