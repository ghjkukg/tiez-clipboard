import type { ClipboardEntry } from "../types";
import { estimateStringBytes } from "./lruCache";

/**
 * List rows render at most a few clamped lines, but `preview` is not
 * guaranteed short: the backend caps it at 500 chars, while session,
 * plugin-added and imported entries can carry a full-length preview. The
 * row (and its alt text / compact-preview payload) only ever shows the
 * head, so hand the row a bounded copy instead of keeping a second
 * full-length string alive in the DOM and in memo comparisons.
 *
 * Only `preview` is touched. `content` / `html_content` are the copy,
 * drag and detail sources and must reach the row intact.
 */
export const LIST_PREVIEW_MAX_CHARS = 600;

/** Head of `text`, at most `maxChars` code units, never splitting a surrogate pair. */
export const truncatePreviewText = (text: string, maxChars = LIST_PREVIEW_MAX_CHARS): string => {
  if (!text || text.length <= maxChars) return text;
  let end = Math.max(0, maxChars);
  const last = text.charCodeAt(end - 1);
  // A trailing high surrogate would render as a replacement character.
  if (last >= 0xd800 && last <= 0xdbff) end -= 1;
  return `${text.slice(0, end)}…`;
};

/**
 * The entry as a list row should receive it: same object when the preview
 * is already bounded (the common case, so memo comparisons see no churn),
 * otherwise a shallow copy with a truncated preview.
 */
export const toListPreviewEntry = (item: ClipboardEntry): ClipboardEntry => {
  if (!item.preview || item.preview.length <= LIST_PREVIEW_MAX_CHARS) return item;
  return { ...item, preview: truncatePreviewText(item.preview) };
};

/**
 * Rough resident size of one loaded entry, for memory budgeting and
 * diagnostics. Counts the string fields at 2 bytes per code unit (see
 * estimateStringBytes); object/array overhead is a flat allowance.
 */
export const estimateClipboardEntryBytes = (item: ClipboardEntry): number => {
  let bytes = 256;
  bytes += estimateStringBytes(item.content);
  bytes += estimateStringBytes(item.html_content);
  bytes += estimateStringBytes(item.preview);
  bytes += estimateStringBytes(item.note);
  bytes += estimateStringBytes(item.source_app);
  bytes += estimateStringBytes(item.source_app_path);
  for (const tag of item.tags ?? []) bytes += estimateStringBytes(tag) + 32;
  return bytes;
};
