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
 * Plugins are trusted local code the user placed there themselves and run
 * with the SAME privileges as the app itself: full backend command access,
 * window/document/fetch/localStorage globals, network. Only enable plugins
 * you wrote or reviewed. See PLUGINS.md for the full command list.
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
  copyText: (text: string) => Promise<void>;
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
  id: string;
  label: string;
  run: (item: ClipboardEntry, api: PluginActionApi) => void | Promise<void>;
}

export interface PluginTrayItem {
  key: string;
  pluginName: string;
  id: string;
  label: string;
  run: (api: PluginActionApi) => void | Promise<void>;
}

export interface PluginSettingsSection {
  key: string;
  pluginName: string;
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
  key: string; pluginName: string; id: string; label: string;
  run: (api: PluginActionApi) => void | Promise<void>;
}
export interface PluginItemDecoration { badge?: string; color?: string; title?: string }
export type PluginItemDecorator = (item: ClipboardEntry) => PluginItemDecoration | void | undefined;

export interface PluginState {
  plugins: PluginInfo[];
  enabled: string[];
  /** fileName -> load error message */
  errors: Record<string, string>;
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

let state: PluginState = { plugins: [], enabled: [], errors: {}, actions: [], panels: [], settingDefs: [], trayItems: [], settingsSections: [], toolbarButtons: [], loaded: false };
let pasteHooks: Array<{ plugin: string; fn: PluginTransform }> = [];
let copyHooks: Array<{ plugin: string; fn: PluginTransform }> = [];
let captureHooks: Array<{ plugin: string; fn: PluginCaptureHook }> = [];
let searchFilters: Array<{ plugin: string; fn: PluginSearchFilter }> = [];
let searchQueryHooks: Array<{ plugin: string; fn: (term: string) => string | void | undefined | Promise<string | void | undefined> }> = [];
let listTransforms: Array<{ plugin: string; fn: PluginListTransform }> = [];
let historyHooks: Array<{ plugin: string; fn: (items: ClipboardEntry[], api: PluginActionApi) => void | Promise<void> }> = [];
let itemDecorators: Array<{ plugin: string; fn: PluginItemDecorator }> = [];
let localHotkeys: Array<{ plugin: string; combo: string; fn: (api: PluginActionApi) => void | Promise<void> }> = [];
let globalHotkeys: Array<{ key: string; plugin: string; combo: string; fn: (api: PluginActionApi) => void | Promise<void> }> = [];
let pluginStyleEls: HTMLStyleElement[] = [];
let selectHooks: Array<{ plugin: string; fn: (item: ClipboardEntry | null, api: PluginActionApi) => void | Promise<void> }> = [];
const listeners = new Set<() => void>();
let toastHandler: ((message: string) => void) | null = null;

const notify = () => listeners.forEach((listener) => listener());

export const subscribePlugins = (listener: () => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};

export const getPluginState = (): PluginState => state;

export const setPluginToastHandler = (handler: (message: string) => void) => {
  toastHandler = handler;
};

export const hasPasteHooks = () => pasteHooks.length > 0;
export const hasCopyHooks = () => copyHooks.length > 0;

const parseEnabled = (raw: string | undefined): string[] => {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((v) => typeof v === "string") : [];
  } catch {
    return [];
  }
};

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
    await invoke("copy_to_clipboard", {
      content: text,
      contentType: "text",
      paste: false,
      id: 0,
      deleteAfterUse: false,
      pasteWithFormat: false,
      moveToTop: false,
    });
  },
  pasteText: async (text) => {
    await invoke("copy_to_clipboard", {
      content: text,
      contentType: "text",
      paste: true,
      id: 0,
      deleteAfterUse: false,
      pasteWithFormat: false,
      moveToTop: false,
    });
  },
  toast: (message) => toastHandler?.(String(message)),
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

let bridgeListenersReady = false;
let captureHeartbeat: ReturnType<typeof setInterval> | null = null;

/** Run onCapture hooks in order with a hard deadline. Exported for tests.
 *  A hook that throws or overruns is skipped; drop wins immediately. */
