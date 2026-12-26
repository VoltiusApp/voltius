import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Identity } from "@/types";

const h = vi.hoisted(() => ({
  send: vi.fn(async (_id: string, _type: string, _data: Uint8Array) => {}),
  toast: vi.fn(),
  focus: vi.fn(),
  scope: undefined as { cleanup: Set<() => void> } | undefined,
  duringRead: () => {},
  toasts: [] as { id: string }[],
  audit: vi.fn(),
  secrets: {} as Record<string, string>,
  locked: false,
  regions: [] as unknown[],
  asked: true,
  granted: new Set<string>(),
  controlled: true,
  connectionVault: undefined as string | undefined,
  identities: {} as Record<string, unknown>,
  login: { username: "deploy", password: "login-pw" } as { username: string; password?: string; identityId?: string },
  session: { id: "s1", type: "ssh", status: "connected", connectionId: "c1", connectionName: "web-01" },
}));

vi.mock("@/i18n", () => ({ default: { t: (k: string) => k } }));
vi.mock("@/hooks/useTerminal", () => ({ getCommandRegions: () => h.regions, cursorAtPasswordPrompt: () => h.asked, focusSession: h.focus }));
vi.mock("@/services/appToast", () => ({ appToast: h.toast }));
vi.mock("@/stores/notificationStore", () => ({ useNotificationStore: { getState: () => ({ dismissToast: (id: string) => { h.toasts = h.toasts.filter((t) => t.id !== id); } }) } }));
vi.mock("@/stores/terminalWindowStore", () => ({ sessionWindowScope: () => h.scope }));
vi.mock("@/services/auditContextResolver", () => ({ auditContextForVaultId: (id?: string) => ({ kind: "team", teamId: id ?? "personal" }) }));
vi.mock("@/services/auditReporter", () => ({ reportAuditClientEvent: h.audit }));
vi.mock("@/services/credentials", () => ({ resolveConnectionCredentials: async () => h.login }));
vi.mock("@/services/loadedIdentities", () => ({ findLoadedIdentity: (id: string) => h.identities[id] }));
vi.mock("@/services/permissionsFromStores", () => ({
  canFromStoresAsync: async () => (permission: string, vaultId: string) => vaultId === "personal" || h.granted.has(permission),
}));
vi.mock("@/services/vault", () => ({
  getSecret: async (key: string) => {
    h.duringRead();
    if (h.locked) throw new Error("locked");
    return h.secrets[key] ?? null;
  },
}));
vi.mock("@/services/sessionInput", () => ({ sendSessionInput: h.send }));
vi.mock("@/services/broadcast", () => ({ hasInputControl: () => h.controlled }));
vi.mock("@/stores/connectionStore", () => ({
  findAnyConnection: (id: string) => (id === "c1" ? { id, name: "web-01", host: "10.0.0.1", username: "deploy", vault_id: h.connectionVault } : undefined),
}));
vi.mock("@/stores/sessionStore", async () => {
  const { create } = await import("zustand");
  const store = create(() => ({ sessions: [h.session], activeSessionId: "s1" }));
  return { encodeSessionText: (_id: string, text: string) => new TextEncoder().encode(text), useSessionStore: Object.assign(store, { forWindow: () => store }) };
});

import { insertPassword, listPasswords } from "./passwordPicker";
import { encodeSudoPassword } from "./sudoPassword";
import { useSessionStore } from "@/stores/sessionStore";

const running = [{ promptLine: 0, input: null, outputLine: 1, endLine: null, exitCode: null, startedAt: 1, endedAt: null }];
const mine = { id: "i1", name: "Router", username: "admin" } as Identity;
const shared = { id: "i2", name: "Company", username: "ops", vault_id: "team-1" } as Identity;
const typed = () => h.send.mock.calls.map(([, , data]) => new TextDecoder().decode(data));
const setSession = (patch: Partial<typeof h.session>, activeSessionId = "s1") => {
  h.session = { ...h.session, ...patch };
  useSessionStore.setState({ sessions: [h.session] as never, activeSessionId });
};
const toastKeys = () => h.toast.mock.calls.map(([, message]) => message);

