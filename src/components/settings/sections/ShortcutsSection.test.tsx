// @vitest-environment jsdom
import { afterEach, describe, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import ShortcutsSection from "./ShortcutsSection";
import { matchShortcut, useShortcutStore } from "@/stores/shortcutStore";
import { getPlatform } from "@/utils/platform";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: "en" } }),
  initReactI18next: { type: "3rdParty", init: () => {} },
}));
vi.mock("@iconify/react", () => ({ Icon: () => null }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(async () => "macos") }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(async () => () => {}) }));

const initialShortcuts = useShortcutStore.getInitialState().shortcuts;

const rowFor = (id: string) => {
  const label = `settings.shortcuts.items.${({
    snippets: "snippets", history: "history",
  } as Record<string, string>)[id] ?? id}.label`;
  const row = screen.getByText(label).closest("div.flex.items-center.gap-3");
  if (!row) throw new Error(`row ${id} not found`);
  return row as HTMLElement;
};
const bindingButton = (row: HTMLElement) => {
  const buttons = row.querySelectorAll("button");
  return buttons[buttons.length - 1] as HTMLButtonElement;
};

afterEach(cleanup);

describe("ShortcutsSection", () => {
  test("records a chord in normalized form and the bound shortcut matches", async () => {
    await getPlatform();
    useShortcutStore.setState({ shortcuts: initialShortcuts, pluginShortcuts: [], pluginBindings: {} });
    render(<ShortcutsSection />);
    const row = rowFor("snippets");
    const binding = bindingButton(row);

    fireEvent.click(binding);
    fireEvent.keyDown(binding, { key: "G", code: "KeyG", metaKey: true, shiftKey: true });

    expect(useShortcutStore.getState().shortcuts.find((s) => s.id === "snippets"))
      .toMatchObject({ key: "g", ctrl: true, shift: true, alt: false });
    expect(binding.textContent).toBe("Cmd+Shift+G");
    expect(matchShortcut("snippets", new KeyboardEvent("keydown", { key: "G", code: "KeyG", metaKey: true, shiftKey: true }))).toBe(true);
  });

  test("flags a conflict on the row being edited instead of binding a duplicate chord", async () => {
    await getPlatform();
    useShortcutStore.setState({ shortcuts: initialShortcuts, pluginShortcuts: [], pluginBindings: {} });
    render(<ShortcutsSection />);
    const row = rowFor("snippets");
    const binding = bindingButton(row);

    fireEvent.click(binding);
    fireEvent.keyDown(window, { key: "H", code: "KeyH", metaKey: true, shiftKey: true });

    expect(useShortcutStore.getState().shortcuts.find((s) => s.id === "snippets"))
      .toMatchObject({ key: "s", ctrl: true, shift: true });
    expect(screen.getByText("settings.shortcuts.conflict")).toBeTruthy();
  });

  test("binds a plugin shortcut row", async () => {
    await getPlatform();
    useShortcutStore.setState({
      shortcuts: initialShortcuts,
      pluginShortcuts: [{
        id: "sftp:open", pluginId: "sftp", pluginName: "SFTP Tab", label: () => "Open SFTP", description: () => "Open it",
        defaultAlias: { key: "", ctrl: false, shift: false, alt: false }, execute: () => {},
      }],
      pluginBindings: {},
    });
    render(<ShortcutsSection />);
    const row = screen.getByText("Open SFTP").closest("div.flex.items-center.gap-3") as HTMLElement;
    const binding = bindingButton(row);

    fireEvent.click(binding);
    fireEvent.keyDown(window, { key: "G", code: "KeyG", metaKey: true, shiftKey: true });

    expect(useShortcutStore.getState().pluginBindings["sftp:open"]).toMatchObject({ key: "g", ctrl: true, shift: true, alt: false });
    expect(screen.getByText("Cmd+Shift+G")).toBeTruthy();
  });

  test("groups plugin shortcuts by plugin and refuses a chord without a modifier", async () => {
    await getPlatform();
    useShortcutStore.setState({
      shortcuts: initialShortcuts,
      pluginShortcuts: [{
        id: "sftp:open", pluginId: "sftp", pluginName: "SFTP Tab", label: () => "Open SFTP", description: () => "Open it",
        defaultAlias: { key: "", ctrl: false, shift: false, alt: false }, execute: () => {},
      }],
      pluginBindings: {},
    });
    render(<ShortcutsSection />);
    expect(screen.getByText("settings.shortcuts.group.plugins · SFTP Tab")).toBeTruthy();
    fireEvent.click(bindingButton(screen.getByText("Open SFTP").closest("div.flex.items-center.gap-3") as HTMLElement));
    fireEvent.keyDown(window, { key: "g", code: "KeyG" });

    expect(useShortcutStore.getState().pluginBindings).toEqual({});
    expect(screen.getByText("settings.shortcuts.modifierRequired")).toBeTruthy();
  });

  test("rejects a secondary-modifier chord instead of silently ignoring it", async () => {
    await getPlatform();
    useShortcutStore.setState({ shortcuts: initialShortcuts, pluginShortcuts: [], pluginBindings: {} });
    render(<ShortcutsSection />);
    const row = rowFor("snippets");
    const binding = bindingButton(row);

    fireEvent.click(binding);
    fireEvent.keyDown(binding, { key: "S", code: "KeyS", ctrlKey: true, shiftKey: true });

    expect(useShortcutStore.getState().shortcuts.find((s) => s.id === "snippets"))
      .toMatchObject({ key: "s", ctrl: true, shift: true });
    expect(screen.getByText("settings.shortcuts.unsupportedModifier")).toBeTruthy();
  });

  test("clears a shortcut to unbound and reset restores the default", async () => {
    await getPlatform();
    useShortcutStore.setState({ shortcuts: initialShortcuts, pluginShortcuts: [], pluginBindings: {} });
    render(<ShortcutsSection />);
    const row = rowFor("snippets");

    fireEvent.click(row.querySelector('button[title="settings.shortcuts.clearShortcut"]')!);

    expect(useShortcutStore.getState().shortcuts.find((s) => s.id === "snippets")).toMatchObject({ key: "" });
    expect(bindingButton(row).textContent).toBe("settings.shortcuts.unbound");
    expect(matchShortcut("snippets", new KeyboardEvent("keydown", { key: "S", metaKey: true, shiftKey: true }))).toBe(false);

    fireEvent.click(row.querySelector('button[title="settings.shared.resetToDefault"]')!);
    expect(useShortcutStore.getState().shortcuts.find((s) => s.id === "snippets"))
      .toMatchObject({ key: "s", ctrl: true, shift: true });
    expect(matchShortcut("snippets", new KeyboardEvent("keydown", { key: "S", metaKey: true, shiftKey: true }))).toBe(true);
  });
});
