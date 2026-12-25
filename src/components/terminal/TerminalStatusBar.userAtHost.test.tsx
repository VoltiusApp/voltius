import { test, expect, vi, afterEach } from "vitest";
import { fireEvent, render, screen, cleanup } from "@testing-library/react";
import { TerminalStatusBar } from "./TerminalStatusBar";
import { useSessionStore } from "@/stores/sessionStore";
import { writeClipboard } from "@/utils/clipboard";
import type { TerminalSession } from "@/types";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(async () => undefined) }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(async () => () => {}) }));
vi.mock("@/utils/clipboard", () => ({ writeClipboard: vi.fn(async () => undefined) }));
vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string, options?: { text?: string }) => (options?.text ? `${key} ${options.text}` : key) }),
  initReactI18next: { type: "3rdParty", init: () => {} },
}));
vi.mock("@iconify/react", () => ({ Icon: () => null }));
vi.mock("@/hooks/useAllConnections", () => {
  const connections = [
    { id: "c1", username: "root", host: "web-01", port: 22 },
    { id: "v6", username: "root", host: "2001:db8::1", port: 22 },
  ];
  return {
    useAllConnections: () => connections,
    useConnection: (id: string) => connections.find((c) => c.id === id),
  };
});

afterEach(() => {
  cleanup();
  vi.mocked(writeClipboard).mockClear();
  useSessionStore.setState({ sessions: [] });
});

const renderFor = (session: Partial<TerminalSession>, connectionId = "c1") => {
  useSessionStore.setState({ sessions: [{ id: "s1", connectionId, connectionName: "web-01", status: "connected", type: "ssh", ...session }] });
  render(<TerminalStatusBar sessionId="s1" sessionType="ssh" connectionId={connectionId} sessionStatus="connected" />);
};

test("the status bar shows the user the session authenticated as", () => {
  renderFor({ connectedUsername: "alice" });
  expect(screen.getByTitle("alice@web-01:22").textContent).toBe("alice@web-01:22");
});

test("a session with no recorded user shows the host's, as before", () => {
  renderFor({});
  expect(screen.getByTitle("root@web-01:22").textContent).toBe("root@web-01:22");
});

test("an IPv6 host is shown in brackets but copied without them", () => {
  renderFor({}, "v6");
  const login = screen.getByTitle("root@[2001:db8::1]:22");
  expect(login.textContent).toBe("root@[2001:db8::1]:22");
  fireEvent.click(login);
  expect(vi.mocked(writeClipboard).mock.calls).toEqual([["root@2001:db8::1"]]);
});

test("clicking the login copies it without the port, so it works after ssh", () => {
  renderFor({});
  fireEvent.click(screen.getByTitle("root@web-01:22"));
  expect(vi.mocked(writeClipboard).mock.calls).toEqual([["root@web-01"]]);
});

test("the menu copies the login without the port, and names what it copies", () => {
  renderFor({});
  fireEvent.contextMenu(screen.getByTitle("root@web-01:22"));
  fireEvent.click(screen.getByText("terminal.statusBar.copyLabel root@web-01"));
  expect(vi.mocked(writeClipboard).mock.calls).toEqual([["root@web-01"]]);
});
