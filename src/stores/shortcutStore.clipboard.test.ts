// @vitest-environment jsdom
import { test, expect } from "vitest";
import { useShortcutStore, matchShortcut, getDefaultShortcut, getAliases, getShortcutHint } from "./shortcutStore";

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
    for (const chord of [sc, ...(sc.secondary.key ? [sc.secondary] : []), ...(getAliases(sc.id) ?? [])]) {
      if (!chord.key) continue;
      const key = `${chord.ctrl}|${chord.shift}|${chord.alt}|${chord.key.toLowerCase()}`;
      owners.set(key, [...(owners.get(key) ?? []), sc.id]);
    }
  }
  expect([...owners.values()].filter((ids) => ids.length > 1)).toEqual([["filter", "terminal-search"]]);
});

type Stored = { id: string; key: string; ctrl: boolean; shift: boolean; alt: boolean };

function migrateV11(edit: (shortcuts: Stored[]) => void): Stored[] {
  const shortcuts: Stored[] = useShortcutStore.getInitialState().shortcuts
    .filter((sc) => sc.id !== "new-window")
    .map((sc) => sc.id === "panel-notes" ? { ...sc, key: "n" } : { ...sc });
  edit(shortcuts);
  return (useShortcutStore.persist.getOptions().migrate!({ shortcuts }, 11) as { shortcuts: Stored[] }).shortcuts;
}
const chordOf = (shortcuts: Stored[], id: string) => {
  const { key, ctrl, shift, alt } = shortcuts.find((sc) => sc.id === id)!;
  return { key, ctrl, shift, alt };
};
const CTRL_SHIFT = { ctrl: true, shift: true, alt: false };

test("Notes still on Ctrl+Shift+N moves to Ctrl+Shift+M and New window takes Ctrl+Shift+N", () => {
  const migrated = migrateV11(() => {});
  expect(chordOf(migrated, "panel-notes")).toEqual({ key: "m", ...CTRL_SHIFT });
  expect(chordOf(migrated, "new-window")).toEqual({ key: "n", ...CTRL_SHIFT });
});

test("a customised Notes binding is kept and New window still gets Ctrl+Shift+N", () => {
  const migrated = migrateV11((s) => { Object.assign(s.find((sc) => sc.id === "panel-notes")!, { key: "j" }); });
  expect(chordOf(migrated, "panel-notes")).toEqual({ key: "j", ...CTRL_SHIFT });
  expect(chordOf(migrated, "new-window")).toEqual({ key: "n", ...CTRL_SHIFT });
});

test("New window stays unbound when the user gave Ctrl+Shift+N to something else", () => {
  const migrated = migrateV11((s) => {
    Object.assign(s.find((sc) => sc.id === "panel-notes")!, { key: "j" });
    Object.assign(s.find((sc) => sc.id === "history")!, { key: "N" });
  });
  expect(chordOf(migrated, "history")).toEqual({ key: "N", ...CTRL_SHIFT });
  expect(chordOf(migrated, "new-window")).toEqual({ key: "", ctrl: false, shift: false, alt: false });
});

test("Notes keeps Ctrl+Shift+N when Ctrl+Shift+M is taken, and New window stays unbound", () => {
  const migrated = migrateV11((s) => { Object.assign(s.find((sc) => sc.id === "history")!, { key: "m" }); });
  expect(chordOf(migrated, "panel-notes")).toEqual({ key: "n", ...CTRL_SHIFT });
  expect(chordOf(migrated, "new-window")).toEqual({ key: "", ctrl: false, shift: false, alt: false });
});

test("an unbound shortcut matches no key and shows no hint", () => {
  useShortcutStore.getState().resetAll();
  useShortcutStore.getState().setKey("new-window", "", false, false, false);
  expect(matchShortcut("new-window", new KeyboardEvent("keydown", { key: "n", ctrlKey: true, shiftKey: true }))).toBe(false);
  expect(getShortcutHint("new-window")).toBe("");
  useShortcutStore.getState().resetAll();
});
