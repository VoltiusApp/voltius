import { z } from "zod";
import type { Tool } from "../types";
import type { ToolSurfacePorts } from "../coreTools";
import { makeGate, objectOp } from "./helpers";
import { refusal } from "../refusal";
import { placement } from "../placement";
import { databaseSummary } from "@/plugins/domains/databases";
import { isDatabaseProtocol } from "@/utils/connectionType";
import { databaseSettingsForSave, NEW_DATABASE } from "@/components/connections/hostFormDefaults";
import type { ConnectionFormData, ConnectionType, DatabaseSettings, JumpHost } from "@/types";
import { camelKeys, exposed, hidden, narrowed, objectFields, snakeKeys, type NoExtra } from "@/plugins/objectFields";
import {
  misplacedSetting, PLUGIN_CONNECTION_TYPES, readableSettings,
  type ConnectionSettingKey, type PluginConnectionSettings, type PluginConnectionType,
} from "@/plugins/connectionSettings";
import { KEEPALIVE_PRESETS, type KeepalivePreset } from "@/utils/keepalive";
import { DETECTED_PORTS_MODES } from "@/utils/detectedPorts";

export const CONNECTION_PERMISSIONS = [
  "connections:read", "connections:write", "host:exec", "port_forwarding:write", "audit",
] as const;

const TEAM_REFUSAL = (id: string) =>
  refusal(`connection "${id}" is owned by a team vault and cannot be changed from here`);

/** The database settings a tool reads and writes; certificates and containers stay in the app. */
const databaseView = (s: DatabaseSettings) => ({
  ...databaseSummary(s),
  tlsMode: s.tls_mode ?? null,
  ...(s.engine === "sqlite" ? { sqlitePath: s.sqlite_path ?? null } : {}),
});

const port = z.number().int().min(1).max(65535);
const duration = z.number().int().min(0).optional();
const text = z.string();
const flag = z.boolean();
const ARGUMENT = hidden("an argument of its own");
const MOVED = hidden("object_move files a host");
const NOT_YET = hidden("not covered yet (#1320)");

const CONNECTION_FIELDS = objectFields<ConnectionFormData>()({
  name: ARGUMENT,
  host: ARGUMENT,
  port: ARGUMENT,
  username: ARGUMENT,
  auth_type: ARGUMENT,
  tags: ARGUMENT,
  identity_id: ARGUMENT,
  jump_hosts: ARGUMENT,
  connection_type: ARGUMENT,
  database: ARGUMENT,
  folder_id: MOVED,
  vault_id: MOVED,
  distro: hidden("detected on connect"),
  login_steps: hidden("holds the login scripts that type a saved value"),
  ssh_agent: NOT_YET,
  ftp_secure: flag,
  webdav_url: NOT_YET,
  web_secure: flag,
  vnc: z.object({ view_only: z.boolean().optional() }),
  rdp: z.object({ domain: z.string().optional(), kdc: z.string().optional(), view_only: z.boolean().optional() }),
  rdp_gateway: NOT_YET,
  local: NOT_YET,
  netbird: NOT_YET,
  serial_port: NOT_YET,
  serial_baud: NOT_YET,
  serial_data_bits: NOT_YET,
  serial_parity: NOT_YET,
  serial_stop_bits: NOT_YET,
  serial_flow_control: NOT_YET,
  serial_auto_reconnect: NOT_YET,
  telnet_local_echo: z.enum(["on", "off"]),
  pre_command: text,
  post_command: text,
  pre_snippet_id: text,
  pre_command_mode: hidden("set along with pre_command or pre_snippet_id"),
  post_snippet_id: text,
  ask_vars_each_time: flag,
  login_scripts: narrowed(
    z.array(z.object({ expect: z.string(), send: z.string() }).strict()),
    "ids are made here, and a script typing a saved value could leak it",
  ),
  env_vars: narrowed(z.array(z.object({ key: z.string(), value: z.string() })), "ids are made here"),
  proxy: z.object({
    mode: z.enum(["direct", "system", "socks5", "http", "https"]),
    host: z.string().optional(),
    port: port.optional(),
    username: z.string().optional(),
    command: z.string().optional(),
  }),
  notes: text,
  key_id: text,
  terminal_encoding: text,
  agent_forwarding: flag,
  legacy_algorithms: flag,
  shell_integration: flag,
  persist_session: flag,
  share_connection: flag,
  keepalive_preset: z.enum(Object.keys(KEEPALIVE_PRESETS) as [KeepalivePreset, ...KeepalivePreset[]]),
  auth_timeout_secs: z.number().int().positive(),
  detected_ports: z.enum(DETECTED_PORTS_MODES),
  forward_ports: text,
  ping_disabled: flag,
  port_knock: z.object({
    enabled: z.boolean(),
    delay_ms: duration,
    settle_ms: duration,
    window_secs: duration,
  }),
  wake_on_lan: z.object({
    mac: z.string(),
    broadcast: z.string().optional(),
    port: port.optional(),
    on_connect: z.boolean().optional(),
    wait_secs: duration,
  }),
  icon: text,
  pinned: flag,
});

