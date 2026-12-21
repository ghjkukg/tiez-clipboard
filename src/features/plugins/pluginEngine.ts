import { invoke } from "@tauri-apps/api/core";
import { getCurrentWindow, LogicalSize, LogicalPosition } from "@tauri-apps/api/window";
import { listen, emit } from "@tauri-apps/api/event";
import type { ClipboardEntry } from "../../shared/types";

/**
 * Local JS plugins (v1).
 *
 * A plugin is a single `.js` file in `<data dir>/plugins/`. Enabled plugins
 * run in the frontend at startup / reload and register hooks through the
 * `TieZ` object passed to them:
 *
 *   TieZ.onPaste((text, item) => newText | undefined)
 *   TieZ.onCopy((text, item) => newText | undefined)
 *   TieZ.registerAction({ id, label, run(item, api) })
 *   TieZ.registerPanel({ id, title, render(container, item, api) })
 *   TieZ.onSelect((item, api) => {})
 *   TieZ.storage.get/set/remove(key[, value])   (per-plugin, persisted)
 *   TieZ.addSetting({ key, label, type: 'toggle'|'text', default })
 *   TieZ.getSetting(key)
 *   TieZ.getItems(limit, offset, contentType?) / TieZ.searchItems(term, limit)
 *   TieZ.invoke(cmd, args) / TieZ.listen(event, fn) / TieZ.emit(event, payload)
 *
 * Lifecycle (onLoad / onUnload):
 *   TieZ.onLoad((api) => {})        // or: TieZ.onLoad = (api) => {}
 *   TieZ.onUnload((api) => {})      // or: TieZ.onUnload = (api) => {}
 *   module.exports = { onLoad(api) {}, onUnload(api) {} }
 *   // …or `return { onLoad, onUnload }`, or `return () => {}` (cleanup fn).
 * The script body runs first (top-level registrations work as before), then
 * onLoad callbacks run in registration order (an exported onLoad runs last).
 * onLoad may be async; it gets a 5s budget per plugin. If the script body
 * or onLoad throws / times out, everything that plugin registered is rolled
 * back and the error is shown in Settings → Plugins.
 * On disable / reload, onUnload callbacks run in reverse registration order
 * (2s budget per plugin, errors are reported as warnings, never block the
 * reload), then the engine force-removes everything the plugin registered
 * through TieZ: paste/copy/capture/select/search/list/history hooks, item
 * decorators, actions, panels, settings defs/sections, toolbar buttons,
 * tray items, local + global hotkeys, injectCSS styles, TieZ.schedule
 * timers and TieZ.listen / onClipboardChange / onSettingsChange /
 * onSyncStatus listeners. A stale TieZ object from an unloaded generation
 * can no longer register anything. NOT tracked (plugin must clean these up
 * itself in onUnload): raw setInterval/setTimeout, document/window event
 * listeners, DOM nodes it appended, listeners registered through the shared action
 * api object (api.listen in run/render callbacks), and TieZ.invoke effects.
 *
 * Duplicate registrations inside one load are ignored (first one wins) and
 * reported as warnings: same id for action/panel/tray/toolbar/settings
 * section/setting, same function reference for a hook, same hotkey combo,
 * identical injectCSS text.
 *
 * onPaste coverage: the main list / detail pane / keyboard paste path
 * (useClipboardActions) and api.pasteText() run onPaste in the frontend;
 * the matching copy paths and api.copyText() run onCopy. Rust-initiated
 * pastes (sequential queue, quick-paste number keys, plain-paste hotkey,
 * sync auto-copy) ask through the `plugin-paste-request` bridge below
 * (300ms backend budget, original text on timeout/failure) while the
 * `set_plugin_paste_active` heartbeat is on. Direct `copy_to_clipboard`
 * invokes from other frontend components still bypass the hooks unless
 * they call applyPastePlugins/applyCopyPlugins first.
 *
 * Plugins are trusted local code the user placed there themselves and run
 * with the SAME privileges as the app itself: full backend command access,
 * window/document/fetch/localStorage globals, network. Only enable plugins
 * you wrote or reviewed.
 */

export interface PluginInfo {
  fileName: string;
  name: string;
  version: string;
  description: string;
  author: string;
  sizeBytes: number;
}

export interface PluginItemMeta {
  id: number;
  contentType: string;
  sourceApp?: string;
  tags?: string[];
  isPinned?: boolean;
}

export type PluginTransform = (
  text: string,
  item: PluginItemMeta
) => string | undefined | Promise<string | undefined>;

export interface PluginStorage {
  get: (key: string) => Promise<unknown>;
  set: (key: string, value: unknown) => Promise<void>;
  remove: (key: string) => Promise<void>;
}

export interface PluginPanel {
  key: string;
  pluginName: string;
  pluginFile: string;
  id: string;
  title: string;
  render: (container: HTMLElement, item: ClipboardEntry | null, api: PluginActionApi) => void | Promise<void>;
}

export interface PluginSettingDef {
  pluginFile: string;
  pluginName: string;
  key: string;
  label: string;
  type: "toggle" | "text";
  defaultValue: boolean | string;
}

export interface PluginActionApi {
  /** Full text of an entry (fetches it when the list copy is truncated). */
  getText: (item: ClipboardEntry) => Promise<string>;
  /** Copy text; runs other plugins' onCopy hooks first. */
  copyText: (text: string) => Promise<void>;
  /** Paste text; runs other plugins' onPaste hooks first. */
  pasteText: (text: string) => Promise<void>;
  toast: (message: string) => void;
  getItems: (limit?: number, offset?: number, contentType?: string) => Promise<ClipboardEntry[]>;
  searchItems: (term: string, limit?: number) => Promise<ClipboardEntry[]>;
  invoke: typeof invoke;
  listen: typeof listen;
  emit: typeof emit;
}

export interface PluginAction {
  /** Unique across plugins: `<fileName>:<id>`. */
  key: string;
  pluginName: string;
  pluginFile: string;
  id: string;
  label: string;
  run: (item: ClipboardEntry, api: PluginActionApi) => void | Promise<void>;
}

export interface PluginTrayItem {
  key: string;
  pluginName: string;
  pluginFile: string;
  id: string;
  label: string;
  run: (api: PluginActionApi) => void | Promise<void>;
}

export interface PluginSettingsSection {
  key: string;
  pluginName: string;
  pluginFile: string;
  id: string;
  label: string;
  render: (container: HTMLElement, api: PluginActionApi) => void | Promise<void>;
}

export interface PluginCaptureEvent {
  text: string;
  concealed: boolean;
  sourceApp: string;
  contentType: string;
}

/** Return undefined/true to keep, false/'drop' to drop, a string or
 *  { text } to record modified text instead. */
export type PluginCaptureResult =
  | void | undefined | boolean | string
  | { action?: string; text?: string };
export type PluginCaptureHook = (
  event: PluginCaptureEvent, api: PluginActionApi
) => PluginCaptureResult | Promise<PluginCaptureResult>;

export interface PluginSearchContext {
  term: string;
  results: ClipboardEntry[];
  api: PluginActionApi;
}
export type PluginSearchFilter = (
  ctx: PluginSearchContext
) => ClipboardEntry[] | void | undefined | Promise<ClipboardEntry[] | void | undefined>;
export type PluginListTransform = (
  items: ClipboardEntry[], ctx: { search: string; api: PluginActionApi }
) => ClipboardEntry[] | void | undefined | Promise<ClipboardEntry[] | void | undefined>;
export interface PluginToolbarButton {
  key: string; pluginName: string; pluginFile: string; id: string; label: string;
  run: (api: PluginActionApi) => void | Promise<void>;
}
export interface PluginItemDecoration { badge?: string; color?: string; title?: string }
export type PluginItemDecorator = (item: ClipboardEntry) => PluginItemDecoration | void | undefined;

