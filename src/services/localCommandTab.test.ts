// @vitest-environment jsdom
import { beforeEach, describe, expect, test, vi } from "vitest";
import type { Connection, Identity, SshKey } from "@/types";

const h = vi.hoisted(() => ({
  connection: null as Connection | null,
  exists: ((_path: string) => true) as (path: string) => boolean,
  creds: { username: "alice", privateKey: "KEY" } as { username: string; privateKey?: string; identityId?: string; keyId?: string },
  localConnect: vi.fn(async (..._a: unknown[]) => "/usr/bin/sftp"),
  agentSocket: undefined as string | undefined,
  can: ((_p: string, _v: string, _o?: string) => true) as (permission: string, vaultId: string, objectId?: string) => boolean,
}));

vi.mock("@/i18n", () => ({ default: { t: (key: string) => key } }));
vi.mock("@/services/permissionsFromStores", () => ({
  canFromStoresAsync: async () => (p: string, v: string, o?: string) => h.can(p, v, o),
}));
vi.mock("@/services/credentials", () => ({ resolveConnectionCredentials: async () => h.creds }));
vi.mock("@/services/sshAgent", () => ({ sshAgentSocket: async () => h.agentSocket }));
vi.mock("@/stores/connectionStore", () => ({ findAnyConnection: (id: string) => (h.connection?.id === id ? h.connection : undefined) }));
vi.mock("@/services/local", () => ({
  localConnect: (...a: unknown[]) => h.localConnect(...a),
  localDisconnect: vi.fn(async () => undefined),
  localProgramExists: async (path: string) => h.exists(path),
  policyShell: async (s: string | undefined) => s,
}));

import { agentKeyMaterial } from "@/services/credentialLogic";
import { KEY_FILE_PLACEHOLDER, openLocalCommandTab } from "./localCommandTab";
import { useSessionStore } from "@/stores/sessionStore";
import { useLayoutStore } from "@/stores/layoutStore";
import { useUIStore } from "@/stores/uiStore";
import { useIdentityStore } from "@/stores/identityStore";
import { useKeyStore } from "@/stores/keyStore";

const connection = (over: Partial<Connection> = {}): Connection => ({
  id: "c1", name: "prod", host: "example.com", port: 2222, username: "alice", auth_type: "key",
  tags: [], created_at: "", last_used_at: null, vault_id: "v1", updated_at: "", clocks: {}, ...over,
});

beforeEach(() => {
  h.connection = connection();
  h.exists = () => true;
  h.creds = { username: "alice", privateKey: "KEY" };
  h.can = () => true;
  h.agentSocket = undefined;
  h.localConnect.mockClear();
  useIdentityStore.setState({ identities: [], teamIdentities: {} });
  useKeyStore.setState({ keys: [], teamKeys: {} });
  useSessionStore.setState({
    sessions: [{ id: "ssh1", connectionId: "c1", connectionName: "prod", status: "connected", type: "ssh" }],
    activeSessionId: "ssh1",
  });
  useLayoutStore.setState({ splitTabs: [], activeSplitTabId: null, root: null, splitTabActive: false, titlebarOrder: ["session:ssh1"], pinnedKeys: [] });
  useUIStore.setState({ activeNav: "hosts", sftpPanelOpen: true });
});

