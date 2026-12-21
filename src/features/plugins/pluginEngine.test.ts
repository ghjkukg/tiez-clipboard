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
  applyListTransforms,
  applyPastePlugins,
  applySearchFilters,
  decoratePluginItem,
  getPluginSettingValue,
  getPluginState,
  loadPlugins,
  notifyPluginSelect,
  renderPluginPanel,
  handleBackendFailureToast,
  handlePluginPasteRequest,
  runPluginAction,
  setPluginEnabled,
  setPluginToastHandler,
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
    if (cmd === "copy_to_clipboard") return undefined;
    if (cmd === "set_plugin_tray_items") return undefined;
    if (cmd === "set_plugin_capture_active") return undefined;
    if (cmd === "set_plugin_hotkeys") return undefined;
    if (cmd === "set_plugin_paste_active") return undefined;
    if (cmd === "plugin_paste_respond") return undefined;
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

describe("plugin lifecycle (onLoad/onUnload) and cleanup", () => {
  beforeEach(() => {
    invokeMock.mockReset();
    listenMock.mockClear();
    listenMock.mockImplementation(async () => () => {});
    (globalThis as any).__log = [];
  });

  const traySyncs = () =>
    invokeMock.mock.calls.filter((c: any[]) => c[0] === "set_plugin_tray_items");

  it("tray: reload fully replaces items, disable syncs empty with plugin: ids", async () => {
    setupPlugins({
      "a.js": "TieZ.registerTrayItem({id:'x',label:'A',run:()=>{}});",
      "b.js": "TieZ.registerTrayItem({id:'y',label:'B',run:()=>{}});",
    }, ["a.js"]);
    await loadPlugins();
    expect(traySyncs().pop()?.[1].items).toEqual([{ id: "plugin:a.js:x", label: "A" }]);

    setupPlugins({
      "a.js": "TieZ.registerTrayItem({id:'x',label:'A',run:()=>{}});",
      "b.js": "TieZ.registerTrayItem({id:'y',label:'B',run:()=>{}});",
    }, ["b.js"]);
    await loadPlugins();
    expect(getPluginState().trayItems.map((i) => i.key)).toEqual(["b.js:y"]);
    expect(traySyncs().pop()?.[1].items).toEqual([{ id: "plugin:b.js:y", label: "B" }]);

    await setPluginEnabled("b.js", false);
    expect(getPluginState().trayItems).toHaveLength(0);
    expect(traySyncs().pop()?.[1].items).toEqual([]);
  });

  it("supports TieZ.onLoad/onUnload, assignment style, module.exports and returned cleanup", async () => {
    setupPlugins({
      "a.js": `
        TieZ.onLoad(() => globalThis.__log.push("load:a"));
        TieZ.onUnload(() => globalThis.__log.push("unload:a"));
      `,
      "b.js": `
        module.exports = {
          onLoad: () => globalThis.__log.push("load:b"),
          onUnload: () => globalThis.__log.push("unload:b"),
        };
      `,
      "c.js": `
        TieZ.onLoad = () => globalThis.__log.push("load:c");
        TieZ.onUnload = () => globalThis.__log.push("unload:c");
      `,
      "d.js": `
        globalThis.__log.push("body:d");
        return () => globalThis.__log.push("unload:d");
      `,
    }, ["a.js", "b.js", "c.js", "d.js"]);
    await loadPlugins();
    expect((globalThis as any).__log).toEqual(["load:a", "load:b", "load:c", "body:d"]);

    (globalThis as any).__log = [];
    await loadPlugins(); // reload: unload old generation, then load again
    expect((globalThis as any).__log).toEqual([
      "unload:d", "unload:c", "unload:b", "unload:a",
      "load:a", "load:b", "load:c", "body:d",
    ]);

    (globalThis as any).__log = [];
    await setPluginEnabled("a.js", false);
    expect((globalThis as any).__log).toContain("unload:a");
    expect((globalThis as any).__log).not.toContain("load:a");
  });

  it("onUnload runs in reverse registration order and its errors become warnings", async () => {
    setupPlugins({
      "a.js": `
        TieZ.onUnload(() => globalThis.__log.push("first"));
        TieZ.onUnload(() => { throw new Error("cleanup boom"); });
        TieZ.onUnload(() => globalThis.__log.push("last"));
        TieZ.registerTrayItem({id:'x',label:'A',run:()=>{}});
      `,
    }, ["a.js"]);
    await loadPlugins();
    (globalThis as any).__log = []; // drop previous test's unload noise
    const state = await setPluginEnabled("a.js", false);
    expect((globalThis as any).__log).toEqual(["last", "first"]);
    expect(state.trayItems).toHaveLength(0);
    expect(state.warnings["a.js"]?.join(" ")).toContain("cleanup boom");
  });

  it("rolls back everything when the body or onLoad throws", async () => {
    setupPlugins({
      "body.js": `
        TieZ.onPaste((t) => t + "-body");
        TieZ.registerAction({id:'x',label:'X',run:()=>{}});
        TieZ.registerTrayItem({id:'x',label:'X',run:()=>{}});
        throw new Error("body boom");
      `,
      "load.js": `
        TieZ.onPaste((t) => t + "-load");
        TieZ.registerToolbarButton({id:'x',label:'X',run:()=>{}});
        TieZ.onUnload(() => globalThis.__log.push("unload:load"));
        TieZ.onLoad(() => { throw new Error("onLoad boom"); });
      `,
      "ok.js": "TieZ.onPaste((t) => t + '!');",
    }, ["body.js", "load.js", "ok.js"]);
    const state = await loadPlugins();
    expect(state.errors["body.js"]).toContain("body boom");
    expect(state.errors["load.js"]).toContain("onLoad boom");
    expect(state.actions).toHaveLength(0);
    expect(state.trayItems).toHaveLength(0);
    expect(state.toolbarButtons).toHaveLength(0);
    expect(await applyPastePlugins("hi", meta)).toBe("hi!");
    expect((globalThis as any).__log).toEqual(["unload:load"]);
  });

  it("disable cleans hooks, hotkeys, CSS, schedule timers and listeners", async () => {
    const unlisten = vi.fn();
    listenMock.mockImplementation(async () => unlisten);
    const styleEl: any = { dataset: {}, textContent: "", remove: vi.fn() };
    (globalThis as any).document = {
      createElement: () => styleEl,
      head: { appendChild: vi.fn() },
      addEventListener: vi.fn(),
    };
    try {
      setupPlugins({
        "a.js": `
          globalThis.__ticks = 0;
          TieZ.schedule(5, () => { globalThis.__ticks += 1; });
          TieZ.listen("some-event", () => {});
          TieZ.onClipboardChange(() => {});
          TieZ.onSyncStatus(() => {});
          TieZ.injectCSS(".x { color: red; }");
          TieZ.registerHotkey("Ctrl+K", () => {});
          TieZ.registerHotkey("Alt+Shift+P", () => {}, { global: true });
          TieZ.registerSearchFilter(() => [{ id: 99, content_type: "text", content: "x" }]);
          TieZ.registerListTransform((items) => []);
          TieZ.registerItemDecorator(() => ({ title: "t" }));
          TieZ.registerAction({id:'a',label:'A',run:()=>{}});
          TieZ.registerPanel({id:'p',title:'P',render:()=>{}});
          TieZ.registerSettingsSection({id:'s',label:'S',render:()=>{}});
          TieZ.registerToolbarButton({id:'t',label:'T',run:()=>{}});
          TieZ.registerTrayItem({id:'tr',label:'TR',run:()=>{}});
          TieZ.addSetting({key:'k',label:'K',type:'toggle',default:true});
          TieZ.onPaste((t) => t + "-a");
        `,
      }, ["a.js"]);
      const loaded = await loadPlugins();
      expect(loaded.actions).toHaveLength(1);
      expect(decoratePluginItem({ id: 1 } as any)).toEqual([{ title: "t" }]);
      await new Promise((r) => setTimeout(r, 30));
      expect((globalThis as any).__ticks).toBeGreaterThan(0);

      const state = await setPluginEnabled("a.js", false);
      expect(state.actions).toHaveLength(0);
      expect(state.panels).toHaveLength(0);
      expect(state.settingDefs).toHaveLength(0);
      expect(state.settingsSections).toHaveLength(0);
      expect(state.toolbarButtons).toHaveLength(0);
      expect(state.trayItems).toHaveLength(0);
      expect(await applyPastePlugins("hi", meta)).toBe("hi");
      expect(await applySearchFilters("x", [{ id: 1 } as any])).toHaveLength(1);
      expect(await applyListTransforms([{ id: 1 } as any], "")).toHaveLength(1);
      expect(decoratePluginItem({ id: 1 } as any)).toEqual([]);
      expect(styleEl.remove).toHaveBeenCalled();
      // listen + clipboard-changed + mqtt + cloud-sync
      expect(unlisten).toHaveBeenCalledTimes(4);
      const hotkeySync = invokeMock.mock.calls
        .filter((c: any[]) => c[0] === "set_plugin_hotkeys").pop();
      expect(hotkeySync?.[1].items).toEqual([]);

      const ticks = (globalThis as any).__ticks;
      await new Promise((r) => setTimeout(r, 30));
      expect((globalThis as any).__ticks).toBe(ticks);
    } finally {
      delete (globalThis as any).document;
    }
  });

  it("a stale TieZ object cannot re-register after unload", async () => {
    setupPlugins({
      "a.js": "globalThis.__tiez = TieZ; TieZ.onPaste((t) => t + '-a');",
    }, ["a.js"]);
    await loadPlugins();
    await setPluginEnabled("a.js", false);
    const stale = (globalThis as any).__tiez;
    expect(stale.onPaste((t: string) => t + "-zombie")).toBe(false);
    expect(stale.registerAction({ id: "x", label: "X", run: () => {} })).toBe(false);
    expect(stale.schedule(5, () => {})).toBe(0);
    expect(await applyPastePlugins("hi", meta)).toBe("hi");
    expect(getPluginState().actions).toHaveLength(0);
  });

  it("concurrent reloads are serialized and never duplicate registrations", async () => {
    setupPlugins({
      "a.js": `
        TieZ.onPaste((t) => t + "!");
        TieZ.registerAction({id:'x',label:'X',run:()=>{}});
        TieZ.onLoad(async () => { await new Promise((r) => setTimeout(r, 10)); });
      `,
    }, ["a.js"]);
    const [s1, s2, s3] = await Promise.all([loadPlugins(), loadPlugins(), loadPlugins()]);
    expect(s1.actions).toHaveLength(1);
    expect(s2.actions).toHaveLength(1);
    expect(s3.actions).toHaveLength(1);
    expect(await applyPastePlugins("hi", meta)).toBe("hi!");
  });

  it("scan failure keeps the running generation and reports a global error", async () => {
    setupPlugins({
      "a.js": "TieZ.onPaste((t) => t + '!'); TieZ.registerAction({id:'x',label:'X',run:()=>{}});",
    }, ["a.js"]);
    await loadPlugins();
    invokeMock.mockImplementation(async (cmd: string) => {
      if (cmd === "ensure_example_plugins") return 0;
      throw new Error("disk gone");
    });
    const state = await loadPlugins();
    expect(state.errors[""]).toContain("disk gone");
    expect(state.actions).toHaveLength(1);
    expect(await applyPastePlugins("hi", meta)).toBe("hi!");
  });
});