export interface PluginState {
  plugins: PluginInfo[];
  enabled: string[];
  /** fileName -> load error message; key "" is a global scan/sync error. */
  errors: Record<string, string>;
  /** fileName -> non-fatal problems (duplicates, invalid registrations,
   *  onUnload failures…); key "" is global. Shown in Settings → Plugins. */
  warnings: Record<string, string[]>;
  actions: PluginAction[];
  panels: PluginPanel[];
  settingDefs: PluginSettingDef[];
  trayItems: PluginTrayItem[];
  settingsSections: PluginSettingsSection[];
  toolbarButtons: PluginToolbarButton[];
  loaded: boolean;
}

const ENABLED_SETTING_KEY = "app.plugins_enabled";
export const TEXT_CONTENT_TYPES = new Set(["text", "code", "url", "link", "rich_text"]);
const ON_LOAD_BUDGET_MS = 5000;
const ON_UNLOAD_BUDGET_MS = 2000;

type HookEntry<F> = { plugin: string; file: string; fn: F };
type LifecycleFn = (api: Record<string, unknown>) => void | Promise<void>;

let state: PluginState = {
  plugins: [], enabled: [], errors: {}, warnings: {}, actions: [], panels: [],
  settingDefs: [], trayItems: [], settingsSections: [], toolbarButtons: [], loaded: false,
};
let pasteHooks: Array<HookEntry<PluginTransform>> = [];
let copyHooks: Array<HookEntry<PluginTransform>> = [];
let captureHooks: Array<HookEntry<PluginCaptureHook>> = [];
let searchFilters: Array<HookEntry<PluginSearchFilter>> = [];
let searchQueryHooks: Array<HookEntry<(term: string) => string | void | undefined | Promise<string | void | undefined>>> = [];
let listTransforms: Array<HookEntry<PluginListTransform>> = [];
let historyHooks: Array<HookEntry<(items: ClipboardEntry[], api: PluginActionApi) => void | Promise<void>>> = [];
let itemDecorators: Array<HookEntry<PluginItemDecorator>> = [];
let localHotkeys: Array<{ plugin: string; file: string; combo: string; fn: (api: PluginActionApi) => void | Promise<void> }> = [];
let globalHotkeys: Array<{ key: string; plugin: string; file: string; combo: string; fn: (api: PluginActionApi) => void | Promise<void> }> = [];
let selectHooks: Array<HookEntry<(item: ClipboardEntry | null, api: PluginActionApi) => void | Promise<void>>> = [];
const listeners = new Set<() => void>();
let toastHandler: ((message: string) => void) | null = null;

const notify = () => listeners.forEach((listener) => {
  try { listener(); } catch (err) { console.error("[plugins] subscriber failed", err); }
});

export const subscribePlugins = (listener: () => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};

export const getPluginState = (): PluginState => state;

const pendingToasts: Array<{ message: string; at: number }> = [];

/** Toast through the app handler; queued (briefly) until App installs it,
 *  so startup failures are not lost. */
export const showPluginToast = (message: string) => {
  if (toastHandler) { toastHandler(message); return; }
  pendingToasts.push({ message, at: Date.now() });
  if (pendingToasts.length > 5) pendingToasts.shift();
};

export const setPluginToastHandler = (handler: ((message: string) => void) | null) => {
  toastHandler = handler;
  if (!handler) return;
  const now = Date.now();
  for (const pending of pendingToasts.splice(0)) {
    if (now - pending.at < 15000) handler(pending.message);
  }
};

/** Identical backend-failure toasts inside this window collapse into one.
 *  Note: the hotkey *command* path (useHotkeyConfig) also toasts the same
 *  registration error when the user edits a hotkey in Settings, and that
 *  toast does not pass through here, so it cannot be deduped from the
 *  plugin engine; background failures (startup/wake/plugin hotkeys) only
 *  arrive via the event and are covered. */
const FAILURE_TOAST_DEDUPE_MS = 4000;
const recentFailureToasts = new Map<string, number>();

/** Show a `hotkey-register-failed` / `paste-failed` backend event as a
 *  toast. Exported for tests; wired in ensureBridgeListeners. */
export const handleBackendFailureToast = (kind: "hotkey" | "paste", payload: unknown) => {
  const detail = typeof payload === "string" ? payload.trim() : "";
  const message = kind === "hotkey"
    ? `快捷键设置失败：${detail || "快捷键注册失败"}`
    : `粘贴失败：${detail || "粘贴失败"}`;
  const now = Date.now();
  const last = recentFailureToasts.get(message);
  if (last !== undefined && now - last < FAILURE_TOAST_DEDUPE_MS) return;
  recentFailureToasts.set(message, now);
  for (const [key, at] of recentFailureToasts) {
    if (now - at >= FAILURE_TOAST_DEDUPE_MS) recentFailureToasts.delete(key);
  }
  showPluginToast(message);
};

export const hasPasteHooks = () => pasteHooks.length > 0;
export const hasCopyHooks = () => copyHooks.length > 0;

const errText = (err: unknown) => (err instanceof Error ? err.message : String(err));

const parseEnabled = (raw: string | undefined): string[] => {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed)
      ? [...new Set(parsed.filter((v): v is string => typeof v === "string" && v.length > 0))]
      : [];
  } catch {
    return [];
  }
};

/** Reject after `ms`; the timer is always cleared so tests/processes exit. */
const withBudget = async <T>(work: Promise<T>, ms: number, label: string): Promise<T> => {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      work,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`${label} 超时（${ms}ms）`)), ms);
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
};

// ---------------------------------------------------------------------------
// Per-plugin registry: everything a plugin registers is owned by its record
// so disable / reload / load-failure rollback can remove exactly its share.
// ---------------------------------------------------------------------------

interface PluginRecord {
  fileName: string;
  name: string;
  api: Record<string, unknown> | null;
  phase: "loading" | "loaded" | "unloading" | "unloaded";
  onLoadFns: LifecycleFn[];
  onUnloadFns: LifecycleFn[];
  timers: Set<ReturnType<typeof setInterval>>;
  unlisteners: Set<() => void>;
  styleEls: Set<HTMLStyleElement>;
  styleTexts: Set<string>;
  /** Collect a user-visible warning; only wired while a load is publishing. */
  warn: (message: string) => void;
}

const loadedRecords = new Map<string, PluginRecord>();

const canRegister = (record: PluginRecord) => record.phase === "loading" || record.phase === "loaded";

const staleWarn = (record: PluginRecord, what: string) => {
  console.warn(`[plugin:${record.name}] ${what} ignored: plugin is no longer loaded`);
};

/** Remove every hook-registry entry owned by `fileName`. */
const purgeHooks = (fileName: string) => {
  const keep = <T extends { file: string }>(arr: T[]) => arr.filter((h) => h.file !== fileName);
  pasteHooks = keep(pasteHooks);
  copyHooks = keep(copyHooks);
  captureHooks = keep(captureHooks);
  searchFilters = keep(searchFilters);
  searchQueryHooks = keep(searchQueryHooks);
  listTransforms = keep(listTransforms);
  historyHooks = keep(historyHooks);
  itemDecorators = keep(itemDecorators);
  localHotkeys = keep(localHotkeys);
  globalHotkeys = keep(globalHotkeys);
  selectHooks = keep(selectHooks);
};

/**
 * Run onUnload (reverse order, budgeted, errors collected as warnings),
 * then force-remove timers / listeners / styles / hooks. Registrations made
 * from inside onUnload are removed too; registrations attempted after this
 * returns are rejected by the phase check in every TieZ registrar.
 */
