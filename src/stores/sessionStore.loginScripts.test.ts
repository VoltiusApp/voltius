// @vitest-environment jsdom
import { describe, test, expect, vi, beforeEach } from "vitest";
import type { Connection } from "@/types";

const own = { id: "c1", name: "box", host: "10.0.0.1", port: 22, username: "u", connection_type: "ssh", vault_id: "personal",
  login_scripts: [{ id: "1", expect: "\\$ ", send: "tmux a" }] } as unknown as Connection;

const h = vi.hoisted(() => ({
  order: [] as string[],
  run: { start: vi.fn(), cancel: vi.fn() },
  arm: vi.fn(),
  sshConnect: vi.fn(async () => { h.order.push("dial"); return true; }),
  runHostCommand: vi.fn(async () => { h.order.push("pre"); }),
}));

vi.mock("@/services/ssh", () => ({
  sshConnect: h.sshConnect,
  sshDisconnect: vi.fn(async () => true),
  sshDisconnectForReconnect: vi.fn(async () => {}),
  sshDetectDistro: vi.fn(async () => null),
  sshSendInput: vi.fn(async () => {}),
}));
vi.mock("@/services/credentials", () => ({
  resolveConnectionCredentials: vi.fn(async () => ({ username: "u", password: "pw" })),
  resolveJumpHosts: vi.fn(async () => []),
}));
vi.mock("@/stores/connectionStore", () => ({
  useConnectionStore: { getState: () => ({ connections: [own], teamConnections: {}, setLastUsed: vi.fn(async () => {}) }) },
  connectionToFormData: vi.fn(),
}));
vi.mock("./layoutStore", () => ({
  useLayoutStore: { getState: () => ({ setSplitTabActive: vi.fn(), removeSession: vi.fn() }) },
}));
vi.mock("@/services/hostCommandRun", () => ({ runHostCommand: h.runHostCommand }));
vi.mock("@/services/loginScriptRun", () => ({ armLoginScriptRun: h.arm }));
vi.mock("@/services/auditReporter", () => ({ reportAuditClientEvent: vi.fn() }));
vi.mock("@/services/auditContextResolver", () => ({ auditContextForVaultId: vi.fn(() => ({})) }));

import { useSessionStore } from "./sessionStore";

const settle = () => new Promise((r) => setTimeout(r, 0));

beforeEach(() => {
  vi.clearAllMocks();
  h.order = [];
  h.run = { start: vi.fn(), cancel: vi.fn() };
  h.arm.mockImplementation(async () => {
    h.order.push("arm");
    return h.run;
  });
  h.runHostCommand.mockImplementation(async () => { h.order.push("pre"); });
  h.sshConnect.mockImplementation(async () => { h.order.push("dial"); return true; });
  useSessionStore.setState({ sessions: [], activeSessionId: null });
});

describe("SSH login scripts", () => {
  test("subscribes before dialing, then starts after the pre-command", async () => {
    const id = await useSessionStore.getState().connect("c1");
    await settle();
    expect(h.order).toEqual(["arm", "dial", "pre"]);
    expect(h.arm).toHaveBeenCalledWith(id, own.login_scripts, undefined, "box");
    expect(h.sshConnect).toHaveBeenCalledWith(expect.objectContaining({ needFreshShell: true }));
    await vi.waitFor(() => expect(h.run.start).toHaveBeenCalledTimes(1));
    expect(h.run.cancel).not.toHaveBeenCalled();
  });

  test("re-arms and starts again on every reconnect, cancelling the previous run", async () => {
    const id = await useSessionStore.getState().connect("c1");
    await settle();
    await vi.waitFor(() => expect(h.run.start).toHaveBeenCalledTimes(1));
    const second = { start: vi.fn(), cancel: vi.fn() };
    h.arm.mockImplementationOnce(async () => { h.order.push("arm"); return second; });
    await useSessionStore.getState().reconnect(id);
    await vi.waitFor(() => expect(second.start).toHaveBeenCalledTimes(1));
    expect(h.run.cancel).toHaveBeenCalledTimes(1);
  });

  test("a reattach (freshShell false) skips login scripts and drops the armed listener", async () => {
    const id = await useSessionStore.getState().connect("c1");
    await settle();
    await vi.waitFor(() => expect(h.run.start).toHaveBeenCalledTimes(1));
    const attached = { start: vi.fn(), cancel: vi.fn() };
    h.arm.mockImplementationOnce(async () => attached);
    h.sshConnect.mockImplementationOnce(async () => { h.order.push("dial"); return false; });
    await useSessionStore.getState().reconnect(id);
    await vi.waitFor(() => expect(attached.cancel).toHaveBeenCalled());
    expect(attached.start).not.toHaveBeenCalled();
  });

  test("cancels the run when the tab closes and when dialing fails", async () => {
    const id = await useSessionStore.getState().connect("c1");
    await settle();
    await useSessionStore.getState().disconnect(id);
    expect(h.run.cancel).toHaveBeenCalled();

    const cancelled = { start: vi.fn(), cancel: vi.fn() };
    h.arm.mockImplementationOnce(async () => cancelled);
    h.sshConnect.mockRejectedValueOnce(new Error("refused"));
    await expect(useSessionStore.getState().connect("c1")).rejects.toThrow("refused");
    const sessions = useSessionStore.getState().sessions;
    const failed = sessions[sessions.length - 1];
    expect(failed?.status).toBe("error");
    expect(cancelled.cancel).toHaveBeenCalled();
  });
});
