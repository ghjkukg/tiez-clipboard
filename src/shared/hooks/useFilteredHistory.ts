import { useMemo } from "react";
import type { ClipboardEntry } from "../types";
import type { ClipboardSortMode } from "../../features/app/types";
import { parseSearchQuery, type ParsedSearchQuery } from "../lib/searchQuery";

interface UseFilteredHistoryOptions {
  history: ClipboardEntry[];
  search: string;
  typeFilter: string | null;
  sortMode: ClipboardSortMode;
}

const activityAt = (item: ClipboardEntry) => item.sort_at || item.timestamp;

export const compareClipboardEntries = (
  a: ClipboardEntry,
  b: ClipboardEntry,
  sortMode: ClipboardSortMode
) => {
  if (a.is_pinned !== b.is_pinned) {
    return a.is_pinned ? -1 : 1;
  }
  if (a.is_pinned) {
    return (
      (b.pinned_order || 0) - (a.pinned_order || 0) ||
      activityAt(b) - activityAt(a) ||
      b.id - a.id
    );
  }

  let selectedDifference = 0;
  switch (sortMode) {
    case "created":
      selectedDifference =
        (b.created_at || b.timestamp) - (a.created_at || a.timestamp);
      break;
    case "last_used":
      selectedDifference = (b.last_used_at || 0) - (a.last_used_at || 0);
      break;
    case "usage":
      selectedDifference = (b.use_count || 0) - (a.use_count || 0);
      break;
    case "activity":
    default:
      selectedDifference = activityAt(b) - activityAt(a);
      break;
  }

  return selectedDifference || activityAt(b) - activityAt(a) || b.id - a.id;
};

// Search runs on every keystroke (deferred, not debounced). Lowercasing the
// full content/preview of every loaded entry each time was the hot path for
// large histories, so cache the lowered fields per entry object. Source
// references are re-checked, so an in-place field change recomputes.
interface LoweredFields {
  content: string | undefined;
  preview: string | undefined;
  note: string | undefined;
  sourceApp: string | undefined;
  tags: string[] | undefined;
  contentLower: string;
  previewLower: string;
  noteLower: string;
  sourceAppLower: string;
  tagsLower: string[];
}

const loweredCache = new WeakMap<ClipboardEntry, LoweredFields>();

const loweredFields = (item: ClipboardEntry): LoweredFields => {
  const cached = loweredCache.get(item);
  if (
    cached &&
    cached.content === item.content &&
    cached.preview === item.preview &&
    cached.note === item.note &&
    cached.sourceApp === item.source_app &&
    cached.tags === item.tags
  ) {
    return cached;
  }
  const next: LoweredFields = {
    content: item.content,
    preview: item.preview,
    note: item.note,
    sourceApp: item.source_app,
    tags: item.tags,
    contentLower: item.content?.toLowerCase() ?? "",
    previewLower: item.preview?.toLowerCase() ?? "",
    noteLower: item.note?.toLowerCase() ?? "",
    sourceAppLower: item.source_app?.toLowerCase() ?? "",
    tagsLower: (item.tags ?? []).map((tag) => tag.toLowerCase())
  };
  loweredCache.set(item, next);
  return next;
};

const TEXT_TYPES = new Set(["text", "code", "url", "rich_text"]);

// Same semantics as entryMatchesSearch (shared/lib/searchMatch), on cached
// lowered fields instead of re-lowercasing per keystroke.
const matchesSearch = (item: ClipboardEntry, parsed: ParsedSearchQuery): boolean => {
  const { term, tagOnly, noteOnly } = parsed;
  const fields = loweredFields(item);

  if (tagOnly) {
    if (!term) return false;
    return fields.tagsLower.some((tag) => tag === term);
  }

  if (noteOnly) {
    if (!item.note?.trim()) return false;
    if (!term) return true;
    return fields.noteLower.includes(term);
  }

  if (!term) return true;

  if (fields.tagsLower.some((tag) => tag.includes(term))) return true;
  if (fields.sourceAppLower.includes(term)) return true;
  if (fields.noteLower.includes(term)) return true;

  if (TEXT_TYPES.has(item.content_type)) {
    if (fields.previewLower.includes(term)) return true;
    if (fields.contentLower.includes(term)) return true;
    const isServerMatch =
      (item as { _serverSearchMatched?: string })._serverSearchMatched === parsed.raw;
    if (isServerMatch && item.content?.includes("... [Truncated for speed]")) {
      return true;
    }
    return false;
  }

  return false;
};

export const useFilteredHistory = ({
  history,
  search,
  typeFilter,
  sortMode
}: UseFilteredHistoryOptions) => {
  return useMemo(() => {
    const parsed = parseSearchQuery(search);

    const filtered = history.filter((item) => {
      if (typeFilter === "favorite" ? !item.is_favorite : typeFilter && item.content_type !== typeFilter) {
        return false;
      }

      if (!parsed.raw) return true;

      return matchesSearch(item, parsed);
    });

    return filtered.sort((a, b) => compareClipboardEntries(a, b, sortMode));
  }, [history, search, typeFilter, sortMode]);
};