const cleanupRecord = async (record: PluginRecord, callUnload: boolean) => {
  if (record.phase === "unloaded") return;
  record.phase = "unloading";
  if (callUnload && record.onUnloadFns.length > 0) {
    const deadline = Date.now() + ON_UNLOAD_BUDGET_MS;
    // Pop so an onUnload that registers another onUnload still gets run
    // (within the same budget) instead of being silently dropped.
    while (record.onUnloadFns.length > 0) {
      const fn = record.onUnloadFns.pop()!;
      const remaining = deadline - Date.now();
      if (remaining <= 0) {
        record.warn(`onUnload 超时（${ON_UNLOAD_BUDGET_MS}ms），剩余清理已跳过`);
        break;
      }
      try {
        await withBudget(Promise.resolve(fn(record.api ?? {})), remaining, "onUnload");
      } catch (err) {
        record.warn(`onUnload 失败: ${errText(err)}`);
        console.error(`[plugin:${record.name}] onUnload failed`, err);
      }
    }
  }
  record.onUnloadFns = [];
  record.onLoadFns = [];
  for (const timer of record.timers) clearInterval(timer);
  record.timers.clear();
  for (const unlisten of [...record.unlisteners]) {
    try { unlisten(); } catch { /* already gone */ }
  }
  record.unlisteners.clear();
  for (const el of record.styleEls) el.remove();
  record.styleEls.clear();
  record.styleTexts.clear();
  purgeHooks(record.fileName);
  loadedRecords.delete(record.fileName);
  record.phase = "unloaded";
};

// ---------------------------------------------------------------------------
// Per-plugin persisted storage (in app settings), serialized per plugin so
// concurrent set() calls cannot lose each other's keys.
// ---------------------------------------------------------------------------

const storageQueues = new Map<string, Promise<unknown>>();

const makeStorage = (fileName: string): PluginStorage => {
  const settingKey = `app.plugin_data.${fileName}`;
  const enqueue = <T>(task: () => Promise<T>): Promise<T> => {
    const prev = storageQueues.get(settingKey) ?? Promise.resolve();
    const run = prev.then(task, task);
    storageQueues.set(settingKey, run.then(() => undefined, () => undefined));
    return run;
  };
  const readAll = async (): Promise<Record<string, unknown>> => {
    const settings = await invoke<Record<string, string>>("get_settings");
    try {
      const parsed = JSON.parse(settings?.[settingKey] || "{}");
      return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
    } catch {
      return {};
    }
  };
  const writeAll = async (data: Record<string, unknown>) => {
    await invoke("save_setting", { key: settingKey, value: JSON.stringify(data) });
  };
  const checkKey = (key: string) => {
    if (typeof key !== "string" || key.length === 0) {
      throw new Error("storage key must be a non-empty string");
    }
  };
  return {
    get: (key) => enqueue(async () => { checkKey(key); return (await readAll())[key]; }),
    set: (key, value) => enqueue(async () => {
      checkKey(key);
      const data = await readAll();
      // JSON cannot hold undefined; treat it as remove instead of silently
      // dropping the key on stringify.
      if (value === undefined) delete data[key];
      else data[key] = value;
      await writeAll(data);
    }),
    remove: (key) => enqueue(async () => {
      checkKey(key);
      const data = await readAll();
      delete data[key];
      await writeAll(data);
    }),
  };
};

const coerceSettingValue = (def: PluginSettingDef, value: unknown): boolean | string =>
  def.type === "toggle"
    ? value === true || value === "true" || value === 1
    : value === undefined || value === null ? "" : String(value);

/** Read/write a plugin setting value (used by the settings UI). */
export const getPluginSettingValue = async (def: PluginSettingDef) => {
  const value = await makeStorage(def.pluginFile).get(`setting:${def.key}`);
  return coerceSettingValue(def, value === undefined ? def.defaultValue : value);
};
export const setPluginSettingValue = async (def: PluginSettingDef, value: boolean | string) => {
  await makeStorage(def.pluginFile).set(`setting:${def.key}`, coerceSettingValue(def, value));
};

// ---------------------------------------------------------------------------
// Paste / copy transforms
// ---------------------------------------------------------------------------

/** >0 while a transform hook is running; api.pasteText/copyText called from
 *  inside a hook must not re-enter the hooks (infinite recursion). */
let transformDepth = 0;

const runHooks = async (
  hooks: Array<HookEntry<PluginTransform>>,
  text: string,
  item: PluginItemMeta
): Promise<string> => {
  let current = text;
  transformDepth += 1;
  try {
    for (const hook of [...hooks]) {
      try {
        const next = await hook.fn(current, item);
        if (typeof next === "string") current = next;
      } catch (err) {
        // A broken plugin must never break paste/copy.
        console.error(`[plugin:${hook.plugin}] transform failed`, err);
      }
    }
  } finally {
    transformDepth -= 1;
  }
  return current;
};

/** Apply onPaste hooks; returns the (possibly unchanged) text. */
export const applyPastePlugins = (text: string, item: PluginItemMeta) =>
  runHooks(pasteHooks, text, item);

/** Apply onCopy hooks; returns the (possibly unchanged) text. */
export const applyCopyPlugins = (text: string, item: PluginItemMeta) =>
  runHooks(copyHooks, text, item);

const actionApi: PluginActionApi = {
  getText: async (item) => {
    if (item.id !== 0 && TEXT_CONTENT_TYPES.has(item.content_type) && item.content.length >= 1990) {
      try {
        return await invoke<string>("get_clipboard_content", { id: item.id });
      } catch {
        return item.content;
      }
    }
    return item.content;
  },
  copyText: async (text) => {
    const content = transformDepth > 0
      ? String(text)
      : await applyCopyPlugins(String(text), { id: 0, contentType: "text" });
    await invoke("copy_to_clipboard", {
      content,
      contentType: "text",
      paste: false,
      id: 0,
      deleteAfterUse: false,
      pasteWithFormat: false,
      moveToTop: false,
    });
  },
  pasteText: async (text) => {
    const content = transformDepth > 0
      ? String(text)
      : await applyPastePlugins(String(text), { id: 0, contentType: "text" });
    await invoke("copy_to_clipboard", {
      content,
      contentType: "text",
      paste: true,
      id: 0,
      deleteAfterUse: false,
      pasteWithFormat: false,
      moveToTop: false,
    });
  },
  toast: (message) => showPluginToast(String(message)),
  getItems: (limit = 50, offset = 0, contentType?: string) =>
    invoke<ClipboardEntry[]>("get_clipboard_history", {
      limit, offset, contentType: contentType || undefined, sortMode: undefined,
    }),
  searchItems: (term, limit = 50) =>
    invoke<ClipboardEntry[]>("search_clipboard_history", {
      searchTerm: term, limit, tagOnly: false, noteOnly: false,
    }),
  invoke,
  listen,
  emit,
};

export const getPluginActionApi = () => actionApi;

// ---------------------------------------------------------------------------
// Backend bridge listeners (installed once; they always read the current
// registries, so disabled/reloaded plugins disappear from them too).
// ---------------------------------------------------------------------------

let bridgeListenersReady = false;
let captureHeartbeat: ReturnType<typeof setInterval> | null = null;
let pasteHeartbeat: ReturnType<typeof setInterval> | null = null;

/** Answer a Rust `plugin-paste-request`: run onPaste hooks inside the
 *  backend's 300ms budget and always respond (original text on any
 *  failure/timeout) so the paste never waits on a stuck plugin.
 *  Exported for tests; wired in ensureBridgeListeners. */
