// @vitest-environment jsdom
import "@/test/macUserAgent";
import { afterEach, beforeEach, expect, test } from "vitest";
import { getShortcutHint, parseShortcutAlias, useShortcutStore } from "@/stores/shortcutStore";
import { shortcutsHandler } from "./shortcuts";

const clear = () => useShortcutStore.setState({ pluginShortcuts: [], pluginBindings: {} });

beforeEach(() => {
  clear();
  useShortcutStore.getState().registerPluginShortcut({
    id: "p:open", pluginId: "p", pluginName: "P", label: () => "Open", description: () => "",
    defaultAlias: parseShortcutAlias("ctrl+alt+j"), execute: () => {},
  });
});
afterEach(clear);

const bind = () => useShortcutStore.getState().setKey("p:open", "u", true, false, true);

test("a plugin binding round-trips", async () => {
  bind();
  const exported = await shortcutsHandler.export();
  useShortcutStore.setState({ pluginBindings: {} });
  await shortcutsHandler.import(exported);
  expect(getShortcutHint("p:open")).toBe("Ctrl+Alt+U");
});

test.each(["reset", "resetAll"] as const)("%s on one device clears the binding on another", async (verb) => {
  bind();
  useShortcutStore.getState()[verb]("p:open");
  const exported = await shortcutsHandler.export();
  bind();
  await shortcutsHandler.import(exported);
  expect(getShortcutHint("p:open")).toBe("Ctrl+Alt+J");
});

test("a tab position's second binding round-trips", async () => {
  useShortcutStore.getState().resetAll();
  useShortcutStore.getState().setKey("tab-2", "k", true, false, true, 2);
  const exported = await shortcutsHandler.export();
  useShortcutStore.getState().setKey("tab-2", "j", true, false, false, 2);
  await shortcutsHandler.import(exported);
  expect(useShortcutStore.getState().shortcuts.find((s) => s.id === "tab-2")!.secondary)
    .toMatchObject({ key: "k", ctrl: true, shift: false, alt: true });
});

test("an old-client binding wins over a default tab chord it collides with", async () => {
  useShortcutStore.getState().resetAll();
  await shortcutsHandler.import([
    { id: "sidebar", key: "1", ctrl: true, shift: false, alt: false },
  ]);
  const state = useShortcutStore.getState();
  expect(state.shortcuts.find((sc) => sc.id === "sidebar")).toMatchObject({ key: "1", ctrl: true });
  expect(state.shortcuts.find((sc) => sc.id === "tab-1")).toMatchObject({ key: "", ctrl: false });
  expect(state.shortcuts.find((sc) => sc.id === "tab-2")).toMatchObject({ key: "2", ctrl: true });
});

test("a binding from a device without the password shortcut wins over its default chord", async () => {
  useShortcutStore.getState().resetAll();
  await shortcutsHandler.import([{ id: "sidebar", key: "y", ctrl: true, shift: true, alt: false }]);
  const { shortcuts } = useShortcutStore.getState();
  expect(shortcuts.find((sc) => sc.id === "sidebar")).toMatchObject({ key: "y", ctrl: true, shift: true });
  expect(shortcuts.find((sc) => sc.id === "insert-password")).toMatchObject({ key: "", ctrl: false, shift: false });
});

test("an export without plugin shortcuts leaves local bindings alone", async () => {
  const exported = await shortcutsHandler.export();
  bind();
  await shortcutsHandler.import(exported);
  expect(getShortcutHint("p:open")).toBe("Ctrl+Alt+U");
});