beforeEach(() => {
  vi.clearAllMocks();
  h.secrets = {
    "sudo_password:c1": encodeSudoPassword({ password: "sudo-pw", useLogin: false }),
    "identity:i1:password": "router-pw",
    "identity:i2:password": "company-pw",
  };
  h.toasts = [];
  h.scope = undefined;
  h.duringRead = () => {};
  h.toast.mockImplementation(() => {
    const id = crypto.randomUUID();
    h.toasts.push({ id });
    return id;
  });
  h.locked = false;
  h.regions = running;
  h.asked = true;
  h.granted = new Set(["VIEW_SECRETS", "COPY_SECRETS"]);
  h.controlled = true;
  h.connectionVault = undefined;
  h.identities = { i1: mine, i2: shared };
  h.login = { username: "deploy", password: "login-pw" };
  setSession({ type: "ssh", status: "connected" });
});

describe("listPasswords", () => {
  it("lists this host first, then the identities that have a password, never the passwords", async () => {
    delete h.secrets["identity:i1:password"];
    const entries = await listPasswords("s1", [mine, shared]);
    expect(entries.map((e) => e.ref)).toEqual([{ kind: "sudo" }, { kind: "login" }, { kind: "identity", id: "i2" }]);
    expect(JSON.stringify(entries)).not.toContain("-pw");
  });

  it("denies a team password without both View and Copy Secrets, even when this device does not hold it", async () => {
    h.granted = new Set(["VIEW_SECRETS"]);
    delete h.secrets["identity:i2:password"];
    const entries = await listPasswords("s1", [mine, shared]);
    expect(entries.map((e) => [e.name, e.denied])).toEqual([["web-01", false], ["web-01", false], ["Router", false], ["Company", true]]);
  });

  it("judges the login password by the identity it comes from", async () => {
    h.granted = new Set();
    h.login = { username: "ops", password: "company-pw", identityId: "i2" };
    h.secrets["sudo_password:c1"] = encodeSudoPassword({ password: "", useLogin: true });
    const entries = await listPasswords("s1", []);
    expect(entries.map((e) => [e.ref.kind, e.denied])).toEqual([["sudo", true], ["login", true]]);
  });

  it("offers no sudo password outside SSH", async () => {
    setSession({ type: "telnet" });
    expect((await listPasswords("s1", [])).map((e) => e.ref.kind)).toEqual(["login"]);
  });

  it("rejects when the vault cannot be read, rather than looking empty", async () => {
    h.locked = true;
    h.login = { username: "deploy" };
    await expect(listPasswords("s1", [mine])).rejects.toThrow("locked");
  });
});