export const handlePluginPasteRequest = async (payload: {
  id?: unknown; text?: unknown; itemId?: unknown; contentType?: unknown;
}) => {
  const id = typeof payload?.id === "number" ? payload.id : null;
  if (id === null) return;
  const original = typeof payload.text === "string" ? payload.text : "";
  let text = original;
  try {
    text = await withBudget(
      applyPastePlugins(original, {
        id: typeof payload.itemId === "number" ? payload.itemId : 0,
        contentType: typeof payload.contentType === "string" ? payload.contentType : "text",
      }),
      250,
      "onPaste"
    );
  } catch (err) {
    console.error("[plugins] onPaste bridge failed, pasting original text", err);
    text = original;
  }
  await invoke("plugin_paste_respond", { id, text }).catch(() => {});
};

/** Run onCapture hooks in order with a hard deadline. Exported for tests.
 *  A hook that throws or overruns is skipped; drop wins immediately. */
export const runCaptureHooks = async (
  event: PluginCaptureEvent,
  budgetMs = 250
): Promise<{ text: string; drop: boolean }> => {
  let text = event.text;
  const deadline = Date.now() + budgetMs;
  for (const hook of [...captureHooks]) {
    if (Date.now() > deadline) break;
    try {
      const result = await Promise.race([
        Promise.resolve(hook.fn({ ...event, text }, actionApi)),
        new Promise<undefined>((resolve) =>
          setTimeout(() => resolve(undefined), Math.max(0, deadline - Date.now()))),
      ]);
      if (result === false || result === "drop" ||
          (result && typeof result === "object" && result.action === "drop")) {
        return { text, drop: true };
      }
      if (typeof result === "string") text = result;
      else if (result && typeof result === "object" && typeof result.text === "string") text = result.text;
    } catch (err) {
      console.error(`[plugin:${hook.plugin}] onCapture failed`, err);
    }
  }
  return { text, drop: false };
};

const runGuarded = (pluginName: string, what: string, fn: () => void | Promise<void>) => {
  try {
    void Promise.resolve(fn()).catch((err) => {
      console.error(`[plugin:${pluginName}] ${what} failed`, err);
      showPluginToast(`${pluginName}: ${errText(err)}`);
    });
  } catch (err) {
    console.error(`[plugin:${pluginName}] ${what} failed`, err);
    showPluginToast(`${pluginName}: ${errText(err)}`);
  }
};

const ensureBridgeListeners = () => {
  if (bridgeListenersReady) return;
  bridgeListenersReady = true;
  void listen<string>("plugin-tray-click", (event) => {
    const item = state.trayItems.find((i) => i.key === event.payload || `plugin:${i.key}` === event.payload);
    if (!item) return;
    runGuarded(item.pluginName, "tray item", () => item.run(actionApi));
  }).catch(() => {});
  void listen<string>("plugin-hotkey", (event) => {
    const hk = globalHotkeys.find((h) => h.key === event.payload);
    if (!hk) return;
    runGuarded(hk.plugin, "hotkey", () => hk.fn(actionApi));
  }).catch(() => {});
  if (typeof document !== "undefined") {
    document.addEventListener("keydown", (e) => {
      if (e.repeat) return;
      for (const hk of [...localHotkeys]) {
        if (matchCombo(e, hk.combo)) {
          e.preventDefault();
          runGuarded(hk.plugin, "hotkey", () => hk.fn(actionApi));
        }
      }
    });
  }
  void listen<{ id: number; text: string; itemId: number; contentType: string }>(
    "plugin-paste-request",
    (event) => { void handlePluginPasteRequest(event.payload); }
  ).catch(() => {});
  void listen<string>("hotkey-register-failed", (event) => {
    handleBackendFailureToast("hotkey", event.payload);
  }).catch(() => {});
  void listen<string>("paste-failed", (event) => {
    handleBackendFailureToast("paste", event.payload);
  }).catch(() => {});
  void listen<{ id: number; text: string; concealed: boolean; sourceApp: string; contentType: string }>(
    "plugin-capture-request",
    async (event) => {
      const { id } = event.payload;
      const { text, drop } = await runCaptureHooks(event.payload, 250);
      await invoke("plugin_capture_respond", {
        id, action: drop ? "drop" : "keep", text: drop ? null : text,
      }).catch(() => {});
    }
  ).catch(() => {});
};

const MODIFIER_NAMES = new Set([
  "ctrl", "control", "alt", "option", "shift", "meta", "cmd", "command", "win", "super",
]);

/** Returns an error message, or null when the combo is usable. */
const validateCombo = (combo: string): string | null => {
  const parts = combo.split("+").map((x) => x.trim().toLowerCase()).filter(Boolean);
  if (parts.length === 0) return "快捷键不能为空";
  const key = parts[parts.length - 1];
  if (MODIFIER_NAMES.has(key)) return `快捷键缺少主键: ${combo}`;
  const unknown = parts.slice(0, -1).filter((p) => !MODIFIER_NAMES.has(p));
  if (unknown.length > 0) return `快捷键修饰键不认识: ${unknown.join(", ")}（${combo}）`;
  return null;
};

const KEY_ALIASES: Record<string, string> = {
  esc: "escape", space: " ", spacebar: " ", del: "delete",
  up: "arrowup", down: "arrowdown", left: "arrowleft", right: "arrowright",
  return: "enter",
};

const matchCombo = (e: KeyboardEvent, combo: string): boolean => {
  const parts = combo.split("+").map((x) => x.trim().toLowerCase()).filter(Boolean);
  const rawKey = parts[parts.length - 1];
  const key = KEY_ALIASES[rawKey] ?? rawKey;
  const need = (names: string[]) => parts.some((x) => names.includes(x));
  if (need(["ctrl", "control"]) !== e.ctrlKey) return false;
  if (need(["alt", "option"]) !== e.altKey) return false;
  if (need(["shift"]) !== e.shiftKey) return false;
  if (need(["meta", "cmd", "command", "win", "super"]) !== e.metaKey) return false;
  return e.key.toLowerCase() === key;
};

export const hasSearchFilters = () => searchFilters.length > 0;
export const hasListTransforms = () => listTransforms.length > 0;

/** Transform the main search term before it hits the backend. */
export const applySearchQueryPlugins = async (term: string): Promise<string> => {
  let current = term;
  for (const hook of [...searchQueryHooks]) {
    try {
      const next = await hook.fn(current);
      if (typeof next === "string") current = next;
    } catch (err) { console.error(`[plugin:${hook.plugin}] onSearchQuery failed`, err); }
  }
  return current;
};

/** Let plugins add/filter main-search results (e.g. pinyin matching).
 *  Returned entries merge with backend results, deduped by id. */
export const applySearchFilters = async (
  term: string, results: ClipboardEntry[]
): Promise<ClipboardEntry[]> => {
  let current = results;
  for (const hook of [...searchFilters]) {
    try {
      const out = await hook.fn({ term, results: current, api: actionApi });
      if (Array.isArray(out)) {
        const seen = new Set(current.map((i) => i.id));
        const fresh = out.filter((i) => i && typeof i.id === "number" && !seen.has(i.id) && seen.add(i.id));
        current = [...current, ...fresh];
      }
    } catch (err) { console.error(`[plugin:${hook.plugin}] searchFilter failed`, err); }
  }
  return current;
};

/** Transform the main list (filter/sort/inject) before it renders. */
export const applyListTransforms = async (
  items: ClipboardEntry[], search: string
): Promise<ClipboardEntry[]> => {
  let current = items;
  for (const hook of [...listTransforms]) {
    try {
      const out = await hook.fn(current, { search, api: actionApi });
      if (Array.isArray(out)) current = out;
    } catch (err) { console.error(`[plugin:${hook.plugin}] listTransform failed`, err); }
  }
  for (const hook of [...historyHooks]) {
    try {
      void Promise.resolve(hook.fn(current, actionApi)).catch((err) =>
        console.error(`[plugin:${hook.plugin}] onHistoryChange failed`, err));
    } catch (err) { console.error(`[plugin:${hook.plugin}] onHistoryChange failed`, err); }
  }
  return current;
};

