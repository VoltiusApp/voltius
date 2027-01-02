// @vitest-environment jsdom
import { describe, test, expect, vi, beforeEach } from "vitest";
import type { PluginAPI, PluginManifest, PluginRegisterFn } from "./api";
import type { PluginConnectionSettings } from "./connectionSettings";

const stored = {
  id: "c1",
  name: "Oracle",
  host: "oracle.example",
  port: 22,
  username: "ubuntu",
  auth_type: "key",
  tags: ["ssh-config"],
  identity_id: "i1",
  key_id: "k1",
  folder_id: "f1",
  vault_id: "personal",
  jump_hosts: [],
  env_vars: [{ id: "e1", key: "TZ", value: "UTC" }],
  agent_forwarding: true,
  legacy_algorithms: true,
  pre_command: "tmux a",
  post_command: "exit",
  pre_snippet_id: "sn1",
  post_snippet_id: "sn2",
  ask_vars_each_time: true,
  terminal_encoding: "utf-8",
  ping_disabled: true,
  shell_integration: "on",
  keepalive_preset: "aggressive",
  login_steps: [{ id: "s1", expect: "assword:", send: "", source: "password" }],
  notes: "keep me",
};

const dbStored = {
  ...stored, id: "d1", tags: [], connection_type: "database", port: 5432,
  database: { engine: "postgres", database: "shop", read_only: true, ca_pem: "PEM" },
};

const knockStored = { ...stored, id: "k1", port_knock: { enabled: true } };

const updateConnection = vi.fn(async (_id: string, _data: Record<string, unknown>) => {});
vi.mock("@/services/connections", () => ({
  listConnections: vi.fn(async () => [stored, dbStored, knockStored]),
  updateConnection: (id: string, data: Record<string, unknown>) => updateConnection(id, data),
  saveConnection: vi.fn(async () => stored),
}));

const getSecret = vi.fn(async (_key: string): Promise<string | null> => null);
vi.mock("@/services/vault", async (original) => ({
  ...await original<typeof import("@/services/vault")>(),
  getSecret: (key: string) => getSecret(key),
}));

const { loadPlugin } = await import("./runtime");
const { useSshConfigStore } = await import("@/stores/sshConfigStore");

function load(id: string, permissions = ["connections:write"]): PluginAPI {
  let api!: PluginAPI;
  const manifest: PluginManifest = { id, name: id, version: "1", permissions };
  const register: PluginRegisterFn = (a) => { api = a; };
  loadPlugin(manifest, register, true, false);
  return api;
}

