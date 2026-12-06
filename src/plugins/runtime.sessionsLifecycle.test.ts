// @vitest-environment jsdom
import { describe, test, expect, vi, afterEach } from "vitest";

const connect = vi.fn(async () => {});
const disconnect = vi.fn(async () => {});
vi.mock("@/stores/sessionStore", () => ({
  useSessionStore: { getState: () => ({ sessions: [], connect, disconnect }) },
}));
const closeSessionTabs = vi.fn((_ids: string[]) => ({ closed: [] as string[], kept: [] as string[], asked: [] as string[], settled: Promise.resolve() }));
vi.mock("@/services/closeSession", () => ({ closeSessionTabs: (ids: string[]) => closeSessionTabs(ids) }));
vi.mock("@/services/ssh", () => ({ sshSendInput: vi.fn(), onSshOutput: vi.fn(async () => () => {}) }));
vi.mock("@/services/local", () => ({ onLocalOutput: vi.fn(async () => () => {}) }));
vi.mock("@/services/serial", () => ({ onSerialOutput: vi.fn(async () => () => {}) }));
vi.mock("@/hooks/useTerminal", () => ({
  readTerminalSnapshot: vi.fn(() => ""),
  readTerminalSelection: vi.fn(() => ""),
}));

import { loadPlugin, unloadPlugin } from "./runtime";
import type { PluginManifest, PluginRegisterFn } from "./api";

let api: import("./api").PluginAPI;
const register: PluginRegisterFn = (a) => { api = a; };
const m = (perms: string[]): PluginManifest => ({ id: "sl", name: "SL", version: "1", permissions: perms });
afterEach(() => { try { unloadPlugin("sl"); } catch { /* noop */ } vi.clearAllMocks(); });

describe("sessions open/close", () => {
  test("open with sessions:write calls store.connect", async () => {
    loadPlugin(m(["sessions:write"]), register, true, false);
    await api.sessions.open("conn-1");
    expect(connect).toHaveBeenCalledWith("conn-1", undefined);
  });

  test("close with sessions:write closes the tab through the guarded close", async () => {
    loadPlugin(m(["sessions:write"]), register, true, false);
    await api.sessions.close("sess-1");
    expect(closeSessionTabs).toHaveBeenCalledWith(["sess-1"]);
  });

  test("close resolves only once the session's teardown has settled", async () => {
    let release!: () => void;
    const settled = new Promise<void>((resolve) => { release = resolve; });
    closeSessionTabs.mockReturnValueOnce({ closed: ["sess-1"], kept: [], asked: [], settled });
    loadPlugin(m(["sessions:write"]), register, true, false);
    let done = false;
    const closing = api.sessions.close("sess-1").then(() => { done = true; });
    await Promise.resolve();
    expect(done).toBe(false);
    release();
    await closing;
    expect(done).toBe(true);
  });

  test("close rejects with transaction_open when the user is asked about an open transaction", async () => {
    closeSessionTabs.mockReturnValueOnce({ closed: [], kept: ["sess-1"], asked: ["sess-1"], settled: Promise.resolve() });
    loadPlugin(m(["sessions:write"]), register, true, false);
    await expect(api.sessions.close("sess-1")).rejects.toThrow(/^transaction_open:/);
  });

  test("close rejects with tab_locked when the tab is locked", async () => {
    closeSessionTabs.mockReturnValueOnce({ closed: [], kept: ["sess-1"], asked: [], settled: Promise.resolve() });
    loadPlugin(m(["sessions:write"]), register, true, false);
    await expect(api.sessions.close("sess-1")).rejects.toThrow(/^tab_locked:/);
  });

  test("open without sessions:write throws", async () => {
    loadPlugin(m([]), register, true, false);
    await expect(api.sessions.open("conn-1")).rejects.toThrow(/requires permission/);
    expect(connect).not.toHaveBeenCalled();
  });
});
