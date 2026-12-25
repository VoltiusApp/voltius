// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render } from "@testing-library/react";
import ShortcutsSection from "./ShortcutsSection";
import { useShortcutStore } from "@/stores/shortcutStore";
import { getPlatform } from "@/utils/platform";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: "en" } }),
  initReactI18next: { type: "3rdParty", init: () => {} },
}));
vi.mock("@iconify/react", () => ({ Icon: () => null }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(async () => "linux") }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(async () => () => {}) }));

const searchRow = (container: HTMLElement) => container.querySelector('[data-shortcut-row="terminal-search"]')!;

beforeEach(async () => {
  await getPlatform();
  useShortcutStore.setState({ pluginShortcuts: [], pluginBindings: {} });
  useShortcutStore.getState().resetAll();
});
afterEach(cleanup);

describe("Ctrl+Shift+F in Settings > Shortcuts", () => {
  test("shows next to the default Ctrl+F, and goes away with a custom key", () => {
    const { container, unmount } = render(<ShortcutsSection />);
    expect(searchRow(container).textContent).toContain("Ctrl+Shift+F");
    unmount();
    useShortcutStore.getState().setKey("terminal-search", "F3", false, false, false);
    expect(searchRow(render(<ShortcutsSection />).container).textContent).not.toContain("Ctrl+Shift+F");
  });

  test("can be recorded for another shortcut, which then owns it", () => {
    const { container } = render(<ShortcutsSection />);
    fireEvent.click(container.querySelector('[data-shortcut-id="snippets"]')!);
    fireEvent.keyDown(window, { key: "F", code: "KeyF", ctrlKey: true, shiftKey: true });
    expect(useShortcutStore.getState().shortcuts.find((s) => s.id === "snippets")).toMatchObject({ key: "f", ctrl: true, shift: true });
    expect(searchRow(container).textContent).not.toContain("Ctrl+Shift+F");
  });
});
