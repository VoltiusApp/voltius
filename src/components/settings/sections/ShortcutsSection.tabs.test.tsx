// @vitest-environment jsdom
import "@/test/macUserAgent";
import { afterEach, describe, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import ShortcutsSection from "./ShortcutsSection";
import { useShortcutStore } from "@/stores/shortcutStore";
import { getPlatform } from "@/utils/platform";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: "en" } }),
  initReactI18next: { type: "3rdParty", init: () => {} },
}));
vi.mock("@iconify/react", () => ({ Icon: () => null }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(async () => "macos") }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(async () => () => {}) }));

const initialShortcuts = useShortcutStore.getInitialState().shortcuts;

const rowOf = (id: string) => {
  const row = document.querySelector<HTMLElement>(`[data-shortcut-row="${id}"]`);
  if (!row) throw new Error(`row ${id} not found`);
  return row;
};
const binding = (row: HTMLElement, slot: 1 | 2) =>
  row.querySelector<HTMLButtonElement>(`button[data-shortcut-slot="${slot}"]`)!;

afterEach(cleanup);

describe("ShortcutsSection tab positions", () => {
  test("tab positions are listed under the Tabs group, not Other", async () => {
    await getPlatform();
    useShortcutStore.setState({ shortcuts: initialShortcuts, pluginShortcuts: [], pluginBindings: {} });
    render(<ShortcutsSection />);
    const tabsGroup = screen.getByText("settings.shortcuts.group.tabs").parentElement!;
    expect(tabsGroup.querySelector('[data-shortcut-row="tab-1"]')).toBeTruthy();
    expect(tabsGroup.querySelector('[data-shortcut-row="tab-20"]')).toBeTruthy();
    const otherHeading = screen.queryByText("settings.shortcuts.group.other");
    if (otherHeading) expect(otherHeading.parentElement!.querySelector('[data-shortcut-row^="tab-"]')).toBeNull();
  });

  test("a tab row offers two shortcut slots and records the second one", async () => {
    await getPlatform();
    useShortcutStore.setState({ shortcuts: initialShortcuts, pluginShortcuts: [], pluginBindings: {} });
    render(<ShortcutsSection />);
    const row = rowOf("tab-1");
    expect(binding(row, 1)).toBeTruthy();
    expect(binding(row, 2)).toBeTruthy();
    expect(binding(row, 2).textContent).toBe("settings.shortcuts.unbound");

    fireEvent.click(binding(row, 2));
    fireEvent.keyDown(window, { key: "G", code: "KeyG", metaKey: true, altKey: true });

    expect(useShortcutStore.getState().shortcuts.find((s) => s.id === "tab-1")!.secondary)
      .toMatchObject({ key: "g", ctrl: true, shift: false, alt: true });
    expect(binding(row, 2).textContent).toBe("Cmd+Alt+G");
  });

  test("the second slot conflicts with another tab's primary shortcut", async () => {
    await getPlatform();
    useShortcutStore.setState({ shortcuts: initialShortcuts, pluginShortcuts: [], pluginBindings: {} });
    render(<ShortcutsSection />);
    const row = rowOf("tab-1");

    fireEvent.click(binding(row, 2));
    fireEvent.keyDown(window, { key: "2", code: "Digit2", metaKey: true });

    expect(useShortcutStore.getState().shortcuts.find((s) => s.id === "tab-1")!.secondary.key).toBe("");
    expect(screen.getByText("settings.shortcuts.conflict")).toBeTruthy();
  });

  test("clears one slot and reset restores both", async () => {
    await getPlatform();
    useShortcutStore.setState({ shortcuts: initialShortcuts, pluginShortcuts: [], pluginBindings: {} });
    render(<ShortcutsSection />);
    const row = rowOf("tab-1");

    fireEvent.click(binding(row, 2));
    fireEvent.keyDown(window, { key: "G", code: "KeyG", metaKey: true, altKey: true });
    const clearSecond = binding(row, 2).parentElement!.querySelector('button[title="settings.shortcuts.clearShortcut"]')!;
    fireEvent.click(clearSecond);
    expect(useShortcutStore.getState().shortcuts.find((s) => s.id === "tab-1")!.secondary.key).toBe("");

    fireEvent.click(binding(row, 1));
    fireEvent.keyDown(window, { key: "J", code: "KeyJ", metaKey: true });
    fireEvent.click(row.querySelector('button[title="settings.shared.resetToDefault"]')!);
    const sc = useShortcutStore.getState().shortcuts.find((s) => s.id === "tab-1")!;
    expect(sc).toMatchObject({ key: "1", ctrl: true, secondary: { key: "" } });
  });
});