export const decoratePluginItem = (item: ClipboardEntry): PluginItemDecoration[] => {
  const out: PluginItemDecoration[] = [];
  for (const hook of [...itemDecorators]) {
    try {
      const d = hook.fn(item);
      if (d && (d.badge || d.color || d.title)) out.push(d);
    } catch (err) { console.error(`[plugin:${hook.plugin}] itemDecorator failed`, err); }
  }
  return out;
};

export const runPluginToolbarButton = async (btn: PluginToolbarButton) => {
  try { await btn.run(actionApi); }
  catch (err) { showPluginToast(`${btn.label}: ${errText(err)}`); }
};

const pluginWindowApi = {
  show: () => getCurrentWindow().show(),
  hide: () => invoke("hide_window_cmd"),
  toggle: () => invoke("toggle_window_cmd"),
  focus: () => getCurrentWindow().setFocus(),
  setSize: (width: number, height: number) => getCurrentWindow().setSize(new LogicalSize(width, height)),
  setPosition: (x: number, y: number) => getCurrentWindow().setPosition(new LogicalPosition(x, y)),
  setAlwaysOnTop: (on: boolean) => getCurrentWindow().setAlwaysOnTop(on),
  innerSize: () => getCurrentWindow().innerSize(),
  innerPosition: () => getCurrentWindow().innerPosition(),
  isVisible: () => getCurrentWindow().isVisible(),
  startDragging: () => getCurrentWindow().startDragging(),
};

// ---------------------------------------------------------------------------
// The TieZ object handed to one plugin generation. Every registrar checks
// the record phase, so a disabled/reloaded plugin's leftover closures cannot
// resurrect registrations into the new generation.
// ---------------------------------------------------------------------------

interface LoadCollections {
  actions: PluginAction[];
  panels: PluginPanel[];
  settingDefs: PluginSettingDef[];
  trayItems: PluginTrayItem[];
  settingsSections: PluginSettingsSection[];
  toolbarButtons: PluginToolbarButton[];
}

