// @vitest-environment jsdom
import "@/test/macUserAgent";
import { describe, expect, test } from "vitest";
import {
  getDefaultShortcut, isTabShortcutId, matchShortcut, TAB_SHORTCUT_COUNT,
  tabShortcutId, UNBOUND_ALIAS, useShortcutStore, type Shortcut,
} from "./shortcutStore";

const press = (key: string, mods: KeyboardEventInit = {}) => new KeyboardEvent("keydown", { key, ...mods });

describe("tab-position shortcuts", () => {
  test("on macOS, Tab 1..20 exist with digits 1..9 and 0 bound, the rest unbound", () => {
    useShortcutStore.getState().resetAll();
    for (let n = 1; n <= TAB_SHORTCUT_COUNT; n++) {
      expect(isTabShortcutId(tabShortcutId(n))).toBe(true);
      const sc = useShortcutStore.getState().shortcuts.find((s) => s.id === tabShortcutId(n));
      expect(sc).toBeDefined();
      expect(sc!.secondary).toEqual(UNBOUND_ALIAS);
    }
    expect(getDefaultShortcut("tab-1")).toMatchObject({ defaultKey: "1", ctrl: true });
    expect(getDefaultShortcut("tab-9")).toMatchObject({ defaultKey: "9", ctrl: true });
    expect(getDefaultShortcut("tab-10")).toMatchObject({ defaultKey: "0", ctrl: true });
    expect(getDefaultShortcut("tab-11")).toMatchObject({ defaultKey: "", ctrl: false });
    expect(isTabShortcutId("tab-21")).toBe(false);
    expect(isTabShortcutId("next-tab")).toBe(false);
  });

  test("supports a second chord that matches and resets independently", () => {
    useShortcutStore.getState().resetAll();
    useShortcutStore.getState().setKey("tab-1", "j", true, false, true, 2);
    expect(matchShortcut("tab-1", press("1", { ctrlKey: true }))).toBe(true);
    expect(matchShortcut("tab-1", press("j", { ctrlKey: true, altKey: true }))).toBe(true);
    useShortcutStore.getState().reset("tab-1");
    expect(useShortcutStore.getState().shortcuts.find((s) => s.id === "tab-1")!.secondary).toEqual(UNBOUND_ALIAS);
    expect(matchShortcut("tab-1", press("j", { ctrlKey: true, altKey: true }))).toBe(false);
    expect(matchShortcut("tab-1", press("1", { ctrlKey: true }))).toBe(true);
  });

  test("a secondary binding must carry a modifier or function key", () => {
    useShortcutStore.getState().resetAll();
    useShortcutStore.getState().setKey("tab-1", "j", false, false, false, 2);
    expect(useShortcutStore.getState().shortcuts.find((s) => s.id === "tab-1")!.secondary).toEqual(UNBOUND_ALIAS);
  });

  test("matches digits by physical Digit code on non-QWERTY layouts", () => {
    useShortcutStore.getState().resetAll();
    expect(matchShortcut("tab-1", new KeyboardEvent("keydown", { key: "&", code: "Digit1", ctrlKey: true }))).toBe(true);
    expect(matchShortcut("tab-1", new KeyboardEvent("keydown", { key: "1", code: "Digit1", ctrlKey: true, shiftKey: true }))).toBe(true);
    expect(matchShortcut("tab-2", new KeyboardEvent("keydown", { key: "@", code: "Digit2", ctrlKey: true, shiftKey: true }))).toBe(false);
  });

  test("a v12 persisted state gains the tab shortcuts and a secondary slot on migration", () => {
    const migrated = useShortcutStore.persist.getOptions().migrate!(
      { shortcuts: [{ id: "omni", key: "k", ctrl: true, shift: false, alt: false, defaultKey: "k", labelKey: "x", descriptionKey: "y" }] },
      12,
    ) as { shortcuts: Array<{ id: string; secondary: unknown }> };
    expect(migrated.shortcuts.find((s) => s.id === "tab-20")).toBeDefined();
    expect(migrated.shortcuts.every((s) => s.secondary !== undefined)).toBe(true);
  });
});

test("a set stored by 0.99.0 gains the password shortcut, unless its chord is taken", async () => {
  const chord = { ctrl: true, shift: true, alt: false };
  const load = async (sidebarKey: string) => {
    const shortcuts = useShortcutStore.getInitialState().shortcuts
      .filter((sc) => sc.id !== "insert-password")
      .map((sc) => (sc.id === "sidebar" ? { ...sc, ...chord, key: sidebarKey } : sc));
    localStorage.setItem("voltius-shortcuts", JSON.stringify({ state: { shortcuts, pluginBindings: {} }, version: 14 }));
    await useShortcutStore.persist.rehydrate();
    return useShortcutStore.getState().shortcuts.find((sc) => sc.id === "insert-password");
  };
  expect(await load("b")).toMatchObject({ ...chord, key: "y" });
  expect(await load("y")).toMatchObject({ key: "", ctrl: false, shift: false, alt: false });
});

test("migrated tab defaults yield to chords already bound by a shortcut or plugin binding", () => {
  const shortcuts = useShortcutStore.getInitialState().shortcuts
    .filter((sc) => !isTabShortcutId(sc.id))
    .map(({ secondary: _secondary, ...sc }) => ({ ...sc }));
  Object.assign(shortcuts.find((sc) => sc.id === "sidebar")!, { key: "1", ctrl: true, shift: false, alt: false });
  const pluginBindings = { "p:open": { key: "2", ctrl: true, shift: false, alt: false } };
  const migrated = useShortcutStore.persist.getOptions().migrate!({ shortcuts, pluginBindings }, 12) as {
    shortcuts: Shortcut[];
  };
  const chordOf = (id: string) => migrated.shortcuts.find((sc) => sc.id === id)!;
  expect(chordOf("sidebar")).toMatchObject({ key: "1", ctrl: true });
  expect(chordOf("tab-1")).toMatchObject({ key: "", ctrl: false, shift: false, alt: false });
  expect(chordOf("tab-2")).toMatchObject({ key: "", ctrl: false, shift: false, alt: false });
  expect(chordOf("tab-3")).toMatchObject({ key: "3", ctrl: true });
});
