// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { loadPlugin, setPluginActive, unloadPlugin } from "./runtime";
import type { PluginManifest, PluginRegisterFn } from "./api";
import { useShortcutStore } from "@/stores/shortcutStore";
import { useUIContributionStore } from "@/stores/uiContributionStore";

function manifest(id: string, perms: string[]): PluginManifest {
  return { id, name: id, version: "1", permissions: perms };
}

function pressCtrlShiftF(): KeyboardEvent {
  const e = new KeyboardEvent("keydown", { key: "F", ctrlKey: true, shiftKey: true, bubbles: true, cancelable: true });
  document.dispatchEvent(e);
  return e;
}

beforeEach(() => {
  useShortcutStore.setState({ pluginShortcuts: [], pluginBindings: {} });
});

afterEach(() => {
  for (const id of ["sftp", "throwing", "leaky", "toggle"]) {
    try { unloadPlugin(id); } catch { /* noop */ }
  }
  useShortcutStore.setState({ pluginShortcuts: [], pluginBindings: {} });
  useUIContributionStore.setState({ contributions: new Map(), statusBarContributions: new Map() });
});

describe("plugin shortcuts", () => {
  test("require ui-contributions", () => {
    expect(() =>
      loadPlugin(manifest("sftp", []), (api) => {
        api.shortcuts.register({ id: "open", label: "Open", execute: () => {} });
      }, true, false),
    ).toThrow(/ui-contributions/);
  });

  test("registers namespaced, starts unbound and fires once bound in Settings → Shortcuts", () => {
    const execute = vi.fn();
    loadPlugin(manifest("sftp", ["ui-contributions"]), (api) => {
      api.shortcuts.register({ id: "open-sftp", label: () => "Open SFTP", description: "desc", execute });
    }, true, false);

    expect(useShortcutStore.getState().pluginShortcuts.map((p) => p.id)).toEqual(["sftp:open-sftp"]);
    pressCtrlShiftF();
    expect(execute).not.toHaveBeenCalled();

    useShortcutStore.getState().setKey("sftp:open-sftp", "f", true, true, false);
    const event = pressCtrlShiftF();
    expect(execute).toHaveBeenCalledTimes(1);
    expect(event.defaultPrevented).toBe(true);
  });

  test("defaultKey provides an initial binding", () => {
    const execute = vi.fn();
    loadPlugin(manifest("sftp", ["ui-contributions"]), (api) => {
      api.shortcuts.register({ id: "open", label: "Open", defaultKey: "ctrl+shift+f", execute });
    }, true, false);
    pressCtrlShiftF();
    expect(execute).toHaveBeenCalledTimes(1);
  });

  test("holding the chord runs the action once", () => {
    const execute = vi.fn();
    loadPlugin(manifest("sftp", ["ui-contributions"]), (api) => {
      api.shortcuts.register({ id: "open", label: "Open", defaultKey: "ctrl+shift+f", execute });
    }, true, false);
    pressCtrlShiftF();
    const held = new KeyboardEvent("keydown", { key: "F", ctrlKey: true, shiftKey: true, repeat: true, bubbles: true, cancelable: true });
    document.dispatchEvent(held);
    expect(execute).toHaveBeenCalledTimes(1);
    expect(held.defaultPrevented).toBe(true);
  });

  test("unloadPlugin removes a shortcut even when the plugin did not wire cleanup", () => {
    const execute = vi.fn();
    loadPlugin(manifest("leaky", ["ui-contributions"]), (api) => {
      api.shortcuts.register({ id: "open", label: "Open", defaultKey: "ctrl+shift+f", execute });
    }, true, false);
    pressCtrlShiftF();
    expect(execute).toHaveBeenCalledTimes(1);

    unloadPlugin("leaky");
    expect(useShortcutStore.getState().pluginShortcuts).toEqual([]);
    pressCtrlShiftF();
    expect(execute).toHaveBeenCalledTimes(1);
  });

  test("a throwing register() rolls the shortcut back", () => {
    const register: PluginRegisterFn = (api) => {
      api.shortcuts.register({ id: "open", label: "Open", execute: () => {} });
      throw new Error("boom");
    };
    expect(() => loadPlugin(manifest("throwing", ["ui-contributions"]), register, true, false)).toThrow(/boom/);
    expect(useShortcutStore.getState().pluginShortcuts).toEqual([]);
  });

  test("disabling removes the shortcut and re-enabling restores it", () => {
    loadPlugin(manifest("toggle", ["ui-contributions"]), (api) => {
      api.shortcuts.register({ id: "open", label: "Open", execute: () => {} });
    }, true, false);
    setPluginActive("toggle", false);
    expect(useShortcutStore.getState().pluginShortcuts).toEqual([]);
    setPluginActive("toggle", true);
    expect(useShortcutStore.getState().pluginShortcuts.map((p) => p.id)).toEqual(["toggle:open"]);
  });

  test("menu contributions namespace shortcutId so the host resolves the hint", () => {
    loadPlugin(manifest("sftp", ["ui-contributions"]), (api) => {
      api.shortcuts.register({ id: "open-sftp", label: "Open SFTP", execute: () => {} });
      api.ui.registerContribution("session.contextMenu", () => [
        { label: "Open SFTP tab", shortcutId: "open-sftp", onClick: () => {} },
      ]);
    }, true, false);
    const entry = [...useUIContributionStore.getState().contributions.values()][0];
    const actions = entry({});
    expect(actions[0].shortcutId).toBe("sftp:open-sftp");
  });
});
