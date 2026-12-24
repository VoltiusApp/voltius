// @vitest-environment jsdom
import { describe, expect, test } from "vitest";
import {
  getDefaultShortcut, getDefaultSecondary, isTabShortcutId, matchShortcut, TAB_SHORTCUT_COUNT,
  tabShortcutId, UNBOUND_ALIAS, useShortcutStore,
} from "./shortcutStore";

const press = (key: string, mods: KeyboardEventInit = {}) => new KeyboardEvent("keydown", { key, ...mods });

describe("tab-position shortcuts", () => {
  test("Tab 1..20 exist with digits 1..9 and 0 bound, the rest unbound", () => {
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
    expect(getDefaultSecondary("tab-1")).toEqual(UNBOUND_ALIAS);

    useShortcutStore.getState().reset("tab-1");
    expect(matchShortcut("tab-1", press("j", { ctrlKey: true, altKey: true }))).toBe(false);
    expect(matchShortcut("tab-1", press("1", { ctrlKey: true }))).toBe(true);
  });

  test("a secondary binding must carry a modifier or function key", () => {
    useShortcutStore.getState().resetAll();
    useShortcutStore.getState().setKey("tab-1", "j", false, false, false, 2);
    expect(useShortcutStore.getState().shortcuts.find((s) => s.id === "tab-1")!.secondary).toEqual(UNBOUND_ALIAS);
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
