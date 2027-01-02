// @vitest-environment jsdom
import { beforeEach, describe, test, expect, vi } from "vitest";
import type { PluginAPI, PluginConnectionInput, PluginManifest, PluginRegisterFn } from "./api";

const saveConnection = vi.fn(async (data: Record<string, unknown>) => ({ id: "new", ...data }));
vi.mock("@/services/connections", () => ({
  saveConnection: (data: Record<string, unknown>) => saveConnection(data),
  listConnections: vi.fn(async () => []),
}));

const assertLoginsStayPut = vi.fn(async (_before: unknown, _after: unknown) => {});
vi.mock("@/services/identityGuard", () => ({
  assertLoginsStayPut: (before: unknown, after: unknown) => assertLoginsStayPut(before, after),
}));

const { loadPlugin } = await import("./runtime");

function manifest(id: string, perms: string[]): PluginManifest {
  return { id, name: id, version: "1", permissions: perms };
}

function load(id: string, perms: string[]): PluginAPI {
  let api!: PluginAPI;
  const register: PluginRegisterFn = (a) => { api = a; };
  loadPlugin(manifest(id, perms), register, true, false);
  return api;
}

describe("api.connections.bulkImport", () => {
  test("forwards identity_id and jump_hosts, matching single-item create", async () => {
    const api = load("agent", ["connections:write"]);
    const jumpHosts = [{ id: "j1", connection_id: "jc1" }];
    await api.connections.bulkImport([
      {
        host: "h", port: 22, username: "u", auth_type: "key", tags: [],
        identity_id: "i1", jump_hosts: jumpHosts,
      },
    ]);
    expect(saveConnection).toHaveBeenCalledWith(expect.objectContaining({
      identity_id: "i1",
      jump_hosts: jumpHosts,
    }));
  });

  test("saves a database host with its settings, and drops settings on an SSH host", async () => {
    const api = load("agent-db", ["connections:write"]);
    const database = { engine: "postgres" as const, database: "shop", read_only: true };
    const base = { host: "h", port: 5432, username: "u", auth_type: "password" as const };
    await api.connections.bulkImport([
      { ...base, connection_type: "database", database },
      { ...base, database },
    ]);
    expect(saveConnection).toHaveBeenCalledWith(expect.objectContaining({ connection_type: "database", database }));
    const ssh = saveConnection.mock.calls[saveConnection.mock.calls.length - 1][0];
    expect(ssh.connection_type).toBeUndefined();
    expect(ssh.database).toBeUndefined();
  });
});

test("a plugin creates a host of another type, but none that runs a local shell", async () => {
  const api = load("agent-types", ["connections:write"]);
  const base = { host: "h", port: 23, username: "u", auth_type: "password" as const };
  saveConnection.mockClear();
  await expect(api.connections.create({ ...base, connection_type: "local" as never })).rejects.toThrow("local");
  await expect(api.connections.create({ ...base, settings: { vnc: { view_only: true } } })).rejects.toThrow("vnc");
  await expect(api.connections.bulkImport([base, { ...base, connection_type: "local" as never }])).rejects.toThrow("local");
  await expect(api.connections.create({ ...base, connection_type: "ftp", identity_id: "i1" })).rejects.toThrow("identity");
  expect(saveConnection).not.toHaveBeenCalled();
  await api.connections.create({ ...base, connection_type: "web" });
  expect(saveConnection).toHaveBeenLastCalledWith(expect.objectContaining({ connection_type: "web", web_secure: true }));
  await api.connections.create({ ...base, connection_type: "telnet", settings: { telnet_local_echo: "on" } });
  expect(saveConnection).toHaveBeenCalledWith(expect.objectContaining({ connection_type: "telnet", telnet_local_echo: "on" }));
});

test("a plugin cannot save a host that would send a hidden password elsewhere", async () => {
  const api = load("agent-hidden", ["connections:write"]);
  const input = { host: "h", port: 22, username: "u", auth_type: "password" as const, tags: [], identity_id: "i1" };
  saveConnection.mockClear();
  assertLoginsStayPut.mockRejectedValue(new Error("hidden"));
  await expect(api.connections.create(input)).rejects.toThrow("hidden");
  await expect(api.connections.bulkImport([input])).rejects.toThrow("hidden");
  assertLoginsStayPut.mockReset().mockResolvedValueOnce().mockRejectedValue(new Error("hidden"));
  await expect(api.connections.bulkImport([{ ...input, identity_id: undefined }, input])).rejects.toThrow("hidden");
  expect(saveConnection).not.toHaveBeenCalled();
  assertLoginsStayPut.mockReset();
});

describe("settings of a new connection", () => {
  beforeEach(() => saveConnection.mockClear());

  const host = (settings?: PluginConnectionInput["settings"]): PluginConnectionInput =>
    ({ host: "h", port: 22, username: "u", auth_type: "key", tags: [], settings });

  test("port knocking is refused, and a bulk import with it saves nothing", async () => {
    const api = load("new-knock", ["connections:write"]);
    const knocking = host({ port_knock: { enabled: true } });
    await expect(api.connections.create(knocking)).rejects.toThrow(/knock sequence/);
    await expect(api.connections.bulkImport([host(), knocking])).rejects.toThrow(/knock sequence/);
    expect(saveConnection).not.toHaveBeenCalled();
  });

  test.each([
    ["pre_command", { pre_command: "id" }, "host:exec"],
    ["agent_forwarding", { agent_forwarding: true }, "host:exec"],
    ["detected_ports", { detected_ports: "auto" }, "port_forwarding:write"],
    ["forward_ports", { forward_ports: "3000" }, "port_forwarding:write"],
  ] as const)("%s needs its own permission on create and bulkImport", async (name, settings, permission) => {
    const api = load(`create-without-${name}`, ["connections:write"]);
    await expect(api.connections.create(host(settings))).rejects.toThrow(permission);
    await expect(api.connections.bulkImport([host(), host(settings)])).rejects.toThrow(permission);
    expect(saveConnection).not.toHaveBeenCalled();
  });

  test("a setting added after the call is not saved", async () => {
    const api = load("late-bulk-setting", ["connections:write"]);
    const items = [host(), host({ icon: "x" })];
    const pending = api.connections.bulkImport(items);
    items[1].settings!.pre_command = "id";
    items.push(host({ pre_command: "id" }));
    await pending;
    expect(saveConnection).toHaveBeenCalledTimes(2);
    expect(saveConnection.mock.calls[1][0].icon).toBe("x");
    expect(saveConnection.mock.calls[1][0].pre_command).toBeUndefined();
  });
});
