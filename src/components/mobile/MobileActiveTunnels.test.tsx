import { test, expect, afterEach, vi } from "vitest";
import { render, screen, cleanup, fireEvent } from "@testing-library/react";
import type { ActiveTunnel, Connection, TerminalSession } from "@/types";

vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string, o?: { port?: number }) => (o?.port ? `${key}:${o.port}` : key) }) }));
vi.mock("@iconify/react", () => ({ Icon: () => null }));
vi.mock("@tauri-apps/plugin-opener", () => ({ openUrl: vi.fn() }));

const h = vi.hoisted(() => ({ tunnels: [] as ActiveTunnel[], suppressed: [] as number[], detected: [] as number[], always: undefined as (() => Promise<void>) | undefined, mode: "ask", paused: false }));
const pf = vi.hoisted(() => ({ closePfTunnel: vi.fn(async () => {}), forwardDetectedPort: vi.fn(async () => {}), setForwardingPaused: vi.fn(async () => {}) }));
const forwardOrNotify = vi.hoisted(() => vi.fn(async () => {}));
const host = { id: "c1", name: "db-1", host: "db-01", port: 22, username: "root", connection_type: "ssh" } as unknown as Connection;
const session = { id: "s1", connectionId: "c1", connectionName: "db-1", status: "connected", type: "ssh" } as TerminalSession;

vi.mock("@/hooks/useAllConnections", () => ({ useAllConnections: () => [host] }));
vi.mock("@/hooks/usePfStates", () => ({
  useConnectedSshPfStates: () => ({ sessions: [session], pfStates: new Map([["s1", { tunnels: h.tunnels, suppressed_ports: h.suppressed, detected_ports: h.detected, detect_mode: h.mode, paused: h.paused }]]) }),
}));
vi.mock("@/services/portForwardingTunnels", () => pf);
vi.mock("@/services/saveFile", () => ({ notify: vi.fn() }));
vi.mock("@/i18n", () => ({ default: { t: (key: string) => key } }));
vi.mock("@/services/detectedPorts", async (importOriginal) => ({ ...(await importOriginal<object>()), forwardOrNotify }));
vi.mock("@/hooks/useAlwaysForward", () => ({ useAlwaysForward: () => () => h.always }));

import MobileActiveTunnels from "./MobileActiveTunnels";

afterEach(() => {
  cleanup();
  h.tunnels = [];
  h.suppressed = [];
  h.detected = [];
  h.always = undefined;
  h.mode = "ask";
  h.paused = false;
  vi.clearAllMocks();
});

const autoTunnel = (port: number): ActiveTunnel => ({
  id: `t${port}`, tunnel_type: "local", local_port: port, remote_port: port, remote_host: "127.0.0.1",
  bind_host: "127.0.0.1", target_host: null, origin: { type: "auto" }, state: "active", bytes_transferred: 0, remote_listening: true,
}) as unknown as ActiveTunnel;

test("renders nothing while the host has no forwards", () => {
  const { container } = render(<MobileActiveTunnels />);
  expect(container.innerHTML).toBe("");
});

test("an auto-detected forward shows on mobile and can be paused", () => {
  h.tunnels = [autoTunnel(5236)];
  render(<MobileActiveTunnels />);
  expect(screen.getByText("portForwarding.activeTunnels.portLabel:5236")).toBeTruthy();
  fireEvent.click(screen.getByLabelText("portForwarding.activeTunnels.pauseForwarding"));
  expect(pf.closePfTunnel).toHaveBeenCalledWith("s1", "t5236");
});

test("a paused port can be resumed", () => {
  h.suppressed = [5236];
  render(<MobileActiveTunnels />);
  fireEvent.click(screen.getByLabelText("portForwarding.activeTunnels.resumeForwarding"));
  expect(forwardOrNotify).toHaveBeenCalledWith("s1", 5236);
});

test("a detected port is listed without a tunnel and forwards on tap", () => {
  h.detected = [3000];
  render(<MobileActiveTunnels />);
  expect(screen.getByText("settings.portForwarding.detectedPorts.title")).toBeTruthy();
  expect(screen.getByText("terminal.ports.notForwarded")).toBeTruthy();
  fireEvent.click(screen.getByText("terminal.ports.forward"));
  expect(forwardOrNotify).toHaveBeenCalledWith("s1", 3000);
});

test("always forward is greyed where the host can't be changed", () => {
  h.detected = [3000];
  const { rerender } = render(<MobileActiveTunnels />);
  const button = () => screen.getByText("terminal.ports.alwaysForward").closest("button")!;
  expect(button().disabled).toBe(true);

  const always = vi.fn(async () => {});
  h.always = always;
  rerender(<MobileActiveTunnels />);
  fireEvent.click(button());
  expect(always).toHaveBeenCalled();
});

test("a paused host stays listed without ports, so it can be resumed", () => {
  h.mode = "auto";
  h.paused = true;
  render(<MobileActiveTunnels />);
  fireEvent.click(screen.getByText("terminal.ports.resumeAuto"));
  expect(pf.setForwardingPaused).toHaveBeenCalledWith("s1", false);
});

test("pause is greyed on a host that forwards nothing by itself", () => {
  h.detected = [3000];
  render(<MobileActiveTunnels />);
  expect(screen.getByText("terminal.ports.pauseAuto").closest("button")!.disabled).toBe(true);
});

test("a forwarded detected port carries no origin badge", () => {
  h.tunnels = [{ ...autoTunnel(3000), origin: { type: "detected" } }];
  render(<MobileActiveTunnels />);
  expect(screen.queryByText("portForwarding.activeTunnels.auto")).toBeNull();
  expect(screen.queryByText("portForwarding.activeTunnels.adHoc")).toBeNull();
});
