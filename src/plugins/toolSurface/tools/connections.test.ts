import { describe, expect, it, vi } from "vitest";
import { buildConnectionTools, CONNECTION_PERMISSIONS } from "./connections";
import type { ToolSurfacePorts } from "../coreTools";

const TEAM = { id: "t1", name: "team box", host: "t.example", port: 22, username: "u", auth_type: "key", tags: [], team: true };
const MINE = { id: "c1", name: "mine", host: "m.example", port: 22, username: "u", auth_type: "key", tags: [] };
/** What a record with no vault or folder of its own projects to. */
const AT_ROOT = { vault_id: "personal", folder_id: null };

function makePorts(overrides: Record<string, unknown> = {}) {
  const audit = vi.fn();
  const api = {
    connections: {
      list: vi.fn(async () => [MINE, TEAM]),
      get: vi.fn(async (id: string) => [MINE, TEAM].find((c) => c.id === id) ?? null),
      create: vi.fn(async () => ({ ...MINE, id: "c2" })),
      update: vi.fn(async (id: string) => {
        if (id === "t1") throw new Error("cannot modify a team-vault connection");
      }),
      delete: vi.fn(async (id: string) => {
        if (id === "t1") throw new Error("cannot modify a team-vault connection");
      }),
      bulkImport: vi.fn(async (items: unknown[]) => items.map((_, i) => ({ ...MINE, id: `b${i}` }))),
      ...overrides,
    },
  };
  const ports = {
    api,
    approve: async ({ args }: { tool: string; args: Record<string, unknown> }) =>
      ({ approve: true, scope: String(args.connectionId ?? "mcp"), via: "granted", args }),
    audit,
    owned: new Set<string>(),
  } as unknown as ToolSurfacePorts;
  return { ports, api, audit };
}

const tool = (ports: ToolSurfacePorts, name: string) =>
  buildConnectionTools(ports).find((t) => t.name === name)!;