describe("insertPassword", () => {
  it("types the password with Enter, or alone", async () => {
    await insertPassword("s1", { kind: "sudo" }, true);
    await insertPassword("s1", { kind: "identity", id: "i1" }, false);
    expect(typed()).toEqual(["sudo-pw\r", "router-pw"]);
  });

  it("reports the use of a team password to the team", async () => {
    await insertPassword("s1", { kind: "identity", id: "i2" }, true);
    expect(h.audit).toHaveBeenCalledWith({ kind: "team", teamId: "team-1" }, "secret.viewed", expect.objectContaining({ target_type: "identity", target_id: "i2" }));
    expect(JSON.stringify(h.audit.mock.calls)).not.toContain("company-pw");
  });

  it("checks the rights again when picked", async () => {
    h.granted = new Set(["VIEW_SECRETS"]);
    await insertPassword("s1", { kind: "identity", id: "i2" }, true);
    expect(h.send).not.toHaveBeenCalled();
    expect(toastKeys()).toEqual(["terminal.passwordPicker.denied"]);
  });

  it("types nothing at a shell prompt", async () => {
    h.regions = [{ ...running[0], endedAt: 2 }];
    await insertPassword("s1", { kind: "login" }, true);
    expect(h.send).not.toHaveBeenCalled();
    expect(toastKeys()).toEqual(["snippets.sudo.skipped.atPrompt"]);
  });

  it("asks first in a shell started inside this one, which shows its own prompt", async () => {
    h.asked = false;
    await insertPassword("s1", { kind: "sudo" }, true);
    expect(h.send).not.toHaveBeenCalled();
    expect(toastKeys()).toEqual(["terminal.passwordPicker.unknown"]);
  });

  it("says so when the terminal closed or disconnected meanwhile", async () => {
    setSession({ status: "disconnected" });
    await insertPassword("s1", { kind: "sudo" }, true);
    expect(h.send).not.toHaveBeenCalled();
    expect(toastKeys()).toEqual(["terminal.passwordPicker.notConnected"]);
  });

  it("keeps the use of my own sudo password on a team host out of the team's log", async () => {
    h.connectionVault = "team-1";
    h.granted = new Set();
    await insertPassword("s1", { kind: "sudo" }, true);
    expect(typed()).toEqual(["sudo-pw\r"]);
    expect(h.audit).toHaveBeenCalledWith({ kind: "team", teamId: "personal" }, "secret.viewed", expect.anything());
  });

  it("asks first when the shell reports nothing, and a prompt seen since then still wins", async () => {
    h.regions = [];
    await insertPassword("s1", { kind: "login" }, true);
    expect(h.send).not.toHaveBeenCalled();
    const { action } = h.toast.mock.calls[0][2] as { action: { onClick: () => void } };
    action.onClick();
    await vi.waitFor(() => expect(typed()).toEqual(["login-pw\r"]));

    h.send.mockClear();
    h.regions = [{ ...running[0], endedAt: 2 }];
    await insertPassword("s1", { kind: "login" }, true, true);
    expect(h.send).not.toHaveBeenCalled();
  });

  it("withdraws the question once the terminal is left or drops its connection", async () => {
    h.asked = false;
    h.scope = { cleanup: new Set() };
    const closeWindow = () => h.scope!.cleanup.forEach((run) => run());
    for (const leave of [() => setSession({}, "s2"), () => setSession({ status: "disconnected" }), closeWindow]) {
      setSession({ status: "connected" });
      await insertPassword("s1", { kind: "sudo" }, true);
      setSession({});
      expect(h.toasts).toHaveLength(1);
      leave();
      expect(h.toasts).toHaveLength(0);
      expect(h.scope.cleanup.size).toBe(0);
    }
  });

  it("answers a question once, and a newer pick withdraws an older question", async () => {
    h.asked = false;
    await Promise.all([insertPassword("s1", { kind: "sudo" }, true), insertPassword("s1", { kind: "sudo" }, true)]);
    expect(h.toasts).toHaveLength(1);
    expect(await insertPassword("s1", { kind: "login" }, true)).toBe(true);
    expect(h.toasts).toHaveLength(1);
    const { action } = h.toast.mock.calls[2][2] as { action: { onClick: () => void } };
    action.onClick();
    expect(h.toasts).toHaveLength(0);
    await vi.waitFor(() => expect(h.focus).toHaveBeenCalledWith("s1"));
    expect(typed()).toEqual(["login-pw\r"]);
  });

  it("asks nothing about a terminal that was left while the password was read", async () => {
    h.asked = false;
    h.duringRead = () => setSession({}, "s2");
    expect(await insertPassword("s1", { kind: "sudo" }, true)).toBe(false);
    expect(toastKeys()).toEqual(["terminal.passwordPicker.notSent"]);
  });

  it("reports neither success nor an audit event when someone else controls the terminal", async () => {
    h.controlled = false;
    await insertPassword("s1", { kind: "login" }, true);
    expect(h.send).not.toHaveBeenCalled();
    expect(h.audit).not.toHaveBeenCalled();
    expect(toastKeys()).toEqual(["terminal.passwordPicker.notSent"]);
  });
});