describe("openLocalCommandTab", () => {
  test("a host on the SSH agent leaves no key file and no key argument", async () => {
    h.creds = { username: "alice", privateKey: agentKeyMaterial({}) };
    await openLocalCommandTab({ program: "/usr/bin/sftp", args: ["-i", KEY_FILE_PLACEHOLDER, "alice@example.com"], keyFromConnectionId: "c1" });
    const tab = useSessionStore.getState().sessions.find((x) => x.id !== "ssh1");
    expect(JSON.stringify(tab)).not.toContain("voltius-ssh-agent");
    expect(JSON.stringify(h.localConnect.mock.calls)).not.toContain("voltius-ssh-agent");
    expect(JSON.stringify(tab)).not.toContain(KEY_FILE_PLACEHOLDER);
  });

  test("a host on one key of the SSH agent hands over its public key, without secret rights", async () => {
    h.creds = { username: "alice", privateKey: agentKeyMaterial({ key: "ssh-ed25519 AAAAC3" }) };
    h.can = () => false;
    const args = ["-i", KEY_FILE_PLACEHOLDER, "-oIdentitiesOnly=yes", "alice@example.com"];
    const id = await openLocalCommandTab({ program: "/usr/bin/sftp", args, keyFromConnectionId: "c1" });
    expect(h.localConnect).toHaveBeenCalledWith(id, expect.objectContaining({ args, keyContent: "ssh-ed25519 AAAAC3" }));
  });

  test.each([
    ["drops IdentitiesOnly along with the key file when any agent key will do", agentKeyMaterial({}), []],
    ["keeps IdentitiesOnly for a host without a key, so the agent can't use up its tries", undefined, ["-oIdentitiesOnly=yes"]],
  ])("%s", async (_name, privateKey, kept) => {
    h.creds = { username: "alice", privateKey };
    const id = await openLocalCommandTab({
      program: "/usr/bin/sftp",
      args: ["-oIdentitiesOnly=yes", "-i", KEY_FILE_PLACEHOLDER, "-oIdentitiesOnly=yes", "-P", "2222", "host"],
      keyFromConnectionId: "c1",
    });
    expect(h.localConnect).toHaveBeenCalledWith(id, expect.objectContaining({
      args: ["-oIdentitiesOnly=yes", ...kept, "-P", "2222", "host"], keyContent: undefined,
    }));
  });

  test.each([
    ["is handed to a program opened for a host", { keyFromConnectionId: "c1" }, { SSH_AUTH_SOCK: "/run/agent.sock" }],
    ["gives way to the one the caller names", { keyFromConnectionId: "c1", env: { SSH_AUTH_SOCK: "/other.sock" } }, { SSH_AUTH_SOCK: "/other.sock" }],
    ["stays out of a program opened without a host", {}, {}],
  ])("the agent set in Voltius %s", async (_name, spec, env) => {
    h.agentSocket = "/run/agent.sock";
    const id = await openLocalCommandTab({ program: "/usr/bin/sftp", args: ["host"], ...spec });
    expect(h.localConnect).toHaveBeenCalledWith(id, expect.objectContaining({ env }));
  });

  test("opens a local command tab after the source tab and activates it", async () => {
    const args = ["-oX", "-i", KEY_FILE_PLACEHOLDER, "alice@example.com"];
    const id = await openLocalCommandTab({
      program: "/usr/bin/sftp", args, env: { FOO: "bar" }, cwd: "/tmp", title: "sftp_prod",
      afterSessionId: "ssh1", keyFromConnectionId: "c1",
    });
    await new Promise((r) => setTimeout(r, 0));

    const session = useSessionStore.getState().sessions.find((s) => s.id === id)!;
    expect(session).toMatchObject({ type: "local", connectionName: "sftp_prod", localCommand: "/usr/bin/sftp", localArgs: args });
    expect(session.localShell).toBeUndefined();
    expect(useLayoutStore.getState().titlebarOrder).toEqual(["session:ssh1", `session:${id}`]);
    expect(useSessionStore.getState().activeSessionId).toBe(id);
    expect(useUIStore.getState().activeNav).toBe("terminal");
    expect(useUIStore.getState().sftpPanelOpen).toBe(false);
    expect(h.localConnect).toHaveBeenCalledWith(id, expect.objectContaining({
      shell: "/usr/bin/sftp", cwd: "/tmp", shellIntegration: false, args, env: { FOO: "bar" }, keyContent: "KEY",
    }));
  });

  test("drops -i {keyFile} when the connection has no private key material", async () => {
    h.creds = { username: "alice" };
    const id = await openLocalCommandTab({
      program: "/usr/bin/sftp", args: ["-oX", "-i", KEY_FILE_PLACEHOLDER, "-P", "2222", "alice@example.com"],
      afterSessionId: "ssh1", keyFromConnectionId: "c1",
    });
    const session = useSessionStore.getState().sessions.find((s) => s.id === id)!;
    expect(session.localArgs).toEqual(["-oX", "-P", "2222", "alice@example.com"]);
    expect(h.localConnect).toHaveBeenCalledWith(id, expect.objectContaining({
      shell: "/usr/bin/sftp", cwd: undefined, shellIntegration: false, args: session.localArgs!, env: {}, keyContent: undefined,
    }));
  });

  test("uses PATH for a bare program name without probing the filesystem", async () => {
    h.exists = () => false;
    const id = await openLocalCommandTab({ program: "sftp", args: ["h"] });
    expect(useSessionStore.getState().sessions.find((s) => s.id === id)?.connectionName).toBe("sftp");
  });

  test("rejects a missing executable and creates no session", async () => {
    h.exists = () => false;
    await expect(openLocalCommandTab({ program: "/missing/sftp" })).rejects.toThrow(/Executable not found/);
    expect(useSessionStore.getState().sessions).toHaveLength(1);
  });

  test("rejects malformed specs", async () => {
    await expect(openLocalCommandTab({ program: "  " })).rejects.toThrow(/program/);
    await expect(openLocalCommandTab({ program: "/bin/x", args: [1 as unknown as string] })).rejects.toThrow(/args/);
    await expect(openLocalCommandTab({ program: "/bin/x", env: { A: 1 as unknown as string } })).rejects.toThrow(/env/);
    await expect(openLocalCommandTab({ program: "/bin/x", keyFromConnectionId: "missing" })).rejects.toThrow(/Connection missing/);
  });

  test.each(["VIEW_SECRETS", "COPY_SECRETS"])("requires %s on the connection's vault for key material", async (missing) => {
    h.can = (permission) => permission !== missing;
    await expect(openLocalCommandTab({
      program: "/usr/bin/sftp", args: ["-i", KEY_FILE_PLACEHOLDER, "host"], keyFromConnectionId: "c1",
    })).rejects.toThrow(/secrets/);
    expect(h.localConnect).not.toHaveBeenCalled();
    expect(useSessionStore.getState().sessions).toHaveLength(1);
  });

  test("drops any argument carrying {keyFile} when there is no key material", async () => {
    h.creds = { username: "alice" };
    const id = await openLocalCommandTab({
      program: "/usr/bin/sftp",
      args: ["-oIdentityFile=" + KEY_FILE_PLACEHOLDER, "-i", KEY_FILE_PLACEHOLDER, "host"],
      keyFromConnectionId: "c1",
    });
    const session = useSessionStore.getState().sessions.find((s) => s.id === id)!;
    expect(session.localArgs).toEqual(["host"]);
  });

  test("checks both secret rights on the identity and key in their own vaults", async () => {
    h.creds = { username: "alice", privateKey: "KEY", identityId: "i1", keyId: "k1" };
    useIdentityStore.setState({
      identities: [{ id: "i1", username: "alice", key_id: "k1", vault_id: "team-i" } as unknown as Identity],
      teamIdentities: {},
    });
    useKeyStore.setState({ keys: [{ id: "k1", vault_id: "team-k" } as unknown as SshKey], teamKeys: {} });
    const asked: string[] = [];
    h.can = (permission, vaultId, objectId) => {
      asked.push(`${permission}:${vaultId}:${objectId}`);
      return !(permission === "VIEW_SECRETS" && objectId === "k1");
    };
    await expect(openLocalCommandTab({
      program: "/usr/bin/sftp", args: ["-i", KEY_FILE_PLACEHOLDER, "host"], keyFromConnectionId: "c1",
    })).rejects.toThrow(/secrets/);
    expect(asked).toContain("VIEW_SECRETS:team-i:i1");
    expect(asked).toContain("COPY_SECRETS:team-i:i1");
    expect(asked).toContain("VIEW_SECRETS:team-k:k1");
    expect(h.localConnect).not.toHaveBeenCalled();
  });

  test("allows a member's own identity and key even when the connection's own rules deny secrets", async () => {
    h.creds = { username: "alice", privateKey: "KEY", identityId: "i1", keyId: "k1" };
    useIdentityStore.setState({
      identities: [{ id: "i1", username: "alice", key_id: "k1", vault_id: "personal" } as unknown as Identity],
      teamIdentities: {},
    });
    useKeyStore.setState({ keys: [{ id: "k1", vault_id: "personal" } as unknown as SshKey], teamKeys: {} });
    h.can = (_permission, vaultId, objectId) => !(vaultId === "v1" && objectId === "c1");
    const id = await openLocalCommandTab({
      program: "/usr/bin/sftp", args: ["-i", KEY_FILE_PLACEHOLDER, "host"], keyFromConnectionId: "c1",
    });
    expect(h.localConnect).toHaveBeenCalledWith(id, expect.objectContaining({
      shell: "/usr/bin/sftp", shellIntegration: false, args: ["-i", KEY_FILE_PLACEHOLDER, "host"], env: {}, keyContent: "KEY",
    }));
  });

  test("does not pass key material when no argument uses {keyFile}", async () => {
    const id = await openLocalCommandTab({
      program: "/usr/bin/sftp", args: ["host"], keyFromConnectionId: "c1",
    });
    expect(h.localConnect).toHaveBeenCalledWith(id, expect.objectContaining({
      shell: "/usr/bin/sftp", shellIntegration: false, args: ["host"], env: {}, keyContent: undefined,
    }));
  });

  test("places the tab after a split tab's key when the source session is split", async () => {
    useLayoutStore.getState().createSplitTab("ssh1", "ssh2", "right");
    useSessionStore.setState((s) => ({ sessions: [...s.sessions, { id: "ssh2", connectionId: "c1", connectionName: "prod", status: "connected", type: "ssh" }] }));
    useLayoutStore.setState({ titlebarOrder: ["split:tab"] });
    const tabId = useLayoutStore.getState().splitTabs[0].id;
    useLayoutStore.setState({ titlebarOrder: [`split:${tabId}`] });
    const id = await openLocalCommandTab({ program: "/usr/bin/sftp", afterSessionId: "ssh2" });
    expect(useLayoutStore.getState().titlebarOrder).toEqual([`split:${tabId}`, `session:${id}`]);
  });
});
