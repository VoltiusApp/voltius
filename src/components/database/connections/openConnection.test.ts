// @vitest-environment jsdom
import { afterEach, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";
import i18n from "@/i18n";
import type { SavedConnection } from "@/lib/database/profiles";
import { useConnectionStore } from "@/stores/connectionStore";
import { useSessionStore } from "@/stores/sessionStore";
import type { Connection, TerminalSession } from "@/types";

const h = vi.hoisted(() => ({ connect: vi.fn(), identity: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(async () => undefined) }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(async () => () => {}) }));
vi.mock("@tauri-apps/api/window", () => ({ getCurrentWindow: () => ({}) }));
vi.mock("@/lib/database/client", () => ({ connect: h.connect }));
vi.mock("@/lib/database/identities", () => ({ identityPassword: h.identity }));

import {
  engineIcon,
  environmentColor,
  ensureSshSession,
  openSavedConnection,
  PasswordRequiredError,
  SSH_ROUTE_TIMEOUT_MS,
  type OpenStep,
} from "./openConnection";
import { readRecent, resetRecentCache } from "./recent";

const scope = '["personal"]';
const row: SavedConnection = {
  scope,
  id: "p1",
  revision: 1,
  name: "Shop",
  profile: { engine: "postgresql", host: "10.0.0.5", port: 5432, database: "shop", user: "app" },
  sshHost: "",
  identityId: null,
  sqliteFile: null,
  hasPassword: true,
  hasClientKey: false,
  meta: { environment: "", color: "", readOnly: false, folder: "", tags: [] },
};
const bastion = { id: "bastion", name: "Bastion", host: "b.example", port: 22, username: "ops", tags: [] } as unknown as Connection;
const session = { id: "db-session", name: "shop", engine: "postgresql", writable: true, database: "shop", serverVersion: "PostgreSQL 16" };

function sshSession(id: string, status: TerminalSession["status"], extra: Partial<TerminalSession> = {}): TerminalSession {
  return { id, connectionId: "bastion", connectionName: "Bastion", status, type: "ssh", ...extra };
}

function patchSession(id: string, patch: Partial<TerminalSession>) {
  useSessionStore.setState((s) => ({ sessions: s.sessions.map((x) => (x.id === id ? { ...x, ...patch } : x)) }));
}

beforeAll(async () => {
  await i18n.changeLanguage("en");
});

beforeEach(() => {
  vi.resetAllMocks();
  localStorage.clear();
  resetRecentCache();
  h.connect.mockResolvedValue(session);
  useConnectionStore.setState({ connections: [bastion], teamConnections: {} });
  useSessionStore.setState({ sessions: [], activeSessionId: null });
});
afterEach(() => vi.useRealTimers());

describe("openSavedConnection", () => {
  test("uses the vault password, opens writable and records the profile as recent", async () => {
    const opened = await openSavedConnection(row, { databaseOverride: "other" });
    expect(opened).toBe(session);
    expect(h.connect).toHaveBeenCalledWith(row.profile, "", "", true, row, { databaseOverride: "other" });
    expect(readRecent()[0].key).toBe(JSON.stringify([scope, "p1"]));
  });

  test("resolves a keychain identity on every open", async () => {
    h.identity.mockResolvedValue("rotated");
    await openSavedConnection({ ...row, hasPassword: false, identityId: "id1" });
    expect(h.identity).toHaveBeenCalledWith(scope, "id1");
    expect(h.connect.mock.calls[0][1]).toBe("rotated");
  });

  test("asks for a password when none is stored, and accepts an empty one when given", async () => {
    const bare = { ...row, hasPassword: false };
    await expect(openSavedConnection(bare)).rejects.toBeInstanceOf(PasswordRequiredError);
    expect(h.connect).not.toHaveBeenCalled();
    await openSavedConnection(bare, { password: "" });
    expect(h.connect.mock.calls[0][1]).toBe("");
  });

  test("a read-only profile never opens writable", async () => {
    const readOnly = { ...row, meta: { ...row.meta, readOnly: true } };
    await openSavedConnection(readOnly, { writable: true });
    expect(h.connect.mock.calls[0][3]).toBe(false);
    await openSavedConnection(row, { writable: false });
    expect(h.connect.mock.calls[1][3]).toBe(false);
  });

  test("reuses an open SSH session for the route", async () => {
    useSessionStore.setState({ sessions: [sshSession("ssh-1", "connected")] });
    const connect = vi.fn();
    useSessionStore.setState({ connect });
    await openSavedConnection({ ...row, sshHost: "bastion" });
    expect(connect).not.toHaveBeenCalled();
    expect(h.connect.mock.calls[0][2]).toBe("ssh-1");
  });

  test("connects the SSH route in the background and reports progress", async () => {
    const connect = vi.fn(async (id: string, options?: { background?: boolean }) => {
      expect([id, options]).toEqual(["bastion", { background: true }]);
      useSessionStore.setState((s) => ({ sessions: [...s.sessions, sshSession("ssh-2", "connecting")] }));
      setTimeout(() => patchSession("ssh-2", { status: "connected" }), 5);
      return "ssh-2";
    });
    useSessionStore.setState({ connect });
    const steps: OpenStep[] = [];
    await openSavedConnection({ ...row, sshHost: "bastion" }, { onProgress: (s) => steps.push(s) });
    expect(steps).toEqual([{ kind: "ssh", host: "Bastion" }, { kind: "database" }]);
    expect(h.connect.mock.calls[0][2]).toBe("ssh-2");
  });
});

describe("ensureSshSession", () => {
  test("fails clearly when the SSH host is gone", async () => {
    await expect(ensureSshSession("missing")).rejects.toThrow(/no longer exists/);
  });

  test("waits for a session that is already connecting and reports its error", async () => {
    useSessionStore.setState({ sessions: [sshSession("ssh-3", "connecting")] });
    const pending = ensureSshSession("bastion");
    patchSession("ssh-3", { status: "error", errorMessage: "Host key mismatch" });
    await expect(pending).rejects.toThrow("The SSH route via Bastion failed: Host key mismatch");
  });

  test("times out when the route never connects", async () => {
    vi.useFakeTimers();
    useSessionStore.setState({ connect: vi.fn(() => new Promise<string>(() => {})) });
    const pending = ensureSshSession("bastion");
    const assertion = expect(pending).rejects.toThrow(/did not connect within 45 s/);
    await vi.advanceTimersByTimeAsync(SSH_ROUTE_TIMEOUT_MS + 1);
    await assertion;
  });

  test("wraps a failed connect", async () => {
    useSessionStore.setState({ connect: vi.fn(async () => Promise.reject(new Error("auth failed"))) });
    await expect(ensureSshSession("bastion")).rejects.toThrow("The SSH route via Bastion failed: auth failed");
  });
});

describe("engine and environment helpers", () => {
  test("logos and colors", () => {
    expect(engineIcon("postgresql")).toBe("devicon-plain:postgresql");
    expect(engineIcon("sqlserver")).toBe("devicon-plain:microsoftsqlserver");
    expect(engineIcon("mariadb")).toBe("lucide:database");
    expect(environmentColor("production")).toBe("#e5484d");
    expect(environmentColor("test", "#abcdef")).toBe("#abcdef");
    expect(environmentColor("staging", "javascript:alert(1)")).toBe("#f5a524");
    expect(environmentColor("")).toBeUndefined();
  });
});