describe("api.connections.update", () => {
  beforeEach(() => updateConnection.mockClear());

  test("refuses a setting that does not apply to the host's type", async () => {
    const api = load("agent-unfit-update");
    await expect(api.connections.update("c1", { settings: { vnc: { view_only: true } } })).rejects.toThrow("vnc");
    expect(updateConnection).not.toHaveBeenCalled();
  });

  test("a partial update keeps every field it does not name", async () => {
    const api = load("agent-partial-update");
    await api.connections.update("c1", { host: "moved.example" });

    const [, payload] = updateConnection.mock.calls[0];
    expect(payload.host).toBe("moved.example");
    expect(payload).toMatchObject({
      folder_id: "f1",
      key_id: "k1",
      env_vars: stored.env_vars,
      login_steps: stored.login_steps,
      agent_forwarding: true,
      legacy_algorithms: true,
      pre_command: "tmux a",
      post_command: "exit",
      pre_snippet_id: "sn1",
      post_snippet_id: "sn2",
      ask_vars_each_time: true,
      terminal_encoding: "utf-8",
      ping_disabled: true,
      shell_integration: "on",
      keepalive_preset: "aggressive",
    });
  });

  test("port knocking is only turned on for a host with a saved sequence", async () => {
    const api = load("agent-knock");
    const settings = { port_knock: { enabled: true } };
    await expect(api.connections.update("c1", { settings })).rejects.toThrow(/knock sequence/);
    expect(updateConnection).not.toHaveBeenCalled();

    getSecret.mockResolvedValueOnce("7000/tcp");
    await api.connections.update("c1", { settings });
    expect(getSecret).toHaveBeenLastCalledWith("knock_sequence:c1");
    expect(updateConnection.mock.calls[0][1]).toMatchObject(settings);
  });

  test("a host that already knocks can be changed without reading its sequence", async () => {
    getSecret.mockClear();
    const settings = { port_knock: { enabled: true, delay_ms: 200 } };
    await load("agent-knock-on").connections.update("k1", { settings });
    expect(getSecret).not.toHaveBeenCalled();
    expect(updateConnection.mock.calls[0][1]).toMatchObject(settings);
  });

  test("a knock sequence that can't be read is not reported as missing", async () => {
    getSecret.mockRejectedValueOnce(new Error("locked"));
    await expect(load("agent-knock-unread").connections.update("c1", { settings: { port_knock: { enabled: true } } }))
      .rejects.toThrow(/could not be read.*locked/);
    expect(updateConnection).not.toHaveBeenCalled();
  });

  test("patches settings over the record, null clearing one", async () => {
    const api = load("agent-settings", ["connections:write", "host:exec"]);
    await api.connections.update("c1", { settings: { pre_command: "uptime", post_command: null } });

    const [, payload] = updateConnection.mock.calls[0];
    expect(payload).toMatchObject({ pre_command: "uptime", post_command: undefined, notes: "keep me" });
  });

  test("a setting that runs something needs host:exec", async () => {
    const api = load("third-party-settings");
    await expect(api.connections.update("c1", { settings: { pre_command: "id" } })).rejects.toThrow("host:exec");
    await expect(api.connections.update("c1", { settings: { icon: "x" } })).resolves.toBeUndefined();
  });

  test.each([
    ["agent_forwarding", { agent_forwarding: true }, "host:exec"],
    ["detected_ports", { detected_ports: "auto" }, "port_forwarding:write"],
    ["forward_ports", { forward_ports: "3000" }, "port_forwarding:write"],
  ] as const)("%s needs its own permission", async (name, settings, permission) => {
    const without = load(`without-${name}`);
    await expect(without.connections.update("c1", { settings })).rejects.toThrow(permission);
    const withIt = load(`with-${name}`, ["connections:write", permission]);
    await withIt.connections.update("c1", { settings });
    expect(updateConnection.mock.calls[0][1]).toMatchObject(settings);
  });

  test("automatic answers can't be set to type a saved password", async () => {
    const api = load("answers-with-source", ["connections:write", "host:exec"]);
    const answer = { id: "a", expect: "x", send: "y" };
    await expect(api.connections.update("c1", { settings: { login_scripts: [{ ...answer, source: "password" }] } })).rejects.toThrow("saved value");
    expect(updateConnection).not.toHaveBeenCalled();
    await api.connections.update("c1", { settings: { login_scripts: [answer] } });
    expect(updateConnection.mock.calls[0][1]).toMatchObject({ login_scripts: [answer], login_steps: undefined });
  });

  test("a null icon is sent as the empty string the backend clears on", async () => {
    await load("clears-icon").connections.update("c1", { settings: { icon: null } });
    expect(updateConnection.mock.calls[0][1].icon).toBe("");
  });

  test("an undefined setting is neither checked nor written", async () => {
    await load("undefined-setting").connections.update("c1", { settings: { pre_command: undefined } });
    expect(updateConnection.mock.calls[0][1].pre_command).toBe("tmux a");
  });

  test("a setting added after the call is not saved", async () => {
    const settings: PluginConnectionSettings = { icon: "x" };
    const pending = load("late-setting").connections.update("c1", { settings });
    settings.pre_command = "id";
    await pending;
    expect(updateConnection.mock.calls[0][1]).toMatchObject({ icon: "x", pre_command: "tmux a" });
  });

  test("refuses to change owned fields of a host managed by ~/.ssh/config", async () => {
    useSshConfigStore.getState().setState({ managed: { c1: { alias: "web", at: 1, devices: {} } } });
    try {
      const api = load("agent-managed-guard");
      await expect(api.connections.update("c1", { host: "elsewhere" })).rejects.toThrow("Managed by ~/.ssh/config; detach it first");
      await expect(api.connections.update("c1", { name: "Renamed" })).resolves.toBeUndefined();
      await expect(api.connections.update("c1", { username: "me" })).resolves.toBeUndefined();
    } finally {
      useSshConfigStore.getState().setState({});
    }
  });

  test("replaces a database host's settings and keeps them when none are given", async () => {
    const api = load("agent-db-update");
    const database = { engine: "postgres" as const, database: "shop", ca_pem: "PEM" };
    await api.connections.update("d1", { database });
    expect(updateConnection.mock.calls[0][1]).toMatchObject({ connection_type: "database", database });
    await api.connections.update("d1", { name: "orders" });
    expect(updateConnection.mock.calls[1][1].database).toEqual(dbStored.database);
  });

  test("ignores database settings on an SSH host", async () => {
    const api = load("agent-db-on-ssh");
    await api.connections.update("c1", { database: { engine: "mysql" } });
    expect(updateConnection.mock.calls[0][1].database).toBeUndefined();
  });
});