const buildPluginApi = (record: PluginRecord, plugin: PluginInfo, cols: LoadCollections) => {
  const { fileName } = plugin;
  const warn = (message: string) => record.warn(message);

  const addHook = <F>(registry: Array<HookEntry<F>>, what: string, fn: F): boolean => {
    if (!canRegister(record)) { staleWarn(record, what); return false; }
    if (typeof fn !== "function") { warn(`${what} 需要传入函数，已忽略`); return false; }
    if (registry.some((h) => h.file === fileName && h.fn === fn)) {
      warn(`${what} 重复注册同一函数，已忽略`);
      return false;
    }
    registry.push({ plugin: plugin.name, file: fileName, fn });
    return true;
  };

  /** Tracked listen(): the unlisten fn is owned by the record and called on
   *  disable/reload even if the plugin never calls it. */
  const trackedListen = (event: string, handler: (e: never) => void) => {
    if (!canRegister(record)) {
      staleWarn(record, "listen");
      return Promise.resolve(() => {});
    }
    let wrapped: (() => void) | null = null;
    return (listen as (ev: string, h: (e: never) => void) => Promise<() => void>)(event, handler)
      .then((unlisten) => {
        let done = false;
        wrapped = () => {
          if (done) return;
          done = true;
          record.unlisteners.delete(wrapped!);
          try { unlisten(); } catch { /* already gone */ }
        };
        if (canRegister(record)) record.unlisteners.add(wrapped);
        else wrapped(); // plugin was unloaded while listen() was in flight
        return wrapped;
      });
  };

  /** Convenience event hooks: failures are logged, never unhandled. */
  const trackedListenQuiet = (event: string, fn: (payload: unknown, api: PluginActionApi) => void) => {
    if (typeof fn !== "function") { warn(`监听 ${event} 需要传入函数，已忽略`); return Promise.resolve(() => {}); }
    return trackedListen(event, (e: { payload: unknown }) => {
      try { fn(e.payload, actionApi); }
      catch (err) { console.error(`[plugin:${plugin.name}] ${event} handler failed`, err); }
    }).catch((err) => {
      console.error(`[plugin:${plugin.name}] listen ${event} failed`, err);
      return () => {};
    });
  };

  const onLoadRegistrar = (fn: LifecycleFn) => {
    if (typeof fn !== "function") { warn("onLoad 需要传入函数，已忽略"); return; }
    if (record.phase === "loading") { record.onLoadFns.push(fn); return; }
    if (record.phase === "loaded") {
      // Registered late (async init): run it now instead of dropping it.
      void Promise.resolve().then(() => fn(record.api ?? {})).catch((err) => {
        console.error(`[plugin:${plugin.name}] late onLoad failed`, err);
        showPluginToast(`${plugin.name}: ${errText(err)}`);
      });
      return;
    }
    staleWarn(record, "onLoad");
  };
  const onUnloadRegistrar = (fn: LifecycleFn) => {
    if (typeof fn !== "function") { warn("onUnload 需要传入函数，已忽略"); return; }
    if (record.phase === "unloaded") { staleWarn(record, "onUnload"); return; }
    record.onUnloadFns.push(fn);
  };

  const api: Record<string, unknown> = {
    onLoad: onLoadRegistrar,
    onUnload: onUnloadRegistrar,
    onPaste: (fn: PluginTransform) => addHook(pasteHooks, "onPaste", fn),
    onCopy: (fn: PluginTransform) => addHook(copyHooks, "onCopy", fn),
    onCapture: (fn: PluginCaptureHook) => addHook(captureHooks, "onCapture", fn),
    onSelect: (fn: HookEntry<(item: ClipboardEntry | null, api: PluginActionApi) => void | Promise<void>>["fn"]) =>
      addHook(selectHooks, "onSelect", fn),
    registerSearchFilter: (fn: PluginSearchFilter) => addHook(searchFilters, "registerSearchFilter", fn),
    onSearchQuery: (fn: HookEntry<(term: string) => string | void | undefined | Promise<string | void | undefined>>["fn"]) =>
      addHook(searchQueryHooks, "onSearchQuery", fn),
    registerListTransform: (fn: PluginListTransform) => addHook(listTransforms, "registerListTransform", fn),
    onHistoryChange: (fn: HookEntry<(items: ClipboardEntry[], api: PluginActionApi) => void | Promise<void>>["fn"]) =>
      addHook(historyHooks, "onHistoryChange", fn),
    registerItemDecorator: (fn: PluginItemDecorator) => addHook(itemDecorators, "registerItemDecorator", fn),

    registerAction: (action: { id: string; label: string; run: PluginAction["run"] }) => {
      if (!canRegister(record)) { staleWarn(record, "registerAction"); return false; }
      if (!action || typeof action.run !== "function" || !action.label) {
        warn("registerAction 需要 label 和 run 函数，已忽略"); return false;
      }
      const key = `${fileName}:${action.id || action.label}`;
      if (cols.actions.some((a) => a.key === key)) { warn(`动作 id 重复: ${action.id || action.label}，已忽略`); return false; }
      cols.actions.push({
        key, pluginName: plugin.name, pluginFile: fileName,
        id: String(action.id || action.label), label: String(action.label), run: action.run,
      });
      return true;
    },
    registerTrayItem: (item: { id: string; label: string; run: PluginTrayItem["run"] }) => {
      if (!canRegister(record)) { staleWarn(record, "registerTrayItem"); return false; }
      if (!item || typeof item.run !== "function" || !item.label) {
        warn("registerTrayItem 需要 label 和 run 函数，已忽略"); return false;
      }
      const key = `${fileName}:${item.id || item.label}`;
      if (cols.trayItems.some((i) => i.key === key)) { warn(`托盘项 id 重复: ${item.id || item.label}，已忽略`); return false; }
      cols.trayItems.push({
        key, pluginName: plugin.name, pluginFile: fileName,
        id: String(item.id || item.label), label: String(item.label), run: item.run,
      });
      return true;
    },
    registerSettingsSection: (section: { id: string; label: string; render: PluginSettingsSection["render"] }) => {
      if (!canRegister(record)) { staleWarn(record, "registerSettingsSection"); return false; }
      if (!section || typeof section.render !== "function" || !section.label) {
        warn("registerSettingsSection 需要 label 和 render 函数，已忽略"); return false;
      }
      const key = `${fileName}:${section.id || section.label}`;
      if (cols.settingsSections.some((i) => i.key === key)) { warn(`设置区 id 重复: ${section.id || section.label}，已忽略`); return false; }
      cols.settingsSections.push({
        key, pluginName: plugin.name, pluginFile: fileName,
        id: String(section.id || section.label), label: String(section.label), render: section.render,
      });
      return true;
    },
    registerPanel: (panel: { id: string; title: string; render: PluginPanel["render"] }) => {
      if (!canRegister(record)) { staleWarn(record, "registerPanel"); return false; }
      if (!panel || typeof panel.render !== "function" || !panel.title) {
        warn("registerPanel 需要 title 和 render 函数，已忽略"); return false;
      }
      const key = `${fileName}:${panel.id || panel.title}`;
      if (cols.panels.some((p) => p.key === key)) { warn(`面板 id 重复: ${panel.id || panel.title}，已忽略`); return false; }
      cols.panels.push({
        key, pluginName: plugin.name, pluginFile: fileName,
        id: String(panel.id || panel.title), title: String(panel.title), render: panel.render,
      });
      return true;
    },
    registerToolbarButton: (btn: { id: string; label: string; run: PluginToolbarButton["run"] }) => {
      if (!canRegister(record)) { staleWarn(record, "registerToolbarButton"); return false; }
      if (!btn || typeof btn.run !== "function" || !btn.label) {
        warn("registerToolbarButton 需要 label 和 run 函数，已忽略"); return false;
      }
      const key = `${fileName}:${btn.id || btn.label}`;
      if (cols.toolbarButtons.some((b) => b.key === key)) { warn(`工具栏按钮 id 重复: ${btn.id || btn.label}，已忽略`); return false; }
      cols.toolbarButtons.push({
        key, pluginName: plugin.name, pluginFile: fileName,
        id: String(btn.id || btn.label), label: String(btn.label), run: btn.run,
      });
      return true;
    },
    registerHotkey: (combo: string, fn: (api: PluginActionApi) => void | Promise<void>, opts?: { global?: boolean }) => {
      if (!canRegister(record)) { staleWarn(record, "registerHotkey"); return false; }
      if (typeof fn !== "function") { warn("registerHotkey 需要传入函数，已忽略"); return false; }
      const comboText = String(combo ?? "").trim();
      const invalid = validateCombo(comboText);
      if (invalid) { warn(invalid); return false; }
      if (opts?.global) {
        const key = `${fileName}:${comboText}`;
        if (globalHotkeys.some((h) => h.key === key)) { warn(`全局快捷键重复: ${comboText}，已忽略`); return false; }
        const clash = globalHotkeys.find((h) => h.combo.toLowerCase() === comboText.toLowerCase());
        if (clash) warn(`全局快捷键 ${comboText} 与插件 ${clash.plugin} 冲突，后注册的可能不生效`);
        globalHotkeys.push({ key, plugin: plugin.name, file: fileName, combo: comboText, fn });
      } else {
        if (localHotkeys.some((h) => h.file === fileName && h.combo.toLowerCase() === comboText.toLowerCase())) {
          warn(`快捷键重复: ${comboText}，已忽略`); return false;
        }
        localHotkeys.push({ plugin: plugin.name, file: fileName, combo: comboText, fn });
      }
      return true;
    },
    injectCSS: (css: string) => {
      if (!canRegister(record)) { staleWarn(record, "injectCSS"); return null; }
      const text = typeof css === "string" ? css : "";
      if (!text.trim()) { warn("injectCSS 内容为空，已忽略"); return null; }
      if (record.styleTexts.has(text)) { warn("injectCSS 重复注入相同样式，已忽略"); return null; }
      if (typeof document === "undefined") return null;
      const el = document.createElement("style");
      el.dataset.plugin = fileName;
      el.textContent = text;
      document.head.appendChild(el);
      record.styleEls.add(el);
      record.styleTexts.add(text);
      return el;
    },
    schedule: (ms: number, fn: (api: PluginActionApi) => void | Promise<void>) => {
      if (!canRegister(record)) { staleWarn(record, "schedule"); return 0; }
      if (typeof fn !== "function") { warn("schedule 需要传入函数，已忽略"); return 0; }
      const interval = Number(ms);
      if (!Number.isFinite(interval) || interval <= 0) {
        warn(`schedule 间隔无效: ${String(ms)}，已忽略`); return 0;
      }
      const timer = setInterval(() => {
        try {
          void Promise.resolve(fn(actionApi)).catch((err) =>
            console.error(`[plugin:${plugin.name}] schedule failed`, err));
        } catch (err) { console.error(`[plugin:${plugin.name}] schedule failed`, err); }
      }, Math.max(1, interval));
      record.timers.add(timer);
      return timer;
    },
    /** Cancel a TieZ.schedule timer early. */
    unschedule: (timer: ReturnType<typeof setInterval>) => {
      if (record.timers.delete(timer)) clearInterval(timer);
    },

    toast: actionApi.toast,
    storage: makeStorage(fileName),
    addSetting: (def: { key: string; label: string; type?: string; default?: boolean | string }) => {
      if (!canRegister(record)) { staleWarn(record, "addSetting"); return false; }
      if (!def || !def.key || !def.label) { warn("addSetting 需要 key 和 label，已忽略"); return false; }
      const key = String(def.key);
      if (cols.settingDefs.some((d) => d.pluginFile === fileName && d.key === key)) {
        warn(`设置项 key 重复: ${key}，已忽略`); return false;
      }
      if (def.type !== undefined && def.type !== "toggle" && def.type !== "text") {
        warn(`设置项 ${key} 类型不认识: ${String(def.type)}，按开关处理`);
      }
      const type = def.type === "text" ? "text" : "toggle";
      const settingDef: PluginSettingDef = {
        pluginFile: fileName, pluginName: plugin.name, key, label: String(def.label), type,
        defaultValue: type === "toggle" ? false : "",
      };
      settingDef.defaultValue = coerceSettingValue(
        settingDef, def.default ?? settingDef.defaultValue);
      cols.settingDefs.push(settingDef);
      return true;
    },
    getSetting: async (key: string) => {
      const def = cols.settingDefs.find((d) => d.pluginFile === fileName && d.key === key);
      const value = await makeStorage(fileName).get(`setting:${key}`);
      if (value === undefined) return def?.defaultValue;
      return def ? coerceSettingValue(def, value) : value;
    },
    window: pluginWindowApi,
    app: {
      getSettings: () => invoke<Record<string, string>>("get_settings"),
      saveSetting: (key: string, value: string) => invoke("save_setting", { key, value: String(value) }),
      quit: () => invoke("quit"),
      relaunch: () => invoke("relaunch"),
      notify: (title: string, body?: string) => invoke("send_system_notification", { title, body: body || "" }),
    },
    onClipboardChange: (fn: (payload: unknown, api: PluginActionApi) => void) =>
      trackedListenQuiet("clipboard-changed", fn),
    onSettingsChange: (fn: (payload: unknown, api: PluginActionApi) => void) =>
      trackedListenQuiet("settings-changed", fn),
    onSyncStatus: async (fn: (payload: unknown, api: PluginActionApi) => void) => {
      const unlisteners = await Promise.all([
        trackedListenQuiet("mqtt-status", fn),
        trackedListenQuiet("cloud-sync-status", fn),
      ]);
      return () => unlisteners.forEach((u) => u());
    },
    getItems: actionApi.getItems,
    searchItems: actionApi.searchItems,
    invoke,
    listen: trackedListen,
    emit,
  };
  record.api = api;
  return { api, onLoadRegistrar, onUnloadRegistrar };
};

