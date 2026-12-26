// @vitest-environment jsdom
import { describe, test, expect, vi, beforeEach, afterEach } from "vitest";

const h = vi.hoisted(() => ({ openLocalCommandTab: vi.fn(async (_spec: unknown) => "local-1") }));
vi.mock("@/services/localCommandTab", () => ({ openLocalCommandTab: h.openLocalCommandTab }));
vi.mock("@/hooks/useTerminal", () => ({
  readTerminalSnapshot: vi.fn(() => ""),
  readTerminalSelection: vi.fn(() => ""),
}));

import { loadPlugin, unloadPlugin } from "./runtime";
import type { PluginAPI, PluginManifest, PluginRegisterFn } from "./api";

const manifest = (perms: string[]): PluginManifest => ({ id: "t", name: "T", version: "1", permissions: perms });
let captured: PluginAPI;
const register: PluginRegisterFn = (api) => { captured = api; };
const spec = { program: "/usr/bin/sftp", args: ["-i", "{keyFile}", "host"], afterSessionId: "s1", keyFromConnectionId: "c1" };

beforeEach(() => vi.clearAllMocks());
afterEach(() => { try { unloadPlugin("t"); } catch { /* noop */ } });

describe("sessions.openLocalCommand", () => {
  test("requires the gated local:exec permission", () => {
    loadPlugin(manifest([]), register, true, false);
    expect(() => captured.sessions.openLocalCommand(spec)).toThrow(/requires permission "local:exec"/);
    expect(h.openLocalCommandTab).not.toHaveBeenCalled();
  });

  test("requires the gated local:key permission when a connection key is requested", () => {
    loadPlugin(manifest(["local:exec"]), register, true, false);
    expect(() => captured.sessions.openLocalCommand(spec)).toThrow(/requires permission "local:key"/);
    expect(h.openLocalCommandTab).not.toHaveBeenCalled();
  });

  test("passes the spec through and resolves to the session id", async () => {
    loadPlugin(manifest(["local:exec", "local:key"]), register, true, false);
    await expect(captured.sessions.openLocalCommand(spec)).resolves.toBe("local-1");
    expect(h.openLocalCommandTab).toHaveBeenCalledWith(spec);
  });

  test("opens a command without a key with only local:exec", async () => {
    loadPlugin(manifest(["local:exec"]), register, true, false);
    const plain = { program: "/usr/bin/sftp", args: ["host"] };
    await expect(captured.sessions.openLocalCommand(plain)).resolves.toBe("local-1");
    expect(h.openLocalCommandTab).toHaveBeenCalledWith(plain);
  });

  test("refuses once the plugin is unloaded", () => {
    loadPlugin(manifest(["local:exec"]), register, true, false);
    unloadPlugin("t");
    expect(() => captured.sessions.openLocalCommand({ program: "/usr/bin/sftp" })).toThrow(/disabled or unloaded/);
    expect(h.openLocalCommandTab).not.toHaveBeenCalled();
  });

  test("snapshots the spec before the gated checks", () => {
    loadPlugin(manifest(["local:exec"]), register, true, false);
    const live = { program: "/usr/bin/sftp", args: ["-i", "{keyFile}", "host"] } as Record<string, unknown>;
    captured.sessions.openLocalCommand(live as never);
    live.keyFromConnectionId = "c1";
    (live.args as string[]).push("mutated");
    const passed = h.openLocalCommandTab.mock.calls[0][0] as { keyFromConnectionId?: string; args: string[] };
    expect(passed.keyFromConnectionId).toBeUndefined();
    expect(passed.args).toEqual(["-i", "{keyFile}", "host"]);
  });
});