describe("connection mutation verbs", () => {
  it("lists a database host with its engine, database, environment and read-only flag", async () => {
    const pg = {
      ...MINE, id: "d1", name: "orders", connection_type: "database", vault_id: "v1",
      database: { engine: "postgres", database: "shop", environment: "production", read_only: true, ca_pem: "PEM" },
    };
    const { ports } = makePorts({ list: vi.fn(async () => [MINE, pg]) });
    expect(await tool(ports, "list_connections").execute({})).toEqual([
      { id: "c1", name: "mine", host: "m.example", ...AT_ROOT },
      {
        id: "d1", name: "orders", host: "m.example", vault_id: "v1", folder_id: null,
        database: { engine: "postgres", database: "shop", environment: "production", readOnly: true },
      },
    ]);
  });

  it("gets one connection by id", async () => {
    const { ports } = makePorts();
    expect(await tool(ports, "connection_get").execute({ connectionId: "c1" }))
      .toEqual({ ...MINE, ...AT_ROOT });
  });

  it("returns null for an unknown id rather than throwing", async () => {
    const { ports } = makePorts();
    expect(await tool(ports, "connection_get").execute({ connectionId: "zzz" })).toBe(null);
  });

  it("reads settings back, but never the write-only ones", async () => {
    const raw = {
      ...MINE, pre_command: "tmux a", env_vars: [{ id: "e", key: "TOKEN", value: "secret" }],
      notes: "private", login_scripts: [{ id: "l", expect: "Password:", send: "secret" }],
    };
    const { ports } = makePorts({ get: vi.fn(async () => raw) });
    const result = await tool(ports, "connection_get").execute({ connectionId: "c1" });
    expect(result).toEqual({ ...MINE, ...AT_ROOT, settings: { pre_command: "tmux a" } });
  });

  it("forwards settings, giving list entries their ids", async () => {
    const { ports, api } = makePorts();
    await tool(ports, "connection_update").execute({
      connectionId: "c1", settings: { pre_command: null, env_vars: [{ key: "TZ", value: "UTC" }] },
    });
    expect(api.connections.update).toHaveBeenCalledWith("c1", {
      settings: { pre_command: null, env_vars: [{ id: expect.any(String), key: "TZ", value: "UTC" }] },
    });
  });

  it.each([
    ["port_knock", { enabled: true }, ["delay_ms", "settle_ms", "window_secs"]],
    ["wake_on_lan", { mac: "00:11:22:33:44:55" }, ["wait_secs"]],
  ])("refuses a negative duration in %s", (key, base, durations) => {
    const { schema } = tool(makePorts().ports, "connection_update");
    const parse = (extra: object) => schema.safeParse({ connectionId: "c1", settings: { [key]: { ...base, ...extra } } }).success;
    expect(parse({})).toBe(true);
    for (const name of durations) expect(parse({ [name]: -1 })).toBe(false);
  });

  it("projects away fields outside the PluginConnection contract", async () => {
    const RAW = {
      ...MINE, id: "c3",
      env_vars: { TOKEN: "secret" }, notes: "private notes", pre_command: "echo pre",
      post_command: "echo post", vault_id: "v1", folder_id: "f1", clocks: { created: 1 }, deleted_at: null,
    };
    const { ports } = makePorts({ get: vi.fn(async () => RAW) });
    const result = await tool(ports, "connection_get").execute({ connectionId: "c3" });
    expect(result).not.toHaveProperty("env_vars");
    expect(result).not.toHaveProperty("notes");
    expect(result).not.toHaveProperty("clocks");
    expect(result).not.toHaveProperty("deleted_at");
    // Placement IS part of the contract: a caller that moved this connection has
    // no other way to see where it landed.
    expect(result).toEqual({
      ...MINE, id: "c3", vault_id: "v1", folder_id: "f1",
      settings: { pre_command: "echo pre", post_command: "echo post" },
    });
  });

  it("creates a connection and audits it against the new id", async () => {
    const { ports, api, audit } = makePorts();
    const result = await tool(ports, "connection_create").execute({
      name: "web", host: "web.example", port: 22, username: "deploy", authType: "key", identityId: "i1",
      folderId: "f1", vaultId: "v1",
    });
    expect(api.connections.create).toHaveBeenCalledWith({
      name: "web", host: "web.example", port: 22, username: "deploy",
      auth_type: "key", identity_id: "i1", tags: [], folder_id: "f1", vault_id: "v1",
    });
    expect(audit).toHaveBeenCalledWith(
      "mcp",
      "agent.object_created",
      { tool: "connection_create", approval: "granted", objectType: "connection" },
      undefined,
    );
    expect(result).toEqual({ ok: true, result: { ...MINE, id: "c2", ...AT_ROOT } });
  });

  it("projects away internal fields from a newly created connection", async () => {
    const RAW = {
      ...MINE, id: "c2",
      env_vars: { TOKEN: "secret" }, notes: "private notes", pre_command: "echo pre",
      post_command: "echo post", vault_id: "v1", folder_id: "f1", clocks: { created: 1 }, deleted_at: null,
    };
    const { ports } = makePorts({ create: vi.fn(async () => RAW) });
    const result = await tool(ports, "connection_create").execute({
      name: "web", host: "web.example", port: 22, username: "deploy", authType: "key",
    });
    expect(result).toEqual({
      ok: true,
      result: {
        ...MINE, id: "c2", vault_id: "v1", folder_id: "f1",
        settings: { pre_command: "echo pre", post_command: "echo post" },
      },
    });
  });

  it("forwards an empty name and an empty tag list rather than skipping them", async () => {
    const { ports, api } = makePorts();
    await tool(ports, "connection_update").execute({ connectionId: "c1", name: "", tags: [] });
    expect(api.connections.update).toHaveBeenCalledWith("c1", { name: "", tags: [] });
  });

  it("refuses to update a team connection with an actionable message", async () => {
    const { ports } = makePorts();
    const result = await tool(ports, "connection_update").execute({ connectionId: "t1", name: "x" });
    expect(result).toEqual({
      refused: true,
      error: "connection \"t1\" is owned by a team vault and cannot be changed from here",
    });
  });

  it("refuses to delete a team connection with an actionable message", async () => {
    const { ports, api } = makePorts();
    const result = await tool(ports, "connection_delete").execute({ connectionId: "t1" });
    expect(result).toEqual({
      refused: true,
      error: "connection \"t1\" is owned by a team vault and cannot be changed from here",
    });
    expect(api.connections.delete).not.toHaveBeenCalled();
  });

  it("deletes a personal connection and audits it", async () => {
    const { ports, api, audit } = makePorts();
    expect(await tool(ports, "connection_delete").execute({ connectionId: "c1" }))
      .toEqual({ ok: true, result: null });
    expect(api.connections.delete).toHaveBeenCalledWith("c1");
    expect(audit).toHaveBeenCalledWith(
      "c1",
      "agent.object_deleted",
      { tool: "connection_delete", approval: "granted", objectType: "connection", objectId: "c1" },
      undefined,
    );
  });

  it("bulk-imports and reports how many landed", async () => {
    const { ports, api, audit } = makePorts();
    const items = [{ host: "a", port: 22, username: "u", authType: "key" }];
    const result = await tool(ports, "connection_bulk_import").execute({ items });
    expect(api.connections.bulkImport).toHaveBeenCalledWith([
      { host: "a", port: 22, username: "u", auth_type: "key", tags: [] },
    ]);
    expect(result).toEqual({ ok: true, result: { imported: 1, ids: ["b0"] } });
    expect(audit).toHaveBeenCalledWith(
      "mcp",
      "agent.object_created",
      { tool: "connection_bulk_import", approval: "granted", objectType: "connection", count: 1 },
      undefined,
    );
  });

  describe("database hosts", () => {
    const DB = {
      ...MINE, id: "d1", name: "orders", connection_type: "database", port: 5432,
      jump_hosts: [{ id: "j1", connection_id: "c1" }],
      database: { engine: "postgres", database: "shop", tls_mode: "verify", read_only: true, ca_pem: "PEM" },
    };
    const dbPorts = (extra: Record<string, unknown> = {}) => makePorts({
      list: vi.fn(async () => [MINE, TEAM, DB]),
      get: vi.fn(async (id: string) => [MINE, TEAM, DB].find((c) => c.id === id) ?? null),
      ...extra,
    });

    it("gets a database host with its settings, leaving certificates out", async () => {
      const { ports } = dbPorts();
      const result = await tool(ports, "connection_get").execute({ connectionId: "d1" });
      expect(result).toMatchObject({
        connection_type: "database",
        database: { engine: "postgres", database: "shop", environment: null, readOnly: true, tlsMode: "verify" },
      });
      expect(JSON.stringify(result)).not.toContain("PEM");
    });

    it("lifts read-only and sets the environment, keeping the other settings", async () => {
      const { ports, api } = dbPorts();
      const result = await tool(ports, "connection_update").execute({
        connectionId: "d1", database: { readOnly: false, environment: "production" },
      });
      expect(result).toEqual({ ok: true, result: null });
      expect(api.connections.update).toHaveBeenCalledWith("d1", {
        database: { engine: "postgres", database: "shop", tls_mode: "verify", ca_pem: "PEM", environment: "production" },
      });
    });

    it("clears the environment with null", async () => {
      const { ports, api } = dbPorts();
      await tool(ports, "connection_update").execute({ connectionId: "d1", database: { environment: null } });
      const patch = (api.connections.update.mock.calls[0] as unknown[])[1] as { database: Record<string, unknown> };
      expect(patch.database.environment).toBeUndefined();
      expect(patch.database.read_only).toBe(true);
    });

    it("refuses database settings on an SSH host", async () => {
      const { ports, api } = dbPorts();
      const result = await tool(ports, "connection_update").execute({ connectionId: "c1", database: { readOnly: false } });
      expect(result).toMatchObject({ refused: true });
      expect(api.connections.update).not.toHaveBeenCalled();
    });

    it("creates a database host behind a jump host", async () => {
      const { ports, api } = dbPorts();
      const result = await tool(ports, "connection_create").execute({
        name: "orders", host: "127.0.0.1", port: 5433, username: "app", authType: "password",
        database: { engine: "postgres", database: "shop", readOnly: true }, jumpHostIds: ["c1"],
      });
      expect(result).toMatchObject({ ok: true });
      expect(api.connections.create).toHaveBeenCalledWith({
        name: "orders", host: "127.0.0.1", port: 5433, username: "app", auth_type: "password", tags: [],
        connection_type: "database",
        database: { engine: "postgres", database: "shop", read_only: true, tls_mode: "verify", show_all_databases: true },
        jump_hosts: [{ id: expect.any(String), connection_id: "c1" }],
      });
    });

    it("refuses a database host without settings and settings on an SSH host", async () => {
      const { ports, api } = dbPorts();
      const base = { host: "h", port: 5432, username: "u", authType: "password" };
      expect(await tool(ports, "connection_create").execute({ ...base, connectionType: "database" }))
        .toMatchObject({ refused: true });
      expect(await tool(ports, "connection_create").execute({ ...base, connectionType: "ssh", database: { engine: "mysql" } }))
        .toMatchObject({ refused: true });
      expect(api.connections.create).not.toHaveBeenCalled();
    });

    it("replaces jump hosts, keeping the row id of one already there", async () => {
      const { ports, api } = dbPorts();
      await tool(ports, "connection_update").execute({ connectionId: "d1", jumpHostIds: ["t1", "c1"] });
      expect(api.connections.update).toHaveBeenCalledWith("d1", {
        jump_hosts: [{ id: expect.any(String), connection_id: "t1" }, { id: "j1", connection_id: "c1" }],
      });
    });

    it("refuses an unknown, repeated or self jump host", async () => {
      const { ports, api } = dbPorts();
      for (const jumpHostIds of [["nope"], ["c1", "c1"], ["d1"]]) {
        expect(await tool(ports, "connection_update").execute({ connectionId: "d1", jumpHostIds }))
          .toMatchObject({ refused: true });
      }
      expect(api.connections.update).not.toHaveBeenCalled();
    });

    it("refuses a whole bulk import when one item is invalid", async () => {
      const { ports, api } = dbPorts();
      const result = await tool(ports, "connection_bulk_import").execute({
        items: [
          { host: "a", port: 22, username: "u", authType: "key" },
          { host: "b", port: 5432, username: "u", authType: "password", connectionType: "database" },
        ],
      });
      expect(result).toMatchObject({ refused: true, error: expect.stringContaining("item 1") });
      expect(api.connections.bulkImport).not.toHaveBeenCalled();
    });
  });

  describe("hosts of another type", () => {
    const base = { host: "h", port: 3389, username: "u", authType: "password" };

    it("creates one with its own settings", async () => {
      const { ports, api } = makePorts();
      await tool(ports, "connection_create").execute({ ...base, connectionType: "rdp", settings: { rdp: { domain: "CORP" } } });
      expect(api.connections.create).toHaveBeenCalledWith({
        host: "h", port: 3389, username: "u", auth_type: "password", tags: [], connection_type: "rdp", settings: { rdp: { domain: "CORP" } },
      });
    });

    it.each([
      ["a key", { connectionType: "telnet", authType: "key" }],
      ["an identity", { connectionType: "ftp", identityId: "i1" }],
      ["a jump host", { connectionType: "web", jumpHostIds: ["c1"] }],
      ["database settings", { connectionType: "vnc", database: { engine: "mysql" } }],
      ["a setting of another type", { connectionType: "ftp", settings: { web_secure: true } }],
      ["a setting SSH hosts don't have", { settings: { ftp_secure: true } }],
    ])("refuses %s where it does not apply", async (_, extra) => {
      const { ports, api } = makePorts();
      expect(await tool(ports, "connection_create").execute({ ...base, ...extra })).toMatchObject({ refused: true });
      expect(api.connections.create).not.toHaveBeenCalled();
    });

    it("checks an update against the saved type", async () => {
      const ftp = { ...MINE, id: "f1", connection_type: "ftp" };
      const { ports, api } = makePorts({ get: vi.fn(async () => ftp) });
      const update = (settings: object) => tool(ports, "connection_update").execute({ connectionId: "f1", settings });
      expect(await update({ web_secure: true })).toMatchObject({ refused: true });
      expect(api.connections.update).not.toHaveBeenCalled();
      expect(await update({ ftp_secure: true })).toMatchObject({ ok: true });
    });

    it("reads back only the switches of the host's own type", async () => {
      const saved = { ...MINE, ftp_secure: false, web_secure: true };
      const read = async (connection_type: string) => {
        const { ports } = makePorts({ get: vi.fn(async () => ({ ...saved, connection_type })) });
        return (await tool(ports, "connection_get").execute({ connectionId: "c1" }) as { settings?: object }).settings;
      };
      expect(await read("ssh")).toBeUndefined();
      expect(await read("web")).toEqual({ web_secure: true });
    });
  });

  it("declares exactly the permissions its verbs reach", () => {
    expect([...CONNECTION_PERMISSIONS].sort()).toEqual([
      "audit", "connections:read", "connections:write", "host:exec", "port_forwarding:write",
    ]);
  });
});
