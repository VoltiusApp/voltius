import { cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { invoke } from "@/lib/invoke";
import { useSessionStore } from "@/stores/sessionStore";
import { useShortcutStore } from "@/stores/shortcutStore";
import { useTerminalSettingsStore } from "@/stores/terminalSettingsStore";
import { useUIStore } from "@/stores/uiStore";
import { useLocalTerminalShortcut } from "./useLocalTerminalShortcut";

vi.mock("@/lib/invoke", async (original) => ({ ...await original<typeof import("@/lib/invoke")>(), invoke: vi.fn().mockResolvedValue(null) }));

function press(target: HTMLElement, key: string, repeat = false) {
  return target.dispatchEvent(new KeyboardEvent("keydown", {
    key, ctrlKey: true, altKey: true, bubbles: true, cancelable: true, repeat,
  }));
}

afterEach(() => {
  cleanup();
  useSessionStore.setState(useSessionStore.getInitialState());
  useShortcutStore.setState(useShortcutStore.getInitialState());
  useTerminalSettingsStore.setState(useTerminalSettingsStore.getInitialState());
  useUIStore.setState(useUIStore.getInitialState());
  vi.clearAllMocks();
});

it("opens the preferred local shell once without sending the shortcut to the SSH tab", async () => {
  const preferredShell = "C:\\Windows\\System32\\cmd.exe";
  useTerminalSettingsStore.setState({ preferredShell });
  useUIStore.setState({ activeNav: "terminal" });
  useSessionStore.setState({
    activeSessionId: "ssh",
    sessions: [{ id: "ssh", connectionId: "host", connectionName: "Host", type: "ssh", status: "connected" }],
  });
  const input = document.body.appendChild(document.createElement("textarea"));
  input.className = "xterm-helper-textarea";
  const sendToTerminal = vi.fn();
  input.addEventListener("keydown", sendToTerminal);
  renderHook(useLocalTerminalShortcut);

  expect(press(input, "t")).toBe(false);
  expect(press(input, "t", true)).toBe(false);
  input.remove();
  expect(sendToTerminal).not.toHaveBeenCalled();
  await waitFor(() => expect(invoke).toHaveBeenCalledWith("local_connect", expect.objectContaining({ shell: preferredShell })));
  const { sessions, activeSessionId } = useSessionStore.getState();
  expect(sessions.map((s) => s.type)).toEqual(["ssh", "local"]);
  expect(activeSessionId).toBe(sessions[1].id);
});

it("uses the current binding from the hosts page", async () => {
  useUIStore.setState({ activeNav: "hosts" });
  useShortcutStore.getState().setKey("open-local-terminal", "j", true, false, true);
  renderHook(useLocalTerminalShortcut);
  expect(press(document.body, "t")).toBe(true);
  expect(press(document.body, "j")).toBe(false);
  await waitFor(() => expect(invoke).toHaveBeenCalledWith("local_connect", expect.objectContaining({ shell: null })));
  expect(useUIStore.getState().activeNav).toBe("terminal");
  expect(useSessionStore.getState().sessions).toHaveLength(1);
});

it("adds the shortcut to existing profiles and keeps their other bindings", async () => {
  const saved = useShortcutStore.getState().shortcuts
    .filter((shortcut) => shortcut.id !== "open-local-terminal")
    .map((shortcut) => shortcut.id === "new-tab" ? { ...shortcut, key: "u" } : shortcut);
  localStorage.setItem("voltius-shortcuts", JSON.stringify({ version: 10, state: { shortcuts: saved } }));
  await useShortcutStore.persist.rehydrate();
  expect(useShortcutStore.getState().shortcuts).toEqual(expect.arrayContaining([
    expect.objectContaining({ id: "new-tab", key: "u" }),
    expect.objectContaining({ id: "open-local-terminal", key: "t", ctrl: true, alt: true, shift: false }),
  ]));
});
