// @vitest-environment jsdom
import { test, expect, vi, afterEach, beforeEach } from "vitest";
import { render, screen, cleanup, fireEvent, act } from "@testing-library/react";
import { useState } from "react";

const h = vi.hoisted(() => ({ reveal: vi.fn(), focusSession: vi.fn() }));

vi.mock("@iconify/react", () => ({ Icon: () => null }));
vi.mock("@/hooks/useAllConnections", () => ({ useAllConnections: () => [] }));
vi.mock("@/hooks/useLocalShells", () => ({ useLocalShells: () => [] }));
vi.mock("@/hooks/useInstallablePlugins", () => ({
  useInstallablePlugins: () => ({ merged: [], taken: new Set(), appVersion: "1.0.0" }),
}));
vi.mock("@/services/launch", () => ({ launchHost: vi.fn(), launchQuickConnect: vi.fn(), launchLocalShell: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(async () => undefined), isTauri: () => false }));
vi.mock("@/services/tabActivation", async (orig) => ({
  ...(await orig<typeof import("@/services/tabActivation")>()),
  revealSession: h.reveal,
}));
vi.mock("@/hooks/useTerminal", async (orig) => ({
  ...(await orig<typeof import("@/hooks/useTerminal")>()),
  focusSession: h.focusSession,
}));

import { useUIStore } from "@/stores/uiStore";
import { useSessionStore } from "@/stores/sessionStore";
import OmniSearch from "./OmniSearch";

function Palette() {
  const [open, setOpen] = useState(true);
  return open ? <OmniSearch onClose={() => setOpen(false)} /> : null;
}

let paneB: HTMLTextAreaElement;

beforeEach(() => {
  vi.clearAllMocks();
  Element.prototype.scrollIntoView = vi.fn();
  useUIStore.setState({ omniSeed: "zzpane" });
  useSessionStore.setState({
    sessions: [
      { id: "a", connectionId: "c1", connectionName: "zzpane-alpha", status: "connected", type: "ssh" },
      { id: "b", connectionId: "c2", connectionName: "zzpane-bravo", status: "connected", type: "ssh" },
    ],
    activeSessionId: "b",
  });
  paneB = document.body.appendChild(document.createElement("textarea"));
  paneB.focus();
});
afterEach(() => {
  cleanup();
  paneB.remove();
});

test("picking another pane of the split hands the keyboard to that pane, not back to the opener", async () => {
  render(<Palette />);
  await act(async () => { fireEvent.click(screen.getByText("zzpane-alpha")); });
  expect(h.reveal).toHaveBeenCalledWith("a");
  expect(h.focusSession).toHaveBeenCalledWith("a");
  expect(document.activeElement).not.toBe(paneB);
});

test("dismissing the palette gives the keyboard back to the opener", async () => {
  render(<Palette />);
  await act(async () => { fireEvent.keyDown(window, { key: "Escape" }); });
  expect(h.focusSession).not.toHaveBeenCalled();
  expect(document.activeElement).toBe(paneB);
});