// ---------------------------------------------------------------------------
// Loading. Serialized through a queue: overlapping reloads/toggles can never
// interleave registrations or let an older load overwrite a newer one.
// ---------------------------------------------------------------------------

let opQueue: Promise<unknown> = Promise.resolve();
const enqueueOp = <T>(task: () => Promise<T>): Promise<T> => {
  const run = opQueue.then(task, task);
  opQueue = run.then(() => undefined, () => undefined);
  return run;
};

/** Push tray / capture-gate / global-hotkey state to the backend (full
 *  replace, including empty). Failures become global warnings. */
const syncBackend = async (
  trayItems: PluginTrayItem[],
  warnGlobal: (message: string) => void
) => {
  const syncs: Array<[string, Promise<unknown>]> = [
    ["托盘菜单", invoke("set_plugin_tray_items", {
      items: trayItems.map((i) => ({ id: `plugin:${i.key}`, label: i.label })),
    })],
    ["捕获开关", invoke("set_plugin_capture_active", { active: captureHooks.length > 0 })],
    ["粘贴开关", invoke("set_plugin_paste_active", { active: pasteHooks.length > 0 })],
    ["全局快捷键", invoke("set_plugin_hotkeys", {
      items: globalHotkeys.map((h) => ({ id: h.key, combo: h.combo })),
    })],
  ];
  const results = await Promise.allSettled(syncs.map(([, p]) => p));
  results.forEach((result, idx) => {
    if (result.status === "rejected") {
      warnGlobal(`插件${syncs[idx][0]}同步到后端失败: ${errText(result.reason)}`);
    }
  });
  if (pasteHeartbeat) { clearInterval(pasteHeartbeat); pasteHeartbeat = null; }
  if (pasteHooks.length > 0) {
    // Same dead-man's switch as capture: without a ping for 15s the
    // backend stops asking, so Rust pastes never wait on a gone frontend.
    pasteHeartbeat = setInterval(() => {
      void invoke("set_plugin_paste_active", { active: true }).catch(() => {});
    }, 5000);
  }
  if (captureHeartbeat) { clearInterval(captureHeartbeat); captureHeartbeat = null; }
  if (captureHooks.length > 0) {
    // Backend treats the gate as dead without a ping for 15s, so a hidden/
    // released window never makes capture wait on a frontend that is gone.
    captureHeartbeat = setInterval(() => {
      void invoke("set_plugin_capture_active", { active: true }).catch(() => {});
    }, 5000);
  }
};

const normalizePlugins = (raw: unknown, warnGlobal: (m: string) => void): PluginInfo[] => {
  if (!Array.isArray(raw)) throw new Error("list_plugins 返回的不是列表");
  const seen = new Set<string>();
  const plugins: PluginInfo[] = [];
  for (const entry of raw as Array<Partial<PluginInfo>>) {
    const fileName = typeof entry?.fileName === "string" ? entry.fileName : "";
    if (!fileName) { warnGlobal("插件列表里有一条没有文件名，已跳过"); continue; }
    if (seen.has(fileName)) { warnGlobal(`插件文件重复出现: ${fileName}，只加载一次`); continue; }
    seen.add(fileName);
    plugins.push({
      fileName,
      name: typeof entry.name === "string" && entry.name ? entry.name : fileName.replace(/\.js$/i, ""),
      version: typeof entry.version === "string" ? entry.version : "",
      description: typeof entry.description === "string" ? entry.description : "",
      author: typeof entry.author === "string" ? entry.author : "",
      sizeBytes: typeof entry.sizeBytes === "number" ? entry.sizeBytes : 0,
    });
  }
  return plugins;
};

/** Collect onLoad/onUnload from module.exports / exports / return value. */
const collectExportedLifecycle = (record: PluginRecord, exported: unknown) => {
  if (typeof exported === "function") {
    if (!record.onUnloadFns.includes(exported as LifecycleFn)) {
      record.onUnloadFns.push(exported as LifecycleFn);
    }
    return;
  }
  if (!exported || typeof exported !== "object") return;
  const obj = exported as { onLoad?: unknown; onUnload?: unknown };
  if (typeof obj.onLoad === "function") {
    if (!record.onLoadFns.includes(obj.onLoad as LifecycleFn)) {
      record.onLoadFns.push(obj.onLoad as LifecycleFn);
    }
  }
  else if (obj.onLoad !== undefined) record.warn("导出的 onLoad 不是函数，已忽略");
  if (typeof obj.onUnload === "function") {
    if (!record.onUnloadFns.includes(obj.onUnload as LifecycleFn)) {
      record.onUnloadFns.push(obj.onUnload as LifecycleFn);
    }
  }
  else if (obj.onUnload !== undefined) record.warn("导出的 onUnload 不是函数，已忽略");
};

