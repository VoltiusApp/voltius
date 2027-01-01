// @vitest-environment jsdom
import "@/test/macUserAgent";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { cleanup, render, renderHook } from "@testing-library/react";
import { useKeyboard } from "./useKeyboard";
import { Modal } from "@/components/shared/Modal";
import { useShortcutStore } from "@/stores/shortcutStore";
import { useSessionStore } from "@/stores/sessionStore";
import { useTerminalWindows } from "@/stores/terminalWindowStore";
import { useUIStore } from "@/stores/uiStore";
import { closeSessionTabs } from "@/services/closeSession";

const platform = vi.hoisted(() => ({ os: null as string | null }));
vi.mock("@/utils/platform", async () => {
  const actual = await vi.importActual<typeof import("@/utils/platform")>("@/utils/platform");
  return { ...actual, getPlatformSync: () => platform.os, isMobileShell: () => actual.isMobilePlatform(platform.os) };
});
vi.mock("@/services/closeSession", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/services/closeSession")>()),
  closeSessionTabs: vi.fn(),
}));

const session = (id: string) => ({
  id, connectionId: id, connectionName: id, status: "connected" as const, type: "local" as const,
});

beforeEach(() => {
  useShortcutStore.getState().resetAll();
  useTerminalWindows.setState({ windows: [] });
  useUIStore.setState({ activeNav: "terminal", sftpPanelOpen: false, omniOpen: false, themeCreatorOpen: false });
  useSessionStore.setState({ sessions: [session("s1"), session("s2"), session("s3")], activeSessionId: "s1" });
  vi.mocked(closeSessionTabs).mockClear();
});

afterEach(() => {
  cleanup();
  platform.os = null;
});

/** Dispatch from a focused text field — the terminal's own input is a textarea. */
function pressInField(init: KeyboardEventInit): KeyboardEvent {
  renderHook(() => useKeyboard());
  const field = document.createElement("textarea");
  document.body.appendChild(field);
  field.focus();
  const event = new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init });
  field.dispatchEvent(event);
  return event;
}

test("Next Tab switches tabs while a text field has focus", () => {
  const event = pressInField({ key: "Tab", ctrlKey: true });
  expect(useSessionStore.getState().activeSessionId).toBe("s2");
  expect(event.defaultPrevented).toBe(true);
});

test("Previous Tab wraps around backwards", () => {
  const event = pressInField({ key: "Tab", ctrlKey: true, shiftKey: true });
  expect(useSessionStore.getState().activeSessionId).toBe("s3");
  expect(event.defaultPrevented).toBe(true);
});

test("Close Tab closes the active tab while a text field has focus", () => {
  const event = pressInField({ key: "w", ctrlKey: true });
  expect(closeSessionTabs).toHaveBeenCalledWith(["s1"]);
  expect(event.defaultPrevented).toBe(true);
});

// The SFTP file editor covers the terminal: the chord belongs to the editor,
// not to the session behind the page.
test("keeps the close chord for a field on a page that covers the terminal", () => {
  useUIStore.setState({ sftpPanelOpen: true });
  const event = pressInField({ key: "w", ctrlKey: true });
  expect(closeSessionTabs).not.toHaveBeenCalled();
  expect(event.defaultPrevented).toBe(false);
});

test("keeps the close chord for a field on the Hosts page", () => {
  useUIStore.setState({ activeNav: "hosts" });
  const event = pressInField({ key: "w", ctrlKey: true });
  expect(closeSessionTabs).not.toHaveBeenCalled();
  expect(event.defaultPrevented).toBe(false);
});

test("Close Tab is Cmd+W on macOS", () => {
  platform.os = "macos";
  pressInField({ key: "w", metaKey: true });
  expect(closeSessionTabs).toHaveBeenCalledWith(["s1"]);
});

/** A key xterm let through (after a dead key or AltGr) still starts inside the terminal. */
function pressInTerminal(init: KeyboardEventInit): KeyboardEvent {
  renderHook(() => useKeyboard());
  const xterm = document.createElement("div");
  xterm.className = "xterm";
  const field = document.createElement("textarea");
  xterm.appendChild(field);
  document.body.appendChild(xterm);
  field.focus();
  const event = new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init });
  field.dispatchEvent(event);
  return event;
}

test("leaves Ctrl+W to the shell when it reaches the listener from a terminal", () => {
  const event = pressInTerminal({ key: "w", ctrlKey: true });
  expect(closeSessionTabs).not.toHaveBeenCalled();
  expect(event.defaultPrevented).toBe(false);
});

test("still closes with Cmd+W from inside a terminal on macOS", () => {
  platform.os = "macos";
  pressInTerminal({ key: "w", metaKey: true });
  expect(closeSessionTabs).toHaveBeenCalledWith(["s1"]);
});

test("stays out of the way while a dialog is open", () => {
  renderHook(() => useKeyboard());
  const dialog = render(<Modal onClose={() => {}}><button>inside</button></Modal>);
  const event = new KeyboardEvent("keydown", { key: "w", ctrlKey: true, bubbles: true, cancelable: true });
  (document.activeElement as HTMLElement).dispatchEvent(event);
  expect(closeSessionTabs).not.toHaveBeenCalled();
  expect(event.defaultPrevented).toBe(false);
  dialog.unmount();
});

test("stays out of the way while Omni Search is open", () => {
  useUIStore.setState({ omniOpen: true });
  const event = pressInField({ key: "Tab", ctrlKey: true });
  expect(useSessionStore.getState().activeSessionId).toBe("s1");
  expect(event.defaultPrevented).toBe(false);
});
