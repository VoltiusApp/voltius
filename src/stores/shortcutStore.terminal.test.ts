// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";

const platform = vi.hoisted(() => ({ os: "linux" }));
vi.mock("@/utils/platform", () => ({ getPlatformSync: () => platform.os }));

import { matchShortcut, matchTerminalShortcut, terminalSearchAlias, useShortcutStore } from "./shortcutStore";

const press = (key: string, mods: KeyboardEventInit = {}) => new KeyboardEvent("keydown", { key, ...mods });
const CTRL = { ctrlKey: true };
const CTRL_SHIFT = { ctrlKey: true, shiftKey: true };
const store = () => useShortcutStore.getState();

beforeEach(() => {
  platform.os = "linux";
  useShortcutStore.setState({ pluginShortcuts: [], pluginBindings: {} });
  store().resetAll();
});

describe("app shortcuts in a focused terminal", () => {
  it("give the default Ctrl chords and F1 to the shell, and keep them elsewhere", () => {
    for (const [id, e] of [["omni", press("k", CTRL)], ["omni", press("F1")], ["terminal-search", press("f", CTRL)]] as const) {
      expect(matchTerminalShortcut(id, e), e.key).toBe(false);
      expect(matchShortcut(id, e), e.key).toBe(true);
    }
    expect(matchTerminalShortcut("omni", press("P", CTRL_SHIFT))).toBe(true);
    expect(matchTerminalShortcut("terminal-search", press("F", CTRL_SHIFT))).toBe(true);
  });

  it("honour a chord the user chose", () => {
    store().setKey("omni", "j", true, false, false);
    store().setKey("terminal-search", "F3", false, false, false);
    expect(matchTerminalShortcut("omni", press("j", CTRL))).toBe(true);
    expect(matchTerminalShortcut("omni", press("F1"))).toBe(false);
    expect(matchTerminalShortcut("terminal-search", press("F3"))).toBe(true);
    expect(matchTerminalShortcut("terminal-search", press("F", CTRL_SHIFT))).toBe(false);
  });

  it("keep Cmd chords on macOS and give F1 to the shell", () => {
    platform.os = "macos";
    expect(matchTerminalShortcut("omni", press("k", { metaKey: true }))).toBe(true);
    expect(matchTerminalShortcut("terminal-search", press("f", { metaKey: true }))).toBe(true);
    expect(matchTerminalShortcut("omni", press("F1"))).toBe(false);
    expect(terminalSearchAlias(store())).toBeUndefined();
  });
});

describe("Ctrl+Shift+F for terminal search", () => {
  it("yields to a shortcut the user bound to it", () => {
    store().setKey("snippets", "f", true, true, false);
    expect(matchShortcut("terminal-search", press("F", CTRL_SHIFT))).toBe(false);
    expect(matchShortcut("snippets", press("F", CTRL_SHIFT))).toBe(true);
  });

  it("yields to a plugin's default chord", () => {
    store().registerPluginShortcut({
      id: "p:open", pluginId: "p", pluginName: "P", label: () => "Open", description: () => "Open it",
      defaultAlias: { key: "f", ctrl: true, shift: true, alt: false }, execute: () => {},
    });
    expect(matchShortcut("p:open", press("F", CTRL_SHIFT))).toBe(true);
    expect(matchShortcut("terminal-search", press("F", CTRL_SHIFT))).toBe(false);
  });

  it("is off when terminal search is unbound", () => {
    store().setKey("terminal-search", "", false, false, false);
    expect(matchShortcut("terminal-search", press("F", CTRL_SHIFT))).toBe(false);
  });
});
