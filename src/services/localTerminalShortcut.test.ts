// @vitest-environment jsdom
import { waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { invoke } from "@/lib/invoke";
import { useSessionStore } from "@/stores/sessionStore";
import { useShortcutStore } from "@/stores/shortcutStore";
import { useTerminalSettingsStore } from "@/stores/terminalSettingsStore";
import { useUIStore } from "@/stores/uiStore";
import { handleLocalTerminalShortcut } from "./launch";

vi.mock("@/lib/invoke", async (original) => ({ ...await original<typeof import("@/lib/invoke")>(), invoke: vi.fn().mockResolvedValue(null) }));

function chord(key: string, { shift = true, alt = false, repeat = false, type = "keydown" } = {}) {
  return new KeyboardEvent(type, { key, ctrlKey: true, shiftKey: shift, altKey: alt, repeat });
}

afterEach(() => {
  useSessionStore.setState(useSessionStore.getInitialState());
  useShortcutStore.setState(useShortcutStore.getInitialState());
  useTerminalSettingsStore.setState(useTerminalSettingsStore.getInitialState());
  useUIStore.setState(useUIStore.getInitialState());
  vi.clearAllMocks();
});

it("opens the preferred local shell once, claiming repeats and keyup without relaunching", async () => {
  const preferredShell = "C:\\Windows\\System32\\cmd.exe";
  useTerminalSettingsStore.setState({ preferredShell });
  useUIStore.setState({ activeNav: "terminal" });
  useSessionStore.setState({
    activeSessionId: "ssh",
    sessions: [{ id: "ssh", connectionId: "host", connectionName: "Host", type: "ssh", status: "connected" }],
  });

  expect(handleLocalTerminalShortcut(chord("L"))).toBe(true);
  expect(handleLocalTerminalShortcut(chord("L", { repeat: true }))).toBe(true);
  expect(handleLocalTerminalShortcut(chord("L", { type: "keyup" }))).toBe(true);

  await waitFor(() => expect(invoke).toHaveBeenCalledWith("local_connect", expect.objectContaining({ shell: preferredShell })));
  expect(vi.mocked(invoke).mock.calls.filter(([cmd]) => cmd === "local_connect")).toHaveLength(1);
  const { sessions, activeSessionId } = useSessionStore.getState();
  expect(sessions.map((s) => s.type)).toEqual(["ssh", "local"]);
  expect(activeSessionId).toBe(sessions[1].id);
});

it("follows the current binding and leaves other chords alone", async () => {
  useUIStore.setState({ activeNav: "hosts" });
  useShortcutStore.getState().setKey("open-local-terminal", "j", true, false, true);
  expect(handleLocalTerminalShortcut(chord("L"))).toBe(false);
  expect(handleLocalTerminalShortcut(chord("j", { shift: false, alt: true }))).toBe(true);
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
    expect.objectContaining({ id: "open-local-terminal", key: "l", ctrl: true, alt: false, shift: true }),
  ]));
});