const SETTING_SCHEMAS = exposed(CONNECTION_FIELDS);
const CHECKED_SCHEMAS: NoExtra<Record<ConnectionSettingKey, z.ZodType>, typeof SETTING_SCHEMAS> = SETTING_SCHEMAS;

const SETTINGS_FIELDS = Object.fromEntries(
  Object.entries(CHECKED_SCHEMAS)
    .map(([key, schema]) => [key, schema.nullable().optional()]),
);

const SETTINGS = z.object(SETTINGS_FIELDS).strict().optional().describe(
  "The host's other settings; only those given are changed, null restores the default. pre_command is "
  + "typed into the shell when a session opens, post_command runs when it closes; *_snippet_id runs a "
  + "saved snippet instead. notes, env_vars and login_scripts are never read back. Commands and "
  + "proxy.command are, so keep secrets out of them. For one type of host only: ftp_secure (FTPS), "
  + "web_secure (HTTPS), telnet_local_echo, vnc, rdp.",
);

/** Give list entries the ids the record needs. */
function toSettings(raw: unknown): PluginConnectionSettings | undefined {
  if (raw === undefined) return undefined;
  const settings = { ...(raw as Record<string, unknown>) };
  for (const key of ["env_vars", "login_scripts"]) {
    const list = settings[key] as object[] | null | undefined;
    if (list) settings[key] = list.map((item) => ({ id: crypto.randomUUID(), ...item }));
  }
  return settings as PluginConnectionSettings;
}

const settingsView = (c: object) => {
  const settings = readableSettings(c);
  return Object.keys(settings).length ? { settings } : {};
};

/** Project a raw Connection record down to the PluginConnection contract. */
const toPluginConnection = (c: Record<string, unknown>) => ({
  id: c.id, name: c.name, host: c.host, port: c.port, username: c.username,
  auth_type: c.auth_type, tags: c.tags, identity_id: c.identity_id, jump_hosts: c.jump_hosts,
  connection_type: c.connection_type, icon: c.icon, distro: c.distro, serial_port: c.serial_port,
  ...(c.connection_type === "database" && c.database ? { database: databaseView(c.database as DatabaseSettings) } : {}),
  ...placement(c),
  ...(c.team ? { team: true } : {}),
  ...settingsView(c),
});

/** Reject a team-owned connection before dispatch; the runtime also throws. */
const guardTeam = async (ports: ToolSurfacePorts, id: string) => {
  const conn = await ports.api.connections.get(id);
  return conn?.team ? TEAM_REFUSAL(id) : null;
};

