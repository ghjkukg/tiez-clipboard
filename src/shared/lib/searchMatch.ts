import type { ClipboardEntry } from "../types";
import type { ParsedSearchQuery } from "./searchQuery";

const TEXT_TYPES = new Set(["text", "code", "url", "rich_text"]);

// `term` is already lowercased. Most haystacks are lowercase or caseless
// (Chinese), so a direct includes() usually settles it without allocating
// a full lowercased copy of the entry on every filter pass; only a miss
// that could be a case difference pays for toLowerCase().
const includesTerm = (haystack: string | undefined, term: string): boolean => {
  if (!haystack) return false;
  return haystack.includes(term) || haystack.toLowerCase().includes(term);
};

export function entryMatchesSearch(
  item: ClipboardEntry,
  parsed: ParsedSearchQuery,
  options?: { isServerSearchResult?: boolean } | boolean
): boolean {
  const isServerMatch =
    typeof options === "boolean"
      ? options
      : options?.isServerSearchResult ??
        ((item as any)._serverSearchMatched === parsed.raw ||
         (item as any).server_matched === true);

  const { term, tagOnly, noteOnly } = parsed;

  if (tagOnly) {
    if (!term) return false;
    return item.tags?.some((tag) => tag === term || tag.toLowerCase() === term) ?? false;
  }

  if (noteOnly) {
    const note = item.note?.trim() ?? "";
    if (!note) return false;
    if (!term) return true;
    return includesTerm(note, term);
  }

  if (!term) {
    return true;
  }

  if (item.tags?.some((tag) => includesTerm(tag, term))) {
    return true;
  }

  if (includesTerm(item.source_app, term)) {
    return true;
  }

  if (includesTerm(item.note, term)) {
    return true;
  }

  if (TEXT_TYPES.has(item.content_type)) {
    if (includesTerm(item.preview, term)) {
      return true;
    }
    if (includesTerm(item.content, term)) {
      return true;
    }
    if (isServerMatch && item.content?.includes("... [Truncated for speed]")) {
      return true;
    }
    return false;
  }

  return false;
}
