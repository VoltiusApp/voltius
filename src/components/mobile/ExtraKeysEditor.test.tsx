// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render } from "@testing-library/react";

vi.mock("@iconify/react", () => ({ Icon: () => null }));
vi.mock("@/lib/haptics", () => ({ haptic: () => true }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(async () => undefined), isTauri: () => false }));
vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (k: string, o?: { key?: string }) => (o?.key ? `${k}:${o.key}` : k) }),
  initReactI18next: { type: "3rdParty", init: () => {} },
}));
vi.mock("./terminalPanelItems", () => ({ useTerminalPanelItems: () => [] }));

import ExtraKeysEditor from "./ExtraKeysEditor";
import MobileKeysDrawer from "./MobileKeysDrawer";
import { useUIStore } from "@/stores/uiStore";
import { useTerminalSettingsStore } from "@/stores/terminalSettingsStore";
import { DEFAULT_EXTRA_KEYS } from "./extraKeysCore";
import type { KeysTarget } from "./mobileKeys";

globalThis.ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
} as unknown as typeof ResizeObserver;

const layout = () => useTerminalSettingsStore.getState().extraKeys;
const q = (sel: string) => document.body.querySelector<HTMLButtonElement>(sel);
const setDefault = () => useTerminalSettingsStore.setState({ extraKeys: DEFAULT_EXTRA_KEYS.map((e) => ({ ...e })) });

beforeEach(() => {
  setDefault();
  useUIStore.setState({ extraKeysEditorOpen: true });
});
afterEach(() => {
  cleanup();
  setDefault();
  useUIStore.setState({ extraKeysEditorOpen: false });
});

describe("ExtraKeysEditor", () => {
  test("lists the row with its alternates and the fixed modifiers", () => {
    render(<ExtraKeysEditor />);
    expect(q('[data-extra-keys-item="Esc"]')?.textContent).toContain("settings.terminal.extraKeys.swipeUp:~");
    expect(document.body.textContent).toContain("settings.terminal.extraKeys.alwaysFirst");
  });

  test("× removes a key", () => {
    render(<ExtraKeysEditor />);
    fireEvent.click(q('[data-extra-keys-remove="Esc"]')!);
    expect(layout().map((e) => e.key)).not.toContain("Esc");
  });

  test("the last key cannot be removed", () => {
    useTerminalSettingsStore.setState({ extraKeys: [{ key: "Backspace" }] });
    render(<ExtraKeysEditor />);
    const remove = q('[data-extra-keys-remove="Backspace"]')!;
    expect(remove.disabled).toBe(true);
    fireEvent.click(remove);
    expect(layout()).toEqual([{ key: "Backspace" }]);
  });

  test("Add key appends the picked key and greys keys already in the row", () => {
    render(<ExtraKeysEditor />);
    fireEvent.click(q("[data-extra-keys-add]")!);
    expect(q('[data-extra-key-pick="Esc"]')!.disabled).toBe(true);
    fireEvent.click(q('[data-extra-key-pick="Backspace"]')!);
    expect(layout()[layout().length - 1]).toEqual({ key: "Backspace" });
  });

  test("the swipe-up sheet can clear or change an alternate", () => {
    render(<ExtraKeysEditor />);
    fireEvent.click(q('[data-extra-keys-alt="Esc"]')!);
    expect(q('[data-extra-key-pick="~"]')).toBeTruthy();
    fireEvent.click(q('[data-extra-key-pick=""]')!);
    expect(layout()[0]).toEqual({ key: "Esc" });
    fireEvent.click(q('[data-extra-keys-alt="Esc"]')!);
    expect(q('[data-extra-key-pick="Esc"]')!.disabled).toBe(true);
    fireEvent.click(q('[data-extra-key-pick="Delete"]')!);
    expect(layout()[0]).toEqual({ key: "Esc", alt: "Delete" });
  });

  test("Reset is off at the default and restores it after a change", () => {
    render(<ExtraKeysEditor />);
    expect(q("[data-extra-keys-reset]")!.disabled).toBe(true);
    fireEvent.click(q('[data-extra-keys-remove="Esc"]')!);
    expect(q("[data-extra-keys-reset]")!.disabled).toBe(false);
    fireEvent.click(q("[data-extra-keys-reset]")!);
    expect(layout()).toEqual(DEFAULT_EXTRA_KEYS);
  });

  test("back closes the editor", () => {
    render(<ExtraKeysEditor />);
    fireEvent.click(document.body.querySelector('[aria-label="settings.chrome.back"]')!);
    expect(useUIStore.getState().extraKeysEditorOpen).toBe(false);
  });
});

describe("drawer pencil", () => {
  test("the terminal drawer opens the editor", () => {
    useUIStore.setState({ extraKeysEditorOpen: false });
    const { container } = render(<MobileKeysDrawer />);
    const pencil = container.querySelector("[data-mobile-keys-edit]")!;
    fireEvent.touchStart(pencil, { touches: [{ clientX: 5, clientY: 5 }] });
    fireEvent.touchEnd(pencil, { changedTouches: [{ clientX: 5, clientY: 5 }] });
    expect(useUIStore.getState().extraKeysEditorOpen).toBe(true);
  });

  test("a remote-desktop drawer has no pencil", () => {
    const target: KeysTarget = { blocked: false, mods: ["ctrl", "alt", "shift"], lead: [], row: [], tabs: ["nav"], press: () => {}, send: () => {} };
    const { container } = render(<MobileKeysDrawer target={target} />);
    expect(container.querySelector("[data-mobile-keys-edit]")).toBeNull();
  });
});