const IN_APP = hidden("stays in the app");
const { environment, engine, ...DATABASE_OPTIONS } = exposed(objectFields<DatabaseSettings>()({
  engine: z.enum(["postgres", "mysql", "mariadb", "mssql", "sqlite"]),
  database: text,
  environment: z.enum(["development", "staging", "production"]),
  read_only: flag,
  tls_mode: z.enum(["verify", "no_verify", "disable"]),
  sqlite_path: text,
  ca_pem: IN_APP,
  client_cert_pem: IN_APP,
  container: IN_APP,
  show_all_databases: NOT_YET,
  shown_databases: NOT_YET,
}));

const DATABASE_FIELDS = {
  engine,
  environment: environment.nullable().optional(),
  ...z.object(camelKeys<z.ZodType>(DATABASE_OPTIONS)).partial().shape,
};

const DATABASE_DESCRIPTION =
  "Database settings, for a database host: engine, the database to open, environment "
  + "(null clears it), readOnly (blocks every write from the app, not only from tools), "
  + "tlsMode, and sqlitePath for sqlite. The password is set in the app.";

/** Overlay the fields given on a database host's settings, normalized as the host form saves them. */
function patchDatabase(base: DatabaseSettings | undefined, a: Record<string, unknown>): DatabaseSettings {
  const given = Object.entries(snakeKeys(a)).filter(([, value]) => value !== undefined);
  const next: DatabaseSettings = {
    ...(base ?? NEW_DATABASE),
    ...Object.fromEntries(given.map(([key, value]) => [key, value ?? undefined])),
  };
  return databaseSettingsForSave(next);
}

/**
 * Jump hosts as live references to saved connections, in order. Keeps the row
 * id of a connection that was already a jump host, as the host form does.
 */
async function resolveJumpHosts(
  ports: ToolSurfacePorts, ids: string[], self: string | null, current: JumpHost[] = [],
): Promise<JumpHost[] | string> {
  if (new Set(ids).size !== ids.length) return "jumpHostIds lists a connection twice";
  if (self && ids.includes(self)) return "a connection cannot be its own jump host";
  const known = new Set((await ports.api.connections.list()).map((c) => c.id));
  const missing = ids.filter((id) => !known.has(id));
  if (missing.length) return `no connection with id ${missing.join(", ")}; call list_connections for the ids`;
  return ids.map((id) => current.find((j) => j.connection_id === id) ?? { id: crypto.randomUUID(), connection_id: id });
}

const takesKey = (type: ConnectionType) => type === "ssh" || type === "database";
const DIALED_DIRECTLY: readonly ConnectionType[] = ["ftp", "web"];

/** Why these arguments don't fit the type of host they are for. */
function misfit(type: ConnectionType = "ssh", a: Record<string, unknown>): string | undefined {
  if (!takesKey(type) && a.authType === "key") return `${type} hosts sign in with a password, not a key`;
  if (DIALED_DIRECTLY.includes(type) && (a.identityId || (a.jumpHostIds as string[] | undefined)?.length)) {
    return `${type} hosts take no identity and no jump hosts`;
  }
  return misplacedSetting(type, a.settings as PluginConnectionSettings | undefined);
}

/** Turn a create/import item into the runtime's input, or a reason to refuse it. */
async function toInput(ports: ToolSurfacePorts, a: Record<string, unknown>) {
  const db = a.database as Record<string, unknown> | undefined;
  const type = (a.connectionType as PluginConnectionType | undefined) ?? (db ? "database" : "ssh");
  if (type === "database" && !db) return "a database host needs `database` with at least its engine";
  if (type !== "database" && db) return "`database` only applies to connectionType \"database\"";
  const unfit = misfit(type, a);
  if (unfit) return unfit;
  let jump_hosts: JumpHost[] | undefined;
  if (a.jumpHostIds !== undefined) {
    const resolved = await resolveJumpHosts(ports, a.jumpHostIds as string[], null);
    if (typeof resolved === "string") return resolved;
    jump_hosts = resolved;
  }
  return {
    name: a.name as string | undefined,
    host: String(a.host),
    port: Number(a.port),
    username: String(a.username),
    auth_type: a.authType as "password" | "key",
    identity_id: a.identityId as string | undefined,
    tags: (a.tags as string[] | undefined) ?? [],
    ...(jump_hosts ? { jump_hosts } : {}),
    ...(a.settings !== undefined ? { settings: toSettings(a.settings) } : {}),
    ...(type !== "ssh" ? { connection_type: type } : {}),
    ...(type === "database" ? { database: patchDatabase(undefined, db!) } : {}),
  };
}

