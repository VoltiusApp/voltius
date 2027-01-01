// @vitest-environment jsdom
import { describe, test, expect, vi, beforeEach, afterEach } from "vitest";
import type { Connection } from "@/types";
import { useHostCommandSettingsStore } from "@/stores/hostCommandSettingsStore";

const own = { id: "c1", name: "box", host: "10.0.0.1", port: 22, username: "u", connection_type: "ssh", vault_id: "personal",
  login_scripts: [{ id: "1", expect: "\\$ ", send: "tmux a" }] } as unknown as Connection;

const answers = own.login_scripts;
const olt = { id: "t1", name: "olt", host: "10.0.0.5", port: 23, username: "admin", connection_type: "telnet", login_scripts: answers } as unknown as Connection;
const console1 = { id: "p1", name: "console", host: "", port: 0, connection_type: "serial", serial_port: "COM3", terminal_encoding: "gbk", login_scripts: answers } as unknown as Connection;

const h = vi.hoisted(() => ({
  telnetConnect: vi.fn(async (_c: unknown, _id: string) => {}),
  serialConnect: vi.fn(async (_p: unknown) => ({ dtr: true, rts: true })),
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
vi.mock("@/services/telnet", () => ({
  telnetConnect: h.telnetConnect,
  telnetDisconnect: vi.fn(async () => { h.order.push("close"); }),
}));
vi.mock("@/services/serial", () => ({
  serialConnect: h.serialConnect,
  serialDisconnect: vi.fn(async () => {}),
  serialSetLine: vi.fn(),
}));
vi.mock("./toggleSettingsStore", async (orig) => {
  const actual = await orig<typeof import("./toggleSettingsStore")>();
  return { ...actual, getToggle: (id: string) => id === "telnet" || actual.getToggle(id as never) };
});
vi.mock("@/services/credentials", () => ({
  resolveConnectionCredentials: vi.fn(async () => ({ username: "u", password: "pw" })),
  resolveJumpHosts: vi.fn(async () => []),
}));
vi.mock("@/stores/connectionStore", () => ({
  useConnectionStore: { getState: () => ({ connections: [own, olt, console1], teamConnections: {}, setLastUsed: vi.fn(async () => {}) }) },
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
  h.telnetConnect.mockImplementation(async () => { h.order.push("dial"); });
  h.serialConnect.mockImplementation(async () => { h.order.push("open"); return { dtr: true, rts: true }; });
  h.run.start.mockImplementation(() => { h.order.push("start"); });
  useSessionStore.setState({ sessions: [], activeSessionId: null });
});

describe("SSH login scripts", () => {
  test("type the password the session signed in with", async () => {
    const { resolveConnectionCredentials } = await import("@/services/credentials");
    vi.mocked(resolveConnectionCredentials).mockResolvedValueOnce({ username: "other", password: "other-pw" });
    own.login_steps = [{ id: "2", expect: "assword:", send: "", source: "password" }];
    try {
      await useSessionStore.getState().connect("c1");
      await settle();
      expect(h.arm.mock.calls[0][1]).toEqual([expect.objectContaining({ send: "other-pw" })]);
      expect(resolveConnectionCredentials).toHaveBeenCalledTimes(1);

      // Signing in as someone else on a retry isn't saved with the host.
      const id = useSessionStore.getState().sessions[0].id;
      await useSessionStore.getState().retryConnect(id, { username: "x", password: "typed-pw" }, false);
      expect(h.arm.mock.lastCall![1]).toEqual([expect.objectContaining({ send: "typed-pw" })]);
    } finally {
      own.login_steps = undefined;
    }
  });

  test("subscribes before dialing, then starts after the pre-command", async () => {
    const id = await useSessionStore.getState().connect("c1");
    await settle();
    expect(h.order).toEqual(["arm", "dial", "pre", "start"]);
    expect(h.arm).toHaveBeenCalledWith(expect.objectContaining({ id, type: "ssh" }), own.login_scripts, undefined, "box");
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

/** A Telnet tab whose first dial hangs until `failFirst`. */
async function hangingDial() {
  let failFirst: (e: Error) => void = () => {};
  h.telnetConnect.mockImplementationOnce(() => new Promise<void>((_, reject) => { failFirst = reject; }));
  void useSessionStore.getState().connect("t1");
  await settle();
  return { id: useSessionStore.getState().sessions[0].id, failFirst };
}

describe("Telnet login scripts", () => {
  test("type the saved login where an answer asks for it", async () => {
    const steps = [{ id: "1", expect: "sername:", send: "", source: "username" }, { id: "2", expect: "assword:", send: "", source: "password" }];
    olt.login_steps = steps as Connection["login_steps"];
    try {
      await useSessionStore.getState().connect("t1");
      expect(h.arm.mock.calls[0][1].map((s: { send: string }) => s.send)).toEqual(["u", "pw"]);
      // The host itself keeps no password.
      expect(steps.map((s) => s.send)).toEqual(["", ""]);
    } finally {
      olt.login_steps = undefined;
    }
  });

  test.each([
    ["tab", olt, (id: string) => useSessionStore.getState().disconnect(id)],
    ["serial port", console1, (id: string) => useSessionStore.getState().closeSerialPort(id)],
  ])("a %s closed while the saved values are read never starts its answers", async (_what, conn, close) => {
    conn.login_steps = [{ id: "2", expect: "assword:", send: "", source: "password" }];
    let answer: (v: { username: string; password: string }) => void = () => {};
    const { resolveConnectionCredentials } = await import("@/services/credentials");
    vi.mocked(resolveConnectionCredentials).mockImplementationOnce(() => new Promise((r) => { answer = r as typeof answer; }));
    try {
      void useSessionStore.getState().connect(conn.id);
      await settle();
      await close(useSessionStore.getState().sessions[0].id);
      answer({ username: "u", password: "pw" });
      await settle();
      expect(h.run.start).not.toHaveBeenCalled();
    } finally {
      conn.login_steps = undefined;
    }
  });

  test("listen before the dial and start once it is up, on every reconnect too", async () => {
    const id = await useSessionStore.getState().connect("t1");
    await settle();
    expect(h.order).toEqual(["arm", "dial", "start"]);
    expect(h.arm).toHaveBeenCalledWith(expect.objectContaining({ id, type: "telnet" }), answers, undefined, "olt");
    h.order = [];
    await useSessionStore.getState().reconnect(id);
    await useSessionStore.getState().reconnectAttempt(id);
    // The old connection's last output must not reach the new run.
    expect(h.order).toEqual(["close", "arm", "dial", "start", "close", "arm", "dial", "start"]);
  });

  test("a slow dial that fails late leaves the answers of the reconnect alone", async () => {
    const { id, failFirst } = await hangingDial();
    const second = { start: vi.fn(), cancel: vi.fn() };
    h.arm.mockImplementationOnce(async () => second);
    const again = useSessionStore.getState().reconnect(id);
    await settle();
    failFirst(new Error("timed out"));
    await again;
    await settle();
    expect(second.start).toHaveBeenCalledTimes(1);
    expect(second.cancel).not.toHaveBeenCalled();
    expect(useSessionStore.getState().sessions[0].status).toBe("connected");
  });

  test("a tab closed while its reconnect waits is not dialled again", async () => {
    const { id, failFirst } = await hangingDial();
    const again = useSessionStore.getState().reconnect(id);
    await useSessionStore.getState().disconnect(id);
    failFirst(new Error("Connection cancelled."));
    await again;
    expect(h.telnetConnect).toHaveBeenCalledTimes(1);
  });

  test("a failed dial cancels them", async () => {
    h.telnetConnect.mockRejectedValueOnce(new Error("refused"));
    await useSessionStore.getState().connect("t1");
    await settle();
    expect(h.run.start).not.toHaveBeenCalled();
    expect(h.run.cancel).toHaveBeenCalled();
  });
});

describe("serial login scripts", () => {
  test("follow the pre-command every time the port opens", async () => {
    const id = await useSessionStore.getState().connect("p1");
    await settle();
    const opened = ["arm", "open", "pre", "start"];
    expect(h.order).toEqual(opened);
    expect(h.arm).toHaveBeenCalledWith(expect.objectContaining({ id, type: "serial" }), answers, "gbk", "console");
    expect(useSessionStore.getState().sessions[0].encoding).toBe("gbk");
    h.order = [];
    await useSessionStore.getState().reconnect(id);
    await settle();
    await useSessionStore.getState().reconnectAttempt(id);
    await settle();
    expect(h.order).toEqual([...opened, ...opened]);
  });

  test("stop when the port is closed", async () => {
    const id = await useSessionStore.getState().connect("p1");
    await settle();
    await useSessionStore.getState().closeSerialPort(id);
    expect(h.run.cancel).toHaveBeenCalled();
  });

  test("a tab closed before the port opens leaves it closed", async () => {
    h.arm.mockImplementationOnce(async () => {
      useSessionStore.setState({ sessions: [], activeSessionId: null });
      return h.run;
    });
    await useSessionStore.getState().connect("p1");
    await settle();
    expect(h.serialConnect).not.toHaveBeenCalled();
    expect(h.run.cancel).toHaveBeenCalled();
  });
});

describe("global session pre-command", () => {
  const saved = () => ({ scripts: own.login_scripts, mode: own.pre_command_mode, pre: own.pre_command });
  const restore = (before: ReturnType<typeof saved>) => {
    own.login_scripts = before.scripts;
    own.pre_command_mode = before.mode;
    own.pre_command = before.pre;
  };

  beforeEach(() => {
    useHostCommandSettingsStore.setState({ globalPreCommand: "cd /srv" });
  });

  afterEach(() => {
    useHostCommandSettingsStore.setState({ globalPreCommand: "" });
  });

  test("an inheriting host dials with the global command and probes for a fresh shell", async () => {
    const before = saved();
    own.login_scripts = undefined;
    own.pre_command = undefined;
    own.pre_command_mode = undefined;
    try {
      await useSessionStore.getState().connect("c1");
      await settle();
      expect(h.sshConnect).toHaveBeenCalledWith(
        expect.objectContaining({ preCommand: "cd /srv", needFreshShell: true }),
      );
    } finally {
      restore(before);
    }
  });

  test("a host set to custom dials with its own command, not the global one", async () => {
    const before = saved();
    own.login_scripts = undefined;
    own.pre_command = "uptime";
    own.pre_command_mode = "custom";
    try {
      await useSessionStore.getState().connect("c1");
      await settle();
      expect(h.sshConnect).toHaveBeenCalledWith(
        expect.objectContaining({ preCommand: "uptime", needFreshShell: true }),
      );
    } finally {
      restore(before);
    }
  });
});