export const runCaptureHooks = async (
  event: PluginCaptureEvent,
  budgetMs = 250
): Promise<{ text: string; drop: boolean }> => {
  let text = event.text;
  const deadline = Date.now() + budgetMs;
  for (const hook of captureHooks) {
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
const ensureBridgeListeners = () => {
  if (bridgeListenersReady) return;
  bridgeListenersReady = true;
  void listen<string>("plugin-tray-click", (event) => {
    const item = state.trayItems.find((i) => i.key === event.payload || `plugin:${i.key}` === event.payload);
    if (!item) return;
    try {
      void Promise.resolve(item.run(actionApi)).catch((err) =>
        console.error(`[plugin:${item.pluginName}] tray item failed`, err));
    } catch (err) {
      console.error(`[plugin:${item.pluginName}] tray item failed`, err);
    }
  }).catch(() => {});
  void listen<string>("plugin-hotkey", (event) => {
    const hk = globalHotkeys.find((h) => h.key === event.payload);
    if (!hk) return;
    try { void Promise.resolve(hk.fn(actionApi)).catch((err) => console.error(`[plugin:${hk.plugin}] hotkey failed`, err)); }
    catch (err) { console.error(`[plugin:${hk.plugin}] hotkey failed`, err); }
  }).catch(() => {});
  if (typeof document !== "undefined") {
    document.addEventListener("keydown", (e) => {
      for (const hk of localHotkeys) {
        if (matchCombo(e, hk.combo)) {
          e.preventDefault();
          try { void Promise.resolve(hk.fn(actionApi)).catch((err) => console.error(`[plugin:${hk.plugin}] hotkey failed`, err)); }
          catch (err) { console.error(`[plugin:${hk.plugin}] hotkey failed`, err); }
        }
      }
    });
  }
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

/** Per-plugin persisted storage, isolated by file name, in app settings. */
const makeStorage = (fileName: string): PluginStorage => {
  const settingKey = `app.plugin_data.${fileName}`;
  const readAll = async (): Promise<Record<string, unknown>> => {
    try {
      const settings = await invoke<Record<string, string>>("get_settings");
      const parsed = JSON.parse(settings[settingKey] || "{}");
      return parsed && typeof parsed === "object" ? parsed : {};
    } catch {
      return {};
    }
  };
  const writeAll = async (data: Record<string, unknown>) => {
    await invoke("save_setting", { key: settingKey, value: JSON.stringify(data) });
  };
  return {
    get: async (key) => (await readAll())[key],
    set: async (key, value) => {
      const data = await readAll();
      data[key] = value;
      await writeAll(data);
    },
    remove: async (key) => {
      const data = await readAll();
      delete data[key];
      await writeAll(data);
    },
  };
};

/** Read/write a plugin setting value (used by the settings UI). */
export const getPluginSettingValue = async (def: PluginSettingDef) => {
  const value = await makeStorage(def.pluginFile).get(`setting:${def.key}`);
  return value === undefined ? def.defaultValue : value;
};
export const setPluginSettingValue = async (def: PluginSettingDef, value: boolean | string) => {
  await makeStorage(def.pluginFile).set(`setting:${def.key}`, value);
};

const matchCombo = (e: KeyboardEvent, combo: string): boolean => {
  const parts = combo.split("+").map((x) => x.trim().toLowerCase()).filter(Boolean);
  const key = parts[parts.length - 1];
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
  for (const hook of searchQueryHooks) {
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
  for (const hook of searchFilters) {
    try {
      const out = await hook.fn({ term, results: current, api: actionApi });
      if (Array.isArray(out)) {
        const seen = new Set(current.map((i) => i.id));
        current = [...current, ...out.filter((i) => i && !seen.has(i.id))];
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
  for (const hook of listTransforms) {
    try {
      const out = await hook.fn(current, { search, api: actionApi });
      if (Array.isArray(out)) current = out;
    } catch (err) { console.error(`[plugin:${hook.plugin}] listTransform failed`, err); }
  }
  for (const hook of historyHooks) {
    try { void Promise.resolve(hook.fn(current, actionApi)).catch(() => {}); } catch { /* isolated */ }
  }
  return current;
};

export const decoratePluginItem = (item: ClipboardEntry): PluginItemDecoration[] => {
  const out: PluginItemDecoration[] = [];
  for (const hook of itemDecorators) {
    try {
      const d = hook.fn(item);
      if (d && (d.badge || d.color)) out.push(d);
    } catch { /* isolated */ }
  }
  return out;
};

export const runPluginToolbarButton = async (btn: PluginToolbarButton) => {
  try { await btn.run(actionApi); }
  catch (err) { toastHandler?.(`${btn.label}: ${err instanceof Error ? err.message : String(err)}`); }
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

/** (Re)scan the plugins folder and execute every enabled plugin. */
export const loadPlugins = async (): Promise<PluginState> => {
  pasteHooks = [];
  copyHooks = [];
  selectHooks = [];
  captureHooks = [];
  searchFilters = [];
  searchQueryHooks = [];
  listTransforms = [];
  historyHooks = [];
  itemDecorators = [];
  localHotkeys = [];
  globalHotkeys = [];
  for (const el of pluginStyleEls) el.remove();
  pluginStyleEls = [];
  const errors: Record<string, string> = {};
  const actions: PluginAction[] = [];
  const panels: PluginPanel[] = [];
  const settingDefs: PluginSettingDef[] = [];
  const trayItems: PluginTrayItem[] = [];
  const settingsSections: PluginSettingsSection[] = [];
  const toolbarButtons: PluginToolbarButton[] = [];
  let plugins: PluginInfo[] = [];
  let enabled: string[] = [];
  try {
    await invoke("ensure_example_plugins").catch(() => 0);
    plugins = await invoke<PluginInfo[]>("list_plugins");
    const settings = await invoke<Record<string, string>>("get_settings");
    enabled = parseEnabled(settings[ENABLED_SETTING_KEY]);
  } catch (err) {
    state = { plugins, enabled, errors: { "": String(err) }, actions, panels, settingDefs, trayItems, settingsSections, toolbarButtons, loaded: true };
    notify();
    return state;
  }

  for (const plugin of plugins) {
    if (!enabled.includes(plugin.fileName)) continue;
    try {
      const source = await invoke<string>("read_plugin", { fileName: plugin.fileName });
      const api = {
        onPaste: (fn: PluginTransform) => {
          if (typeof fn === "function") pasteHooks.push({ plugin: plugin.name, fn });
        },
        onCopy: (fn: PluginTransform) => {
          if (typeof fn === "function") copyHooks.push({ plugin: plugin.name, fn });
        },
        registerAction: (action: { id: string; label: string; run: PluginAction["run"] }) => {
          if (!action || typeof action.run !== "function" || !action.label) return;
          actions.push({
            key: `${plugin.fileName}:${action.id || action.label}`,
            pluginName: plugin.name,
            id: String(action.id || action.label),
            label: String(action.label),
            run: action.run,
          });
        },
        registerTrayItem: (item: { id: string; label: string; run: PluginTrayItem["run"] }) => {
          if (!item || typeof item.run !== "function" || !item.label) return;
          const key = `${plugin.fileName}:${item.id || item.label}`;
          if (trayItems.some((i) => i.key === key)) return;
          trayItems.push({ key, pluginName: plugin.name, id: String(item.id || item.label), label: String(item.label), run: item.run });
        },
        registerSettingsSection: (section: { id: string; label: string; render: PluginSettingsSection["render"] }) => {
          if (!section || typeof section.render !== "function" || !section.label) return;
          const key = `${plugin.fileName}:${section.id || section.label}`;
          if (settingsSections.some((i) => i.key === key)) return;
          settingsSections.push({ key, pluginName: plugin.name, id: String(section.id || section.label), label: String(section.label), render: section.render });
        },
        onCapture: (fn: PluginCaptureHook) => {
          if (typeof fn === "function") captureHooks.push({ plugin: plugin.name, fn });
        },
        toast: actionApi.toast,
        registerPanel: (panel: { id: string; title: string; render: PluginPanel["render"] }) => {
          if (!panel || typeof panel.render !== "function" || !panel.title) return;
          panels.push({
            key: `${plugin.fileName}:${panel.id || panel.title}`,
            pluginName: plugin.name,
            id: String(panel.id || panel.title),
            title: String(panel.title),
            render: panel.render,
          });
        },
        onSelect: (fn: (item: ClipboardEntry | null, api: PluginActionApi) => void | Promise<void>) => {
          if (typeof fn === "function") selectHooks.push({ plugin: plugin.name, fn });
        },
        storage: makeStorage(plugin.fileName),
        addSetting: (def: { key: string; label: string; type?: string; default?: boolean | string }) => {
          if (!def || !def.key || !def.label) return;
          const type = def.type === "text" ? "text" : "toggle";
          settingDefs.push({
            pluginFile: plugin.fileName,
            pluginName: plugin.name,
            key: String(def.key),
            label: String(def.label),
            type,
            defaultValue: def.default ?? (type === "toggle" ? false : ""),
          });
        },
        getSetting: async (key: string) => {
          const def = settingDefs.find(
            (d) => d.pluginFile === plugin.fileName && d.key === key
          );
          const value = await makeStorage(plugin.fileName).get(`setting:${key}`);
          return value === undefined ? def?.defaultValue : value;
        },
        registerSearchFilter: (fn: PluginSearchFilter) => {
          if (typeof fn === "function") searchFilters.push({ plugin: plugin.name, fn });
        },
        onSearchQuery: (fn: (term: string) => string | void | undefined | Promise<string | void | undefined>) => {
          if (typeof fn === "function") searchQueryHooks.push({ plugin: plugin.name, fn });
        },
        registerListTransform: (fn: PluginListTransform) => {
          if (typeof fn === "function") listTransforms.push({ plugin: plugin.name, fn });
        },
        onHistoryChange: (fn: (items: ClipboardEntry[], api: PluginActionApi) => void | Promise<void>) => {
          if (typeof fn === "function") historyHooks.push({ plugin: plugin.name, fn });
        },
        registerItemDecorator: (fn: PluginItemDecorator) => {
          if (typeof fn === "function") itemDecorators.push({ plugin: plugin.name, fn });
        },
        registerToolbarButton: (btn: { id: string; label: string; run: PluginToolbarButton["run"] }) => {
          if (!btn || typeof btn.run !== "function" || !btn.label) return;
          const key = `${plugin.fileName}:${btn.id || btn.label}`;
          if (toolbarButtons.some((b) => b.key === key)) return;
          toolbarButtons.push({ key, pluginName: plugin.name, id: String(btn.id || btn.label), label: String(btn.label), run: btn.run });
        },
        registerHotkey: (combo: string, fn: (api: PluginActionApi) => void | Promise<void>, opts?: { global?: boolean }) => {
          if (!combo || typeof fn !== "function") return;
          if (opts?.global) {
            globalHotkeys.push({ key: `${plugin.fileName}:${combo}`, plugin: plugin.name, combo: String(combo), fn });
          } else {
            localHotkeys.push({ plugin: plugin.name, combo: String(combo), fn });
          }
        },
        injectCSS: (css: string) => {
          if (typeof document === "undefined" || !css) return;
          const el = document.createElement("style");
          el.dataset.plugin = plugin.fileName;
          el.textContent = String(css);
          document.head.appendChild(el);
          pluginStyleEls.push(el);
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
          listen("clipboard-changed", (e) => fn(e.payload, actionApi)),
        onSettingsChange: (fn: (payload: unknown, api: PluginActionApi) => void) =>
          listen("settings-changed", (e) => fn(e.payload, actionApi)),
        onSyncStatus: (fn: (payload: unknown, api: PluginActionApi) => void) => {
          void listen("mqtt-status", (e) => fn(e.payload, actionApi));
          return listen("cloud-sync-status", (e) => fn(e.payload, actionApi));
        },
        schedule: (ms: number, fn: (api: PluginActionApi) => void) =>
          setInterval(() => { try { fn(actionApi); } catch { /* isolated */ } }, ms),
        getItems: actionApi.getItems,
        searchItems: actionApi.searchItems,
        invoke,
        listen,
        emit,
      };
      // Trusted local code (see header). Function scope keeps plugin globals
      // out of the app's module scope; it is not a security sandbox.
      const run = new Function("TieZ", `"use strict";\n${source}`);
      run(api);
    } catch (err) {
      errors[plugin.fileName] = err instanceof Error ? err.message : String(err);
    }
  }

  state = { plugins, enabled, errors, actions, panels, settingDefs, trayItems, settingsSections, toolbarButtons, loaded: true };
  ensureBridgeListeners();
  // Sync backend doors; failures (older backend) must not break loading.
  void invoke("set_plugin_tray_items", {
    items: trayItems.map((i) => ({ id: `plugin:${i.key}`, label: i.label })),
  }).catch(() => {});
  void invoke("set_plugin_capture_active", { active: captureHooks.length > 0 }).catch(() => {});
  void invoke("set_plugin_hotkeys", {
    items: globalHotkeys.map((h) => ({ id: h.key, combo: h.combo })),
  }).catch(() => {});
  if (captureHeartbeat) { clearInterval(captureHeartbeat); captureHeartbeat = null; }
  if (captureHooks.length > 0) {
    // Backend treats the gate as dead without a ping for 15s, so a hidden/
    // released window never makes capture wait on a frontend that is gone.
    captureHeartbeat = setInterval(() => {
      void invoke("set_plugin_capture_active", { active: true }).catch(() => {});
    }, 5000);
  }
  notify();
  return state;
};

export const setPluginEnabled = async (fileName: string, enable: boolean) => {
  const enabled = enable
    ? [...new Set([...state.enabled, fileName])]
    : state.enabled.filter((name) => name !== fileName);
  await invoke("save_setting", { key: ENABLED_SETTING_KEY, value: JSON.stringify(enabled) });
  state = { ...state, enabled };
  notify();
  await loadPlugins();
};

const runHooks = async (
  hooks: Array<{ plugin: string; fn: PluginTransform }>,
  text: string,
  item: PluginItemMeta
): Promise<string> => {
  let current = text;
  for (const hook of hooks) {
    try {
      const next = await hook.fn(current, item);
      if (typeof next === "string") current = next;
    } catch (err) {
      // A broken plugin must never break paste/copy.
      console.error(`[plugin:${hook.plugin}] transform failed`, err);
    }
  }
  return current;
};

/** Apply onPaste hooks; returns the (possibly unchanged) text. */
export const applyPastePlugins = (text: string, item: PluginItemMeta) =>
  runHooks(pasteHooks, text, item);

/** Apply onCopy hooks; returns the (possibly unchanged) text. */
export const applyCopyPlugins = (text: string, item: PluginItemMeta) =>
  runHooks(copyHooks, text, item);

export const runPluginAction = async (action: PluginAction, item: ClipboardEntry) => {
  try {
    await action.run(item, actionApi);
  } catch (err) {
    console.error(`[plugin:${action.pluginName}] action ${action.id} failed`, err);
    toastHandler?.(`${action.label}: ${err instanceof Error ? err.message : String(err)}`);
  }
};

/** Fire onSelect hooks; errors are isolated per plugin. */
export const notifyPluginSelect = (item: ClipboardEntry | null) => {
  for (const hook of selectHooks) {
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

/** Render a plugin panel into a container; errors show in place. */
export const renderPluginPanel = async (
  panel: PluginPanel,
  container: HTMLElement,
  item: ClipboardEntry | null
) => {
  container.innerHTML = "";
  try {
    await panel.render(container, item, actionApi);
  } catch (err) {
    console.error(`[plugin:${panel.pluginName}] panel ${panel.id} failed`, err);
    container.textContent = `${panel.title}: ${err instanceof Error ? err.message : String(err)}`;
  }
};

/** Render a plugin settings section into a container; errors show in place. */
export const renderPluginSettingsSection = async (
  section: PluginSettingsSection,
  container: HTMLElement
) => {
  container.innerHTML = "";
  try {
    await section.render(container, actionApi);
  } catch (err) {
    console.error(`[plugin:${section.pluginName}] settings section ${section.id} failed`, err);
    container.textContent = `${section.label}: ${err instanceof Error ? err.message : String(err)}`;
  }
};