describe("plugin empty data / duplicates / invalid registrations", () => {
  beforeEach(() => {
    invokeMock.mockReset();
    listenMock.mockClear();
    listenMock.mockImplementation(async () => () => {});
  });

  it("empty plugin folder loads clean and syncs empty tray", async () => {
    setupPlugins({}, []);
    const state = await loadPlugins();
    expect(state.loaded).toBe(true);
    expect(state.plugins).toHaveLength(0);
    expect(state.errors).toEqual({});
    const traySync = invokeMock.mock.calls
      .filter((c: any[]) => c[0] === "set_plugin_tray_items").pop();
    expect(traySync?.[1].items).toEqual([]);
  });

  it("empty file and missing enabled file are reported, not silently loaded", async () => {
    setupPlugins({ "empty.js": "   \n  " }, ["empty.js", "ghost.js"]);
    const state = await loadPlugins();
    expect(state.errors["empty.js"]).toContain("为空");
    expect(state.warnings[""]?.join(" ")).toContain("ghost.js");
    expect(state.enabled).toContain("ghost.js"); // UI offers a switch to turn it off
  });

  it("duplicates keep the first registration and warn; invalid ones warn", async () => {
    setupPlugins({
      "a.js": `
        const hook = (t) => t + "!";
        TieZ.onPaste(hook);
        TieZ.onPaste(hook);
        TieZ.registerAction({id:'x',label:'First',run:()=>{}});
        TieZ.registerAction({id:'x',label:'Second',run:()=>{}});
        TieZ.registerPanel({id:'p',title:'P1',render:()=>{}});
        TieZ.registerPanel({id:'p',title:'P2',render:()=>{}});
        TieZ.addSetting({key:'k',label:'K1',type:'toggle',default:true});
        TieZ.addSetting({key:'k',label:'K2',type:'text',default:'x'});
        TieZ.registerHotkey("Ctrl+K", () => {});
        TieZ.registerHotkey("ctrl+k", () => {});
        TieZ.registerAction({id:'bad',label:'',run:()=>{}});
        TieZ.onPaste("not a function");
        TieZ.schedule(0, () => {});
        TieZ.registerHotkey("Foo+K", () => {});
        TieZ.injectCSS("   ");
      `,
    }, ["a.js"]);
    const state = await loadPlugins();
    expect(state.actions).toHaveLength(1);
    expect(state.actions[0].label).toBe("First");
    expect(state.panels).toHaveLength(1);
    expect(state.settingDefs).toHaveLength(1);
    expect(state.settingDefs[0].type).toBe("toggle");
    expect(await applyPastePlugins("hi", meta)).toBe("hi!");
    const warnings = state.warnings["a.js"]?.join("\n") ?? "";
    expect(warnings).toContain("重复");
    expect(warnings).toContain("schedule");
    expect(warnings).toContain("修饰键");
    expect(state.errors["a.js"]).toBeUndefined();
  });

  it("setting values are coerced by type and storage writes do not lose keys", async () => {
    setupPlugins({
      "a.js": `
        TieZ.addSetting({key:'flag',label:'Flag',type:'toggle',default:true});
        TieZ.registerAction({id:'go',label:'Go',run: async () => {
          await Promise.all([
            TieZ.storage.set("one", 1),
            TieZ.storage.set("two", 2),
            TieZ.storage.set("three", 3),
          ]);
          globalThis.__stored = [
            await TieZ.storage.get("one"),
            await TieZ.storage.get("two"),
            await TieZ.storage.get("three"),
          ];
        }});
      `,
    }, ["a.js"]);
    const state = await loadPlugins();
    await setPluginSettingValue(state.settingDefs[0], "false" as any);
    expect(await getPluginSettingValue(state.settingDefs[0])).toBe(false);
    await runPluginAction(state.actions[0], { id: 1, content_type: "text", content: "x" } as any);
    expect((globalThis as any).__stored).toEqual([1, 2, 3]);
  });

  it("search filter results are deduped within the returned batch too", async () => {
    setupPlugins({
      "a.js": `TieZ.registerSearchFilter(() => [
        { id: 5, content_type: "text", content: "a" },
        { id: 5, content_type: "text", content: "a again" },
        { id: 6, content_type: "text", content: "b" },
      ]);`,
    }, ["a.js"]);
    await loadPlugins();
    const merged = await applySearchFilters("x", [{ id: 1 } as any]);
    expect(merged.map((i: any) => i.id)).toEqual([1, 5, 6]);
  });

  it("panel render cleanup runs before re-render", async () => {
    (globalThis as any).__log = [];
    setupPlugins({
      "a.js": `
        TieZ.registerPanel({id:'p',title:'P',render:(el) => {
          el.textContent = "hi";
          return () => globalThis.__log.push("cleanup");
        }});
      `,
    }, ["a.js"]);
    const state = await loadPlugins();
    const el = { innerHTML: "", textContent: "" } as any;
    await renderPluginPanel(state.panels[0], el, null);
    await renderPluginPanel(state.panels[0], el, null);
    expect((globalThis as any).__log).toEqual(["cleanup"]);
  });

  it("api.pasteText/copyText run onPaste/onCopy without recursing", async () => {
    setupPlugins({
      "a.js": `
        globalThis.__hookCalls = 0;
        TieZ.onPaste(async (t) => {
          globalThis.__hookCalls += 1;
          if (globalThis.__api) await globalThis.__api.pasteText("inner");
          return t + "!";
        });
        TieZ.onCopy((t) => t + "?");
        TieZ.registerAction({id:'go',label:'Go',run: async (item, api) => {
          globalThis.__api = api;
          await api.pasteText("hello");
          await api.copyText("bye");
        }});
      `,
    }, ["a.js"]);
    const state = await loadPlugins();
    await runPluginAction(state.actions[0], { id: 1, content_type: "text", content: "x" } as any);
    expect((globalThis as any).__hookCalls).toBe(1);
    const copies = invokeMock.mock.calls
      .filter((c: any[]) => c[0] === "copy_to_clipboard")
      .map((c: any[]) => [c[1].content, c[1].paste]);
    expect(copies).toEqual([["inner", true], ["hello!", true], ["bye?", false]]);
  });
});

