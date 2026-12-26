// @vitest-environment jsdom
import { beforeEach, expect, test, vi } from "vitest";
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

test.each([["", ""], ["1", "1"], ["j", ""]])("a macOS default turns the local chord %j into %j", async (key, expected) => {
  useShortcutStore.getState().setKey("tab-1", key, key !== "", false, false);
  await shortcutsHandler.import([{ id: "tab-1", ...chord("1"), secondary: { ...chord("k"), alt: true }, defaultOn: "mac" }]);
  expect(tab1()).toMatchObject({ ...chord(expected), secondary: { key: "k", ctrl: true, alt: true } });
});

test("a default for a tab position this version does not know is ignored", async () => {
  await shortcutsHandler.import([{ id: "tab-99", ...chord("1"), defaultOn: "mac" }, { id: "tab-1", ...chord("j") }]);
  expect(tab1()).toMatchObject(chord("j"));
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

/** A device with its own copy of the store, so that two platforms can sync with each other. */
async function device(userAgent: string) {
  const own = navigator.userAgent;
  Object.defineProperty(navigator, "userAgent", { value: userAgent, configurable: true });
  localStorage.clear();
  vi.resetModules();
  const { useShortcutStore: store } = await import("@/stores/shortcutStore");
  const { shortcutsHandler: handler } = await import("./shortcuts");
  Object.defineProperty(navigator, "userAgent", { value: own, configurable: true });
  const keyOf = (id: string, slot = 1) => {
    const shortcut = store.getState().shortcuts.find((sc) => sc.id === id)!;
    return (slot === 2 ? shortcut.secondary : shortcut).key;
  };
  return { handler, keyOf, ...store.getState() };
}
type Device = Awaited<ReturnType<typeof device>>;

const MAC = "Mozilla/5.0 (Macintosh)";
const WINDOWS = "Mozilla/5.0 (Windows NT 10.0)";
const sync = async (from: Device, to: Device) => to.handler.import(await from.handler.export());

test.each([["macOS", MAC, WINDOWS], ["Windows", WINDOWS, MAC]])("a reset on %s is not undone by the other platform", async (_name, first, second) => {
  const [a, b] = [await device(first), await device(second)];
  const defaults = [a.keyOf("tab-1"), b.keyOf("tab-1")];
  a.setKey("tab-1", "j", true, false, false);
  await sync(a, b);
  expect(b.keyOf("tab-1")).toBe("j");
  a.reset("tab-1");
  await sync(a, b);
  b.setKey("sidebar", "m", true, false, false);
  await sync(b, a);
  expect([a.keyOf("tab-1"), b.keyOf("tab-1")]).toEqual(defaults);
});

test.each([["omni", 1], ["sidebar", 1], ["tab-5", 1], ["tab-5", 2]] as const)("a tab position going back to its default leaves a chord that %s holds (binding %i)", async (holder, slot) => {
  const [mac, windows] = [await device(MAC), await device(WINDOWS)];
  mac.setKey("tab-1", "j", true, false, false);
  await sync(mac, windows);
  windows.reset("tab-1");
  windows.setKey(holder, "1", true, false, false, slot);
  await sync(windows, mac);
  expect([mac.keyOf(holder, slot), mac.keyOf("tab-1")]).toEqual(["1", ""]);
});