const doLoadPlugins = async (): Promise<PluginState> => {
  const warnings: Record<string, string[]> = {};
  let published = false;
  const warnFor = (file: string) => (message: string) => {
    (warnings[file] ??= []).push(message);
    console.warn(`[plugin:${file || "global"}] ${message}`);
    if (published) {
      // Late warning from a running plugin: republish so the UI refreshes.
      state = {
        ...state,
        warnings: Object.fromEntries(
          Object.entries(warnings).map(([k, v]) => [k, [...v]])),
      };
      notify();
    }
  };
  const warnGlobal = warnFor("");

  // 1. Scan first. If scanning fails, the currently running generation is
  //    left untouched instead of being torn down for a transient error.
  let plugins: PluginInfo[];
  let enabled: string[];
  const sources = new Map<string, string>();
  const errors: Record<string, string> = {};
  try {
    await invoke("ensure_example_plugins").catch((err) => {
      warnGlobal(`写入示例插件失败: ${errText(err)}`);
      return 0;
    });
    plugins = normalizePlugins(await invoke("list_plugins"), warnGlobal);
    const settings = await invoke<Record<string, string>>("get_settings");
    enabled = parseEnabled(settings?.[ENABLED_SETTING_KEY]);
    const known = new Set(plugins.map((p) => p.fileName));
    for (const fileName of enabled) {
      if (!known.has(fileName)) {
        warnGlobal(`已启用的插件文件不存在: ${fileName}（可在下方关闭它）`);
      }
    }
    for (const plugin of plugins) {
      if (!enabled.includes(plugin.fileName)) continue;
      try {
        const source = await invoke<string>("read_plugin", { fileName: plugin.fileName });
        if (typeof source !== "string" || source.trim().length === 0) {
          errors[plugin.fileName] = "插件文件为空";
        } else {
          sources.set(plugin.fileName, source);
        }
      } catch (err) {
        errors[plugin.fileName] = errText(err);
      }
    }
  } catch (err) {
    if (state.loaded && loadedRecords.size > 0) {
      state = {
        ...state,
        errors: { ...state.errors, "": errText(err) },
        warnings: { ...state.warnings, ...warnings },
      };
      notify();
      return state;
    }
    // Nothing running to preserve: publish an empty, loaded state and make
    // sure the backend does not keep stale tray items / hotkeys / capture.
    state = {
      plugins: [], enabled: [], errors: { "": errText(err) }, warnings,
      actions: [], panels: [], settingDefs: [], trayItems: [],
      settingsSections: [], toolbarButtons: [], loaded: true,
    };
    ensureBridgeListeners();
    await syncBackend([], warnGlobal);
    state = { ...state, warnings };
    notify();
    return state;
  }

  // 2. Unload the previous generation (reverse load order). onUnload
  //    failures land in warnings and never block the reload.
  for (const record of [...loadedRecords.values()].reverse()) {
    record.warn = warnFor(record.fileName);
    await cleanupRecord(record, true);
  }
  // Belt and braces: no hook from a previous generation may survive.
  pasteHooks = []; copyHooks = []; captureHooks = []; searchFilters = [];
  searchQueryHooks = []; listTransforms = []; historyHooks = [];
  itemDecorators = []; localHotkeys = []; globalHotkeys = []; selectHooks = [];

  // 3. Execute enabled plugins in list order; a plugin that throws (body or
  //    onLoad) is rolled back completely so it cannot half-register.
  const cols: LoadCollections = {
    actions: [], panels: [], settingDefs: [], trayItems: [],
    settingsSections: [], toolbarButtons: [],
  };
  for (const plugin of plugins) {
    const source = sources.get(plugin.fileName);
    if (source === undefined) continue; // disabled, or read/empty error above
    const record: PluginRecord = {
      fileName: plugin.fileName, name: plugin.name, api: null, phase: "loading",
      onLoadFns: [], onUnloadFns: [], timers: new Set(), unlisteners: new Set(),
      styleEls: new Set(), styleTexts: new Set(), warn: warnFor(plugin.fileName),
    };
    const { api, onLoadRegistrar, onUnloadRegistrar } = buildPluginApi(record, plugin, cols);
    try {
      const moduleObj: { exports: unknown } = { exports: {} };
      const exportsObj: Record<string, unknown> = {};
      moduleObj.exports = exportsObj;
      // Trusted local code (see header). Function scope keeps plugin globals
      // out of the app's module scope; it is not a security sandbox.
      const run = new Function("TieZ", "module", "exports", `"use strict";\n${source}`);
      let returned: unknown = run(api, moduleObj, exportsObj);
      if (returned && typeof (returned as Promise<unknown>).then === "function") {
        returned = await withBudget(returned as Promise<unknown>, ON_LOAD_BUDGET_MS, "插件初始化");
      }
      // `TieZ.onLoad = fn` / `TieZ.onUnload = fn` assignment style.
      if (typeof api.onLoad === "function" && api.onLoad !== onLoadRegistrar) {
        record.onLoadFns.push(api.onLoad as LifecycleFn);
      }
      if (typeof api.onUnload === "function" && api.onUnload !== onUnloadRegistrar) {
        record.onUnloadFns.push(api.onUnload as LifecycleFn);
      }
      collectExportedLifecycle(
        record, moduleObj.exports !== exportsObj ? moduleObj.exports : exportsObj);
      collectExportedLifecycle(record, returned);

      const deadline = Date.now() + ON_LOAD_BUDGET_MS;
      for (const fn of record.onLoadFns) {
        const remaining = deadline - Date.now();
        if (remaining <= 0) throw new Error(`onLoad 超时（${ON_LOAD_BUDGET_MS}ms）`);
        await withBudget(Promise.resolve(fn(api)), remaining, "onLoad");
      }
      record.onLoadFns = [];
      record.phase = "loaded";
      loadedRecords.set(plugin.fileName, record);
    } catch (err) {
      errors[plugin.fileName] = errText(err);
      // Roll back: run its onUnload for its own cleanup, then force-remove
      // hooks/timers/listeners/styles and its state collections.
      await cleanupRecord(record, true);
      const drop = <T extends { pluginFile: string }>(arr: T[]) => {
        for (let i = arr.length - 1; i >= 0; i -= 1) {
          if (arr[i].pluginFile === plugin.fileName) arr.splice(i, 1);
        }
      };
      drop(cols.actions); drop(cols.panels); drop(cols.settingDefs);
      drop(cols.trayItems); drop(cols.settingsSections); drop(cols.toolbarButtons);
    }
  }

  // 4. Sync backend doors (full replace incl. empty), then publish once so
  //    subscribers never see a half-loaded generation.
  ensureBridgeListeners();
  await syncBackend(cols.trayItems, warnGlobal);
  state = {
    plugins, enabled, errors, warnings,
    actions: cols.actions, panels: cols.panels, settingDefs: cols.settingDefs,
    trayItems: cols.trayItems, settingsSections: cols.settingsSections,
    toolbarButtons: cols.toolbarButtons, loaded: true,
  };
  published = true;
  notify();
  return state;
};

/** (Re)scan the plugins folder and execute every enabled plugin.
 *  Concurrent calls are serialized in call order. */
export const loadPlugins = (): Promise<PluginState> => enqueueOp(doLoadPlugins);

export const setPluginEnabled = (fileName: string, enable: boolean): Promise<PluginState> =>
  enqueueOp(async () => {
    if (!fileName) throw new Error("插件文件名为空");
    const enabled = enable
      ? [...new Set([...state.enabled, fileName])]
      : state.enabled.filter((name) => name !== fileName);
    await invoke("save_setting", { key: ENABLED_SETTING_KEY, value: JSON.stringify(enabled) });
    // Reflect the persisted switch immediately; the reload below publishes
    // the new registrations (and calls the disabled plugin's onUnload).
    state = { ...state, enabled };
    notify();
    return doLoadPlugins();
  });

export const runPluginAction = async (action: PluginAction, item: ClipboardEntry) => {
  try {
    await action.run(item, actionApi);
  } catch (err) {
    console.error(`[plugin:${action.pluginName}] action ${action.id} failed`, err);
    showPluginToast(`${action.label}: ${errText(err)}`);
  }
};

/** Fire onSelect hooks; errors are isolated per plugin. */
export const notifyPluginSelect = (item: ClipboardEntry | null) => {
  for (const hook of [...selectHooks]) {
    try {
      void Promise.resolve(hook.fn(item, actionApi)).catch((err) =>
        console.error(`[plugin:${hook.plugin}] onSelect failed`, err)
      );
    } catch (err) {
      console.error(`[plugin:${hook.plugin}] onSelect failed`, err);
    }
  }
};

export const hasSelectHooks = () => selectHooks.length > 0;

/** Cleanup fns returned by panel/section render(), run before re-render. */
const renderCleanups = new WeakMap<HTMLElement, () => void>();

const renderInto = async (
  container: HTMLElement,
  label: string,
  pluginName: string,
  render: () => unknown
) => {
  const prevCleanup = renderCleanups.get(container);
  if (prevCleanup) {
    renderCleanups.delete(container);
    try { prevCleanup(); } catch (err) { console.error(`[plugin:${pluginName}] render cleanup failed`, err); }
  }
  container.innerHTML = "";
  try {
    const cleanup = await render();
    if (typeof cleanup === "function") {
      renderCleanups.set(container, cleanup as () => void);
    }
  } catch (err) {
    console.error(`[plugin:${pluginName}] ${label} failed`, err);
    container.textContent = `${label}: ${errText(err)}`;
  }
};

/** Render a plugin panel into a container; errors show in place. A cleanup
 *  function returned by render() runs before the next render. */
export const renderPluginPanel = async (
  panel: PluginPanel,
  container: HTMLElement,
  item: ClipboardEntry | null
) => renderInto(container, panel.title, panel.pluginName, () => panel.render(container, item, actionApi));

/** Render a plugin settings section into a container; errors show in place. */
export const renderPluginSettingsSection = async (
  section: PluginSettingsSection,
  container: HTMLElement
) => renderInto(container, section.label, section.pluginName, () => section.render(container, actionApi));
