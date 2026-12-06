// @vitest-environment jsdom
import { test, expect } from "vitest";
import { useShortcutStore, matchShortcut, getDefaultShortcut, getAliases } from "./shortcutStore";

function keyEvent(key: string, ctrl = true): KeyboardEvent {
  return new KeyboardEvent("keydown", { key, ctrlKey: ctrl });
}

test("copy, cut and paste ship as rebindable shortcuts", () => {
  for (const id of ["copy", "cut", "paste"]) {
    const def = getDefaultShortcut(id);
    expect(def, `${id} must exist in DEFAULTS`).toBeDefined();
    expect(def!.labelKey).toBeTruthy();
    expect(def!.descriptionKey).toBeTruthy();
  }
});

test("defaults match Ctrl+C / Ctrl+X / Ctrl+V", () => {
  useShortcutStore.getState().resetAll();
  expect(matchShortcut("copy", keyEvent("c"))).toBe(true);
  expect(matchShortcut("cut", keyEvent("x"))).toBe(true);
  expect(matchShortcut("paste", keyEvent("v"))).toBe(true);
  expect(matchShortcut("paste", keyEvent("v", false))).toBe(false);
});

test("a persisted v5 state gains the new shortcuts on migration", () => {
  const migrated = useShortcutStore.persist.getOptions().migrate!(
    { shortcuts: [{ id: "omni", key: "k", ctrl: true, shift: false, alt: false, defaultKey: "k", labelKey: "x", descriptionKey: "y" }] },
    5,
  ) as { shortcuts: Array<{ id: string }> };
  const ids = migrated.shortcuts.map((s) => s.id);
  expect(ids).toContain("copy");
  expect(ids).toContain("cut");
  expect(ids).toContain("paste");
  expect(ids).toContain("omni");
});

test("a persisted v7 state gains panel-notes on migration", () => {
  const migrated = useShortcutStore.persist.getOptions().migrate!(
    { shortcuts: [{ id: "omni", key: "k", ctrl: true, shift: false, alt: false, defaultKey: "k", labelKey: "x", descriptionKey: "y" }] },
    7,
  ) as { shortcuts: Array<{ id: string }> };
  expect(migrated.shortcuts.map((s) => s.id)).toContain("panel-notes");
});

test("a persisted v8 state gains rename, bound to F2, on migration", () => {
  const migrated = useShortcutStore.persist.getOptions().migrate!(
    { shortcuts: [{ id: "omni", key: "k", ctrl: true, shift: false, alt: false, defaultKey: "k", labelKey: "x", descriptionKey: "y" }] },
    8,
  ) as { shortcuts: Array<{ id: string; key: string; ctrl: boolean }> };
  expect(migrated.shortcuts.find((s) => s.id === "rename")).toMatchObject({ key: "F2", ctrl: false });
});

test("no two default chords collide, apart from Find, which depends on focus", () => {
  useShortcutStore.getState().resetAll();
  const owners = new Map<string, string[]>();
  for (const sc of useShortcutStore.getState().shortcuts) {
    for (const chord of [sc, ...(getAliases(sc.id) ?? [])]) {
      const key = `${chord.ctrl}|${chord.shift}|${chord.alt}|${chord.key.toLowerCase()}`;
      owners.set(key, [...(owners.get(key) ?? []), sc.id]);
    }
  }
  expect([...owners.values()].filter((ids) => ids.length > 1)).toEqual([["filter", "terminal-search"]]);
});

test("a persisted v11 state gains New window on Ctrl+Alt+N", () => {
  const migrated = useShortcutStore.persist.getOptions().migrate!(
    { shortcuts: [{ id: "omni", key: "k", ctrl: true, shift: false, alt: false, defaultKey: "k", labelKey: "x", descriptionKey: "y" }] },
    11,
  ) as { shortcuts: Array<{ id: string; key: string; ctrl: boolean; alt: boolean; shift: boolean }> };
  expect(migrated.shortcuts.find((s) => s.id === "new-window")).toMatchObject({ key: "n", ctrl: true, alt: true, shift: false });
});
