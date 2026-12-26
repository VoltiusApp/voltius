// @vitest-environment jsdom
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { cleanup, renderHook } from "@testing-library/react";
import type { Connection, TerminalSession } from "@/types";

const setDetectPolicy = vi.hoisted(() => vi.fn(async (_id: string, _mode: string, _ports: unknown) => {}));
vi.mock("@/services/portForwardingTunnels", () => ({ setDetectPolicy }));
vi.mock("@/lib/invoke", () => ({ invoke: vi.fn(async () => undefined) }));

import { useConnectionStore } from "@/stores/connectionStore";
import { useConnectivitySettingsStore } from "@/stores/connectivitySettingsStore";
import { useSessionStore } from "@/stores/sessionStore";
import { resetPolicy, withPolicy } from "@/test/policy";
import { APPLY_DELAY_MS, useLiveDetectPolicy } from "./useLiveDetectPolicy";

const host = (over: Partial<Connection> = {}) => ({ id: "c1", name: "dev-box", ...over }) as Connection;
const session = (over: Partial<TerminalSession> = {}) =>
  ({ id: "s1", connectionId: "c1", connectionName: "dev-box", status: "connected", type: "ssh", ...over }) as TerminalSession;
const settle = () => vi.advanceTimersByTime(APPLY_DELAY_MS);

beforeEach(() => {
  vi.useFakeTimers();
  setDetectPolicy.mockClear();
  resetPolicy();
  useConnectivitySettingsStore.setState({ detectedPorts: "auto", forwardPorts: "" });
  useConnectionStore.setState({ connections: [host()], teamConnections: {} });
  useSessionStore.setState({ sessions: [session()] });
});
afterEach(() => {
  cleanup();
  useSessionStore.setState({ sessions: [] });
  resetPolicy();
  vi.useRealTimers();
});

test("a changed setting reaches connected hosts, once", () => {
  renderHook(() => useLiveDetectPolicy());
  settle();
  setDetectPolicy.mockClear();
  useConnectivitySettingsStore.setState({ detectedPorts: "off" });
  settle();
  expect(setDetectPolicy.mock.calls).toEqual([["s1", "off", []]]);
  useSessionStore.setState({ sessions: [session()] });
  settle();
  expect(setDetectPolicy).toHaveBeenCalledTimes(1);
});

test("a list being typed is applied when typing stops", () => {
  useConnectivitySettingsStore.setState({ detectedPorts: "selected" });
  renderHook(() => useLiveDetectPolicy());
  settle();
  setDetectPolicy.mockClear();
  for (const forwardPorts of ["8", "80", "808", "8080"]) {
    useConnectivitySettingsStore.setState({ forwardPorts });
    vi.advanceTimersByTime(APPLY_DELAY_MS / 2);
  }
  settle();
  expect(setDetectPolicy.mock.calls).toEqual([["s1", "selected", [[8080, 8080]]]]);
});

test("a host's own mode holds until a policy locks the setting", () => {
  useConnectionStore.setState({ connections: [host({ detected_ports: "ask" })] });
  renderHook(() => useLiveDetectPolicy());
  settle();
  expect(setDetectPolicy).toHaveBeenLastCalledWith("s1", "ask", []);
  withPolicy({ "appSettings.detectedPorts": "off" });
  settle();
  expect(setDetectPolicy).toHaveBeenLastCalledWith("s1", "off", []);
});

test("hosts that are not connected or not loaded are left alone", () => {
  useSessionStore.setState({ sessions: [session({ status: "connecting" }), session({ id: "s2", connectionId: "gone" })] });
  renderHook(() => useLiveDetectPolicy());
  settle();
  expect(setDetectPolicy).not.toHaveBeenCalled();
});
