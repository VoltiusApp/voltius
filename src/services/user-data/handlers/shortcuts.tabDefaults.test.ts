// @vitest-environment jsdom
import { beforeEach, expect, test } from "vitest";
import { getDefaultShortcut, TAB_SHORTCUT_COUNT, tabShortcutId, UNBOUND_ALIAS, useShortcutStore } from "@/stores/shortcutStore";
import { shortcutsHandler } from "./shortcuts";

const chord = (key: string) => ({ key, ctrl: key !== "", shift: false, alt: false });
const tab1 = () => useShortcutStore.getState().shortcuts.find((sc) => sc.id === "tab-1")!;

beforeEach(() => useShortcutStore.getState().resetAll());

test("off macOS no tab position has a default chord", () => {
  for (let n = 1; n <= TAB_SHORTCUT_COUNT; n++) {
    expect(getDefaultShortcut(tabShortcutId(n))).toMatchObject({ defaultKey: "", ctrl: false });
  }
});

test.each(["", "1", "j"])("a macOS default leaves the local chord %j alone", async (key) => {
  useShortcutStore.getState().setKey("tab-1", key, key !== "", false, false);
  await shortcutsHandler.import([{ id: "tab-1", ...chord("1"), secondary: { ...chord("k"), alt: true }, defaultOn: "mac" }]);
  expect(tab1()).toMatchObject({ ...chord(key), secondary: { key: "k", ctrl: true, alt: true } });
});

test("a chord the user picked on macOS arrives", async () => {
  await shortcutsHandler.import([{ id: "tab-1", ...chord("j"), secondary: UNBOUND_ALIAS }]);
  expect(tab1()).toMatchObject(chord("j"));
});

test("a reset reaches a device with the same defaults", async () => {
  const exported = await shortcutsHandler.export();
  useShortcutStore.getState().setKey("tab-1", "1", true, false, false);
  await shortcutsHandler.import(exported);
  expect(tab1()).toMatchObject(chord(""));
});