describe("Rust paste bridge and backend failure toasts", () => {
  beforeEach(() => {
    invokeMock.mockReset();
    listenMock.mockClear();
    listenMock.mockImplementation(async () => () => {});
  });

  const pasteActiveCalls = () =>
    invokeMock.mock.calls.filter((c: any[]) => c[0] === "set_plugin_paste_active");

  it("answers plugin-paste-request through onPaste with item meta", async () => {
    setupPlugins({
      "a.js": "TieZ.onPaste((t, item) => t + ':' + item.id + ':' + item.contentType);",
    }, ["a.js"]);
    await loadPlugins();
    expect(pasteActiveCalls().pop()?.[1]).toEqual({ active: true });

    await handlePluginPasteRequest({ id: 42, text: "hi", itemId: 7, contentType: "code" });
    expect(invokeMock).toHaveBeenCalledWith("plugin_paste_respond", { id: 42, text: "hi:7:code" });

    await setPluginEnabled("a.js", false);
    expect(pasteActiveCalls().pop()?.[1]).toEqual({ active: false });
    // No hooks left: bridge still answers, with the original text.
    await handlePluginPasteRequest({ id: 43, text: "hi", itemId: 7, contentType: "text" });
    expect(invokeMock).toHaveBeenCalledWith("plugin_paste_respond", { id: 43, text: "hi" });
  });

  it("stuck or throwing onPaste still responds with the original text in budget", async () => {
    setupPlugins({
      "slow.js": "TieZ.onPaste(() => new Promise((r) => setTimeout(() => r('late'), 2000)));",
    }, ["slow.js"]);
    await loadPlugins();
    const started = Date.now();
    await handlePluginPasteRequest({ id: 1, text: "orig", itemId: 0, contentType: "text" });
    expect(Date.now() - started).toBeLessThan(1000);
    expect(invokeMock).toHaveBeenCalledWith("plugin_paste_respond", { id: 1, text: "orig" });
    await handlePluginPasteRequest({ text: "no id" }); // malformed: no response, no throw
  });

  it("paste heartbeat pings while hooks exist and stops after disable", async () => {
    setupPlugins({ "a.js": "TieZ.onPaste((t) => t);" }, ["a.js"]);
    vi.useFakeTimers();
    try {
      await loadPlugins();
      const before = pasteActiveCalls().length;
      await vi.advanceTimersByTimeAsync(5000);
      expect(pasteActiveCalls().length).toBe(before + 1);
      expect(pasteActiveCalls().pop()?.[1]).toEqual({ active: true });
      await setPluginEnabled("a.js", false);
      const afterDisable = pasteActiveCalls().length;
      expect(pasteActiveCalls().pop()?.[1]).toEqual({ active: false });
      await vi.advanceTimersByTimeAsync(15000);
      expect(pasteActiveCalls().length).toBe(afterDisable);
    } finally {
      vi.useRealTimers();
    }
  });

  it("failure toasts dedupe identical messages and queue until handler is set", () => {
    const toast = vi.fn();
    setPluginToastHandler(null);
    handleBackendFailureToast("paste", "队列为空-test");
    expect(toast).not.toHaveBeenCalled();
    setPluginToastHandler(toast);
    expect(toast).toHaveBeenCalledTimes(1);
    expect(toast).toHaveBeenCalledWith("粘贴失败：队列为空-test");

    handleBackendFailureToast("paste", "队列为空-test"); // duplicate in window
    handleBackendFailureToast("hotkey", "Alt+P 被占用-test");
    handleBackendFailureToast("hotkey", "Alt+P 被占用-test");
    handleBackendFailureToast("hotkey", "");
    expect(toast).toHaveBeenCalledTimes(3);
    expect(toast).toHaveBeenCalledWith("快捷键设置失败：Alt+P 被占用-test");
    setPluginToastHandler(null);
  });
});
