import { Channel, invoke } from "@/lib/invoke";
import { getSecret } from "@/services/vault";
import { prepareSshDial } from "@/services/sftpTarget";
import type { ResolvedJumpHost } from "@/services/credentials";
import type { ProxySpec } from "@/services/proxy";
import type { KnockSpec } from "@/services/portKnock";
import type { Connection, DatabaseEngine, DatabaseSettings, DatabaseTlsMode } from "@/types";

export type DbValue =
  | { t: "null" }
  | { t: "bool"; v: boolean }
  | { t: "int"; v: number }
  | { t: "float"; v: number }
  | { t: "text"; v: string }
  | { t: "bytes"; v: { len: number; hex: string } };

export interface DbColumn { name: string; type_name: string }
export interface DbExecSummary { rows_affected: number | null; truncated: boolean; elapsed_ms: number }

export type DbEvent =
  | { kind: "begin_result"; columns: DbColumn[] }
  | { kind: "rows"; rows: DbValue[][] }
  | { kind: "done"; summary: DbExecSummary };

export interface DbColumnNode { name: string; type_name: string; nullable: boolean; primary_key: boolean }
export interface DbTableNode { name: string; kind: "table" | "view"; columns: DbColumnNode[] }
export interface DbSchemaNode { name: string; tables: DbTableNode[] }
export interface DbSchemaTree { schemas: DbSchemaNode[] }

export interface DbOpenOptions {
  engine: DatabaseEngine;
  host: string;
  port: number;
  database?: string;
  username: string;
  password?: string;
  tlsMode?: DatabaseTlsMode;
  caPem?: string;
  readOnly?: boolean;
  sqlitePath?: string;
}

export interface DbRoute {
  jumpHosts?: ResolvedJumpHost[];
  proxy?: ProxySpec | null;
  knock?: KnockSpec | null;
}

export function dbOpen(sessionId: string, options: DbOpenOptions, route: DbRoute = {}): Promise<void> {
  return invoke("db_open", {
    sessionId,
    options,
    jumpHosts: route.jumpHosts?.length ? route.jumpHosts : null,
    proxy: route.proxy ?? null,
    knock: route.knock ?? null,
  });
}

export function dbExecute(sessionId: string, sql: string, rowLimit: number, onEvent: (event: DbEvent) => void): Promise<void> {
  return invoke("db_execute", { sessionId, sql, rowLimit, onEvent: new Channel<DbEvent>(onEvent) });
}

export function dbSchema(sessionId: string): Promise<DbSchemaTree> {
  return invoke("db_schema", { sessionId });
}

/** Statement ranges as JS string offsets, comments and separators excluded. */
export function dbSplit(engine: DatabaseEngine, sql: string): Promise<[number, number][]> {
  return invoke("db_split", { engine, sql });
}

export function dbCancel(sessionId: string): Promise<void> {
  return invoke("db_cancel", { sessionId });
}

export function dbClose(sessionId: string): Promise<void> {
  return invoke("db_close", { sessionId });
}

async function caPemOf(settings: DatabaseSettings): Promise<string | undefined> {
  return settings.ca_key_id ? (await getSecret(`key:${settings.ca_key_id}:public`)) ?? undefined : undefined;
}

async function dialPlan(conn: Connection, settings: DatabaseSettings, password?: string): Promise<{ username: string; password?: string; route: DbRoute }> {
  if (settings.engine === "sqlite") return { username: "", route: {} };
  const [creds, jumpHosts, { proxy, knock }] = await prepareSshDial(conn);
  return { username: creds.username, password: password ?? creds.password, route: { jumpHosts, proxy, knock } };
}

/** `password`: one typed but not saved yet, as the host editor's Test sends. */
export async function openDatabase(
  conn: Connection,
  { sessionId = crypto.randomUUID(), password }: { sessionId?: string; password?: string } = {},
): Promise<string> {
  const settings = conn.database;
  if (!settings) throw new Error("This host has no database settings");
  const [plan, caPem] = await Promise.all([dialPlan(conn, settings, password), caPemOf(settings)]);
  await dbOpen(sessionId, {
    engine: settings.engine,
    host: conn.host,
    port: conn.port,
    database: settings.database,
    username: plan.username,
    password: plan.password,
    tlsMode: settings.tls_mode,
    caPem,
    readOnly: settings.read_only,
    sqlitePath: settings.sqlite_path,
  }, plan.route);
  return sessionId;
}