const CONNECTION_INPUT = {
  name: z.string().optional(),
  host: z.string(),
  port: z.number().int().positive(),
  username: z.string(),
  authType: z.enum(["password", "key"]),
  identityId: z.string().optional(),
  tags: z.array(z.string()).optional(),
  connectionType: z.enum(PLUGIN_CONNECTION_TYPES).optional()
    .describe("ssh by default; given `database`, it is database. All but ssh and database sign in with a password."),
  database: z.object(DATABASE_FIELDS).optional().describe(DATABASE_DESCRIPTION),
  jumpHostIds: z.array(z.string()).optional()
    .describe("Saved connections to hop through, in order (ids from list_connections)."),
  settings: SETTINGS,
};

export function buildConnectionTools(ports: ToolSurfacePorts): Tool[] {
  const gate = makeGate(ports);
  const op = objectOp(ports, gate);
  return [
    {
      name: "list_connections",
      description:
        "List the user's saved SSH/host connections (id, name, host, and the vault and folder each "
        + "is filed in). `team: true` marks one shared through a team vault; it is addressable "
        + "exactly like a personal connection. A database host carries `database`: its engine, "
        + "database, environment (development, staging, production) and whether it is read-only; "
        + "open one with database_open.",
      risk: "auto",
      schema: z.object({}),
      execute: async () => {
        const conns = await ports.api.connections.list();
        return conns.map((c) => ({
          id: c.id, name: c.name, host: c.host,
          ...placement(c as unknown as Record<string, unknown>),
          ...(c.team ? { team: true } : {}),
          ...(isDatabaseProtocol(c) && c.database ? { database: databaseSummary(c.database) } : {}),
        }));
      },
    },
    {
      name: "connection_get",
      description:
        "Full details of one saved connection by id, or null when there is none, including the "
        + "vault and folder it is filed in. `team: true` marks one shared through a team vault. "
        + "A database host carries `database`: engine, database, environment, readOnly and tlsMode.",
      risk: "auto",
      schema: z.object({ connectionId: z.string() }),
      execute: async (raw) => {
        const conn = await ports.api.connections.get(String(raw.connectionId));
        return conn ? toPluginConnection(conn as unknown as Record<string, unknown>) : null;
      },
    },
    {
      name: "connection_create",
      description:
        "Save a new connection: an SSH host, a database host with `database`, or a Telnet, FTP, web, "
        + "VNC or RDP host with `connectionType`. `identityId` is "
        + "an id from identity_list; without one the connection authenticates as `username`. "
        + "Returns the new connection.",
      risk: "prompt",
      schema: z.object(CONNECTION_INPUT),
      execute: async (raw) => {
        const early = await toInput(ports, raw);
        if (typeof early === "string") return refusal(early);
        return op("connection_create", "agent.object_created", { objectType: "connection" }, raw, async (a) => {
          const input = await toInput(ports, a);
          if (typeof input === "string") return refusal(input);
          return toPluginConnection(
            (await ports.api.connections.create(input)) as unknown as Record<string, unknown>,
          );
        });
      },
    },
    {
      name: "connection_update",
      description:
        "Change fields on a saved connection. Only the fields given are altered; on a database "
        + "host, so are only the `database` fields given. `jumpHostIds` replaces the jump hosts "
        + "([] removes them). A connection owned by a team vault cannot be changed.",
      risk: "prompt",
      schema: z.object({
        connectionId: z.string(),
        name: z.string().optional(),
        host: z.string().optional(),
        port: z.number().int().positive().optional(),
        username: z.string().optional(),
        authType: z.enum(["password", "key"]).optional(),
        identityId: z.string().optional(),
        tags: z.array(z.string()).optional(),
        database: z.object(DATABASE_FIELDS).partial().optional().describe(DATABASE_DESCRIPTION),
        jumpHostIds: z.array(z.string()).optional()
          .describe("Saved connections to hop through, in order; replaces the current list."),
        settings: SETTINGS,
      }),
      execute: async (raw) => {
        const id = String(raw.connectionId);
        const conn = await ports.api.connections.get(id);
        if (conn?.team) return TEAM_REFUSAL(id);
        const check = async (a: Record<string, unknown>) => {
          if (a.database !== undefined && conn && !isDatabaseProtocol(conn)) {
            return `connection "${id}" is not a database host; \`database\` does not apply`;
          }
          const unfit = conn && misfit(conn.connection_type, a);
          if (unfit) return unfit;
          if (a.jumpHostIds === undefined) return undefined;
          return resolveJumpHosts(ports, a.jumpHostIds as string[], id, conn?.jump_hosts);
        };
        const early = await check(raw);
        if (typeof early === "string") return refusal(early);
        return op(
          "connection_update",
          "agent.object_updated",
          { objectType: "connection", objectId: id },
          raw,
          async (a) => {
            const jumpHosts = await check(a);
            if (typeof jumpHosts === "string") return refusal(jumpHosts);
            const patch: Record<string, unknown> = {};
            if (a.name !== undefined) patch.name = a.name;
            if (a.host !== undefined) patch.host = a.host;
            if (a.port !== undefined) patch.port = Number(a.port);
            if (a.username !== undefined) patch.username = a.username;
            if (a.authType !== undefined) patch.auth_type = a.authType;
            if (a.identityId !== undefined) patch.identity_id = a.identityId;
            if (a.tags !== undefined) patch.tags = a.tags;
            if (jumpHosts) patch.jump_hosts = jumpHosts;
            if (a.settings !== undefined) patch.settings = toSettings(a.settings);
            if (a.database !== undefined) {
              patch.database = patchDatabase(conn?.database, a.database as Record<string, unknown>);
            }
            return ports.api.connections.update(id, patch);
          },
        );
      },
    },
    {
      name: "connection_delete",
      description:
        "Delete a saved connection by id. Cannot be undone. A connection owned by a team vault "
        + "cannot be deleted.",
      risk: "prompt",
      schema: z.object({ connectionId: z.string() }),
      execute: async (raw) => {
        const id = String(raw.connectionId);
        const teamRefusal = await guardTeam(ports, id);
        if (teamRefusal) return teamRefusal;
        return op(
          "connection_delete",
          "agent.object_deleted",
          { objectType: "connection", objectId: id },
          raw,
          () => ports.api.connections.delete(id),
        );
      },
    },
    {
      name: "connection_bulk_import",
      description:
        "Save many connections at once, SSH or database hosts. Returns how many landed and their "
        + "new ids. Nothing is saved when one item is refused.",
      risk: "prompt",
      schema: z.object({ items: z.array(z.object(CONNECTION_INPUT)).min(1) }),
      execute: async (raw) => {
        const inputs = async (a: Record<string, unknown>) => {
          const items = [];
          for (const [i, item] of (a.items as Record<string, unknown>[]).entries()) {
            const input = await toInput(ports, item);
            if (typeof input === "string") return `item ${i}: ${input}`;
            items.push(input);
          }
          return items;
        };
        const early = await inputs(raw);
        if (typeof early === "string") return refusal(early);
        return op(
          "connection_bulk_import",
          "agent.object_created",
          (a) => ({ objectType: "connection", count: (a.items as unknown[]).length }),
          raw,
          async (a) => {
            const items = await inputs(a);
            if (typeof items === "string") return refusal(items);
            const created = await ports.api.connections.bulkImport(items);
            return { imported: created.length, ids: created.map((c) => c.id) };
          },
        );
      },
    },
  ];
}
