import { beforeEach, describe, expect, it, vi } from "vitest";

const invokeMock = vi.fn();
vi.mock("@tauri-apps/api/core", () => ({
  invoke: (...args: unknown[]) => invokeMock(...args),
}));
const listenMock = vi.fn(async () => () => {});
const emitMock = vi.fn(async () => {});
vi.mock("@tauri-apps/api/event", () => ({
  listen: (...args: unknown[]) => listenMock(...args),
  emit: (...args: unknown[]) => emitMock(...args),
}));

import {
  applyCopyPlugins,
  applyPastePlugins,
  getPluginSettingValue,
  getPluginState,
  loadPlugins,
  notifyPluginSelect,
  renderPluginPanel,
  setPluginSettingValue,
} from "./pluginEngine";

const meta = { id: 1, contentType: "text" };

const setupPlugins = (sources: Record<string, string>, enabled: string[]) => {
  const settingsStore: Record<string, string> = {
    "app.plugins_enabled": JSON.stringify(enabled),
  };
  invokeMock.mockImplementation(async (cmd: string, args?: any) => {
    if (cmd === "ensure_example_plugins") return 0;
    if (cmd === "list_plugins") {
      return Object.keys(sources).map((fileName) => ({
        fileName,
        name: fileName.replace(".js", ""),
        version: "1.0.0",
        description: "",
        author: "",
        sizeBytes: sources[fileName].length,
      }));
    }
    if (cmd === "get_settings") return { ...settingsStore };
    if (cmd === "save_setting") {
      settingsStore[args.key] = args.value;
      return undefined;
    }
    if (cmd === "get_clipboard_history") return [{ id: 7, content_type: "text", content: "x" }];
    if (cmd === "search_clipboard_history") return [{ id: 8, content_type: "text", content: "y" }];
    if (cmd === "read_plugin") return sources[args?.fileName ?? ""];
    if (cmd === "toggle_clipboard_favorite") return undefined;
    throw new Error(`unexpected command ${cmd}`);
  });
};

describe("pluginEngine", () => {
  beforeEach(() => {
    invokeMock.mockReset();
  });

  it("chains onPaste transforms and skips undefined", async () => {
    setupPlugins(
      {
        "a.js": "TieZ.onPaste((t) => t.trim());",
        "b.js": "TieZ.onPaste(() => undefined); TieZ.onPaste((t) => t + '!');",
        "off.js": "TieZ.onPaste(() => 'nope');",
      },
      ["a.js", "b.js"]
    );
    await loadPlugins();
    expect(await applyPastePlugins("  hi  ", meta)).toBe("hi!");
  });

  it("isolates plugin errors from paste and copy", async () => {
    setupPlugins(
      {
        "bad.js": "TieZ.onPaste(() => { throw new Error('boom'); }); TieZ.onCopy(() => { throw new Error('boom'); });",
        "ok.js": "TieZ.onPaste((t) => t.toUpperCase());",
      },
      ["bad.js", "ok.js"]
    );
    await loadPlugins();
    expect(await applyPastePlugins("hi", meta)).toBe("HI");
    expect(await applyCopyPlugins("hi", meta)).toBe("hi");
  });

  it("records load errors and registers actions", async () => {
    setupPlugins(
      {
        "broken.js": "this is not js (",
        "act.js": "TieZ.registerAction({ id: 'up', label: 'Upper', run: () => {} });",
      },
      ["broken.js", "act.js"]
    );
    const state = await loadPlugins();
    expect(state.errors["broken.js"]).toBeTruthy();
    expect(state.actions).toHaveLength(1);
    expect(state.actions[0].key).toBe("act.js:up");
    expect(getPluginState().loaded).toBe(true);
  });

  it("supports async transforms", async () => {
    setupPlugins(
      { "async.js": "TieZ.onPaste(async (t) => t.replace('a', 'b'));" },
      ["async.js"]
    );
    await loadPlugins();
    expect(await applyPastePlugins("aaa", meta)).toBe("baa");
  });
  it("registers panels, select hooks, settings and storage", async () => {
    setupPlugins(
      {
        "panel.js": `
          TieZ.addSetting({ key: "show_lines", label: "Show lines", type: "toggle", default: true });
          TieZ.registerPanel({ id: "wc", title: "Word count", render: async (el, item) => {
            const n = ((await TieZ.storage.get("count")) || 0) + 1;
            await TieZ.storage.set("count", n);
            el.textContent = item.content + ":" + n + ":" + (await TieZ.getSetting("show_lines"));
          }});
          TieZ.onSelect((item) => { globalThis.__selected = item && item.id; });
        `,
      },
      ["panel.js"]
    );
    const state = await loadPlugins();
    expect(state.panels).toHaveLength(1);
    expect(state.settingDefs).toHaveLength(1);
    const el = { innerHTML: "", textContent: "" } as any;
    const item = { id: 1, content_type: "text", content: "hello" } as any;
    await renderPluginPanel(state.panels[0], el, item);
    expect(el.textContent).toBe("hello:1:true");
    await renderPluginPanel(state.panels[0], el, item);
    expect(el.textContent).toBe("hello:2:true");
    await setPluginSettingValue(state.settingDefs[0], false);
    expect(await getPluginSettingValue(state.settingDefs[0])).toBe(false);
    notifyPluginSelect(item);
    expect((globalThis as any).__selected).toBe(1);
  });

  it("exposes invoke/listen/getItems/searchItems to plugins", async () => {
    setupPlugins(
      {
        "full.js": `
          TieZ.registerAction({ id: "go", label: "Go", run: async (item, api) => {
            const items = await TieZ.getItems(5);
            const found = await api.searchItems("y");
            await TieZ.invoke("toggle_clipboard_favorite", { id: items[0].id, isFavorite: true });
            await TieZ.listen("clipboard-changed", () => {});
            globalThis.__full = [items[0].id, found[0].id];
          }});
        `,
      },
      ["full.js"]
    );
    const state = await loadPlugins();
    const { runPluginAction } = await import("./pluginEngine");
    await runPluginAction(state.actions[0], { id: 1, content_type: "text", content: "x" } as any);
    expect((globalThis as any).__full).toEqual([7, 8]);
    expect(invokeMock).toHaveBeenCalledWith("toggle_clipboard_favorite", { id: 7, isFavorite: true });
    expect(listenMock).toHaveBeenCalled();
  });
});

