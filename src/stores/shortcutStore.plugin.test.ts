// @vitest-environment jsdom
import { afterEach, describe, expect, test } from "vitest";
import {
  getShortcutHint, matchShortcut, parseShortcutAlias, UNBOUND_ALIAS, useShortcutStore, type PluginShortcut,
} from "./shortcutStore";

const press = (key: string, mods: KeyboardEventInit = {}) => new KeyboardEvent("keydown", { key, ...mods });

const shortcut = (over: Partial<PluginShortcut> = {}): PluginShortcut => ({
  id: "p:open",
  pluginId: "p",
  label: () => "Open",
  description: () => "Open it",
  defaultAlias: { ...UNBOUND_ALIAS },
  execute: () => {},
  ...over,
});

afterEach(() => {
  useShortcutStore.setState({ pluginShortcuts: [], pluginBindings: {} });
});

describe("plugin shortcuts in the shortcut store", () => {
  test("parseShortcutAlias reads modifier tokens and normalises a single key", () => {
    expect(parseShortcutAlias("ctrl+shift+F")).toEqual({ key: "f", ctrl: true, shift: true, alt: false });
    expect(parseShortcutAlias("alt+space")).toEqual({ key: " ", ctrl: false, shift: false, alt: true });
    expect(parseShortcutAlias(undefined)).toEqual(UNBOUND_ALIAS);
  });

  test("register, bind, hint, reset and clear", () => {
    const off = useShortcutStore.getState().registerPluginShortcut(shortcut());
    expect(matchShortcut("p:open", press("f", { ctrlKey: true }))).toBe(false);
    expect(getShortcutHint("p:open")).toBe("");

    useShortcutStore.getState().setKey("p:open", "f", true, true, false);
    expect(matchShortcut("p:open", press("F", { ctrlKey: true, shiftKey: true }))).toBe(true);
    expect(getShortcutHint("p:open")).toBe("Ctrl+Shift+F");

    useShortcutStore.getState().reset("p:open");
    expect(getShortcutHint("p:open")).toBe("");
    expect(useShortcutStore.getState().pluginBindings["p:open"]).toBeUndefined();

    useShortcutStore.getState().setKey("p:open", "f", true, true, false);
    off();
    expect(useShortcutStore.getState().pluginShortcuts).toEqual([]);
  });

  test("defaultAlias is used until the user binds a chord", () => {
    useShortcutStore.getState().registerPluginShortcut(shortcut({
      defaultAlias: { key: "f", ctrl: true, shift: true, alt: false },
    }));
    expect(getShortcutHint("p:open")).toBe("Ctrl+Shift+F");
    expect(matchShortcut("p:open", press("F", { ctrlKey: true, shiftKey: true }))).toBe(true);
    useShortcutStore.getState().setKey("p:open", "g", true, false, false);
    expect(getShortcutHint("p:open")).toBe("Ctrl+G");
  });

  test("clearing a plugin shortcut overrides its default until reset", () => {
    useShortcutStore.getState().registerPluginShortcut(shortcut({
      defaultAlias: { key: "f", ctrl: true, shift: true, alt: false },
    }));
    useShortcutStore.getState().setKey("p:open", "", false, false, false);
    expect(getShortcutHint("p:open")).toBe("");
    expect(matchShortcut("p:open", press("F", { ctrlKey: true, shiftKey: true }))).toBe(false);

    useShortcutStore.getState().reset("p:open");
    expect(getShortcutHint("p:open")).toBe("Ctrl+Shift+F");
    expect(matchShortcut("p:open", press("F", { ctrlKey: true, shiftKey: true }))).toBe(true);
  });

  test("setKey normalizes single-character keys", () => {
    useShortcutStore.getState().registerPluginShortcut(shortcut());
    useShortcutStore.getState().setKey("p:open", "G", true, true, false);
    expect(getShortcutHint("p:open")).toBe("Ctrl+Shift+G");
    expect(matchShortcut("p:open", press("g", { ctrlKey: true, shiftKey: true }))).toBe(true);
  });

  test("resetAll clears plugin bindings", () => {
    useShortcutStore.getState().registerPluginShortcut(shortcut());
    useShortcutStore.getState().setKey("p:open", "g", true, false, false);
    useShortcutStore.getState().resetAll();
    expect(useShortcutStore.getState().pluginBindings).toEqual({});
  });
});