describe("plugin API v2 (tray / capture / settings section)", () => {
  beforeEach(() => { invokeMock.mockReset(); listenMock.mockClear(); });

  it("registers tray items and settings sections, dedupes, syncs backend", async () => {
    setupPlugins({
      "a.js": `
        TieZ.registerTrayItem({ id: "x", label: "托盘项", run: () => {} });
        TieZ.registerTrayItem({ id: "x", label: "重复", run: () => {} });
        TieZ.registerSettingsSection({ id: "s", label: "我的设置", render: (c) => { c.textContent = "hi"; } });
        TieZ.registerSettingsSection({ id: "s", label: "重复", render: () => {} });
        TieZ.registerTrayItem({ id: "bad", label: "", run: () => {} });
      `,
    }, ["a.js"]);
    await loadPlugins();
    const state = getPluginState();
    expect(state.trayItems).toHaveLength(1);
    expect(state.trayItems[0].label).toBe("托盘项");
    expect(state.settingsSections).toHaveLength(1);
    const traySync = invokeMock.mock.calls.find((c: any[]) => c[0] === "set_plugin_tray_items");
    expect(traySync?.[1].items).toEqual([{ id: "plugin:a.js:x", label: "托盘项" }]);
  });

  it("reload with plugin disabled clears tray/sections and capture gate", async () => {
    setupPlugins({
      "a.js": "TieZ.registerTrayItem({id:'x',label:'L',run:()=>{}}); TieZ.onCapture(() => 'drop');",
    }, []);
    await loadPlugins();
    expect(getPluginState().trayItems).toHaveLength(0);
    const gate = invokeMock.mock.calls.filter((c: any[]) => c[0] === "set_plugin_capture_active").pop();
    expect(gate?.[1].active).toBe(false);
  });

  it("system doors: search filter, list transform, toolbar, decorator, global hotkey sync", async () => {
    const { applySearchFilters, applyListTransforms, decoratePluginItem } = await import("./pluginEngine");
    setupPlugins({
      "a.js": `
        TieZ.registerSearchFilter(({ term }) => term === "bkxc" ? [{ id: 99, content_type: "text", content: "报销" }] : undefined);
        TieZ.registerListTransform((items) => items.filter((i) => i.id !== 2));
        TieZ.registerToolbarButton({ id: "tb", label: "工具", run: () => {} });
        TieZ.registerItemDecorator((item) => item.id === 1 ? { badge: "★", color: "red" } : undefined);
        TieZ.registerHotkey("Alt+Shift+P", () => {}, { global: true });
        TieZ.registerHotkey("Ctrl+K", () => {});
      `,
    }, ["a.js"]);
    const state = await loadPlugins();
    const merged = await applySearchFilters("bkxc", [{ id: 1 } as any]);
    expect(merged.map((i: any) => i.id)).toEqual([1, 99]);
    const dedup = await applySearchFilters("bkxc", [{ id: 99 } as any]);
    expect(dedup).toHaveLength(1);
    expect((await applyListTransforms([{ id: 1 }, { id: 2 }] as any, "")).map((i: any) => i.id)).toEqual([1]);
    expect(state.toolbarButtons).toHaveLength(1);
    expect(decoratePluginItem({ id: 1 } as any)).toEqual([{ badge: "★", color: "red" }]);
    const hkSync = invokeMock.mock.calls.find((c: any[]) => c[0] === "set_plugin_hotkeys");
    expect(hkSync?.[1].items).toEqual([{ id: "a.js:Alt+Shift+P", combo: "Alt+Shift+P" }]);
  });

  it("onCapture: drop, modify, error isolation, timeout skip", async () => {
    const { runCaptureHooks } = await import("./pluginEngine");
    setupPlugins({
      "a.js": `
        TieZ.onCapture((e) => { if (e.concealed) return 'drop'; });
        TieZ.onCapture(() => { throw new Error('boom'); });
        TieZ.onCapture((e) => e.text + '!');
        TieZ.onCapture(() => new Promise((r) => setTimeout(() => r('late'), 500)));
      `,
    }, ["a.js"]);
    await loadPlugins();
    const ev = { text: "hi", concealed: false, sourceApp: "x", contentType: "text" };
    const started = Date.now();
    expect(await runCaptureHooks(ev, 100)).toEqual({ text: "hi!", drop: false });
    expect(Date.now() - started).toBeLessThan(400);
    expect((await runCaptureHooks({ ...ev, concealed: true }, 100)).drop).toBe(true);
  });
});
