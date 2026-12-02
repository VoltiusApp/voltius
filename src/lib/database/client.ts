import { invoke } from "@/lib/invoke";
import { scriptBatches } from "./script";
import type { SavedConnection } from "./profiles";
import { closePfTunnel, openPfTunnel } from "@/services/portForwardingTunnels";
import { withLeaveLockSuppressed } from "@/services/leaveLockSuppression";
import {
  saveGridEdits,
  type Cell,
  type DatabaseEngine,
  type GridEdit,
  type GridTable,
  type Statement,
} from "./gridEdits";
import type { TlsMode } from "./types";

type WireCell =
  | { type: "null" }
  | { type: "integer" | "real" | "text" | "blob"; value: string };
export interface ResultSet {
  columns: string[];
  rows: Cell[][];
  affected: number | null;
  truncated: boolean;
}
interface WireResult extends Omit<ResultSet, "rows"> {
  rows: WireCell[][];
}
export interface Profile {
  engine: DatabaseEngine;
  host: string;
  port: number;
  database: string;
  user: string;
  caPem?: string;
  tlsServerName?: string;
  /** Legacy switch. `tlsMode` wins when both are present. */
  disableTls?: boolean;
  tlsMode?: TlsMode;
  /** Login timeout in seconds (1–120, default 10). */
  connectTimeout?: number;
  /** Reported to the server (pg application_name, SQL Server applicationName, MariaDB connectionAttributes). */
  applicationName?: string;
  /** Statements run once after login, e.g. SET statements. */
  initSql?: string;
  /** PostgreSQL search_path head. */
  defaultSchema?: string;
  /** Public PEM certificate for client authentication (PostgreSQL, MySQL, MariaDB). */
  clientCertPem?: string;
}

/** Effective TLS mode of a profile, honoring the legacy `disableTls` flag. */
export function tlsModeOf(profile: Profile): TlsMode {
  return profile.tlsMode ?? (profile.disableTls ? "disable" : "verify-full");
}

export interface DatabaseSession {
  id: string;
  name: string;
  engine: DatabaseEngine;
  writable: boolean;
  tunnel?: { session: string; id: string };
  /** Database the connection is attached to (SQLite: "main"). */
  database: string;
  /** Product version reported by the driver, e.g. "PostgreSQL 16.4". */
  serverVersion: string;
  /** Saved profile this session was opened from. */
  saved?: { scope: string; id: string };
}

export interface ConnectOptions {
  /** Open another database on the same server with the saved credentials. */
  databaseOverride?: string;
  /** Client key PEM (PKCS#8) entered for this connection only. */
  clientKeyPem?: string;
}

export function decode(cell: WireCell): Cell {
  switch (cell.type) {
    case "null":
      return null;
    case "integer":
      return BigInt(cell.value);
    case "real":
      return Number(cell.value);
    case "text":
      return cell.value;
    case "blob":
      return Uint8Array.from(atob(cell.value), (c) => c.charCodeAt(0));
  }
}

export function encode(cell: Cell): WireCell {
  if (cell === null) return { type: "null" };
  if (cell instanceof Uint8Array) {
    let text = "";
    for (let i = 0; i < cell.length; i += 8192)
      text += String.fromCharCode(...cell.subarray(i, i + 8192));
    return { type: "blob", value: btoa(text) };
  }
  if (typeof cell === "bigint")
    return { type: "integer", value: cell.toString() };
  if (typeof cell === "number") return { type: "real", value: String(cell) };
  return { type: "text", value: String(cell) };
}

type Tunnel = NonNullable<DatabaseSession["tunnel"]>;

/** Opens the SSH forward (if any), runs `use` with the local port and closes the forward on failure. */
async function withRoute<T>(
  profile: Profile,
  sshSession: string,
  use: (port: number, tunnel: Tunnel | undefined) => Promise<T>,
  keepOnSuccess: (value: T) => boolean,
): Promise<T> {
  let tunnel: Tunnel | undefined;
  try {
    let port = profile.port;
    if (profile.engine !== "sqlite" && sshSession) {
      const opened = await openPfTunnel({
        sessionId: sshSession,
        bindHost: "127.0.0.1",
        localPort: 0,
        remoteHost: profile.host,
        remotePort: port,
        tunnelType: "local",
      });
      tunnel = { session: sshSession, id: opened.id };
      port = opened.local_port;
      if (!Number.isInteger(port) || port < 1 || port > 65535)
        throw Error(
          "The SSH tunnel did not return a usable local port. Reopen the SSH session and try again.",
        );
    }
    const value = await use(port, tunnel);
    if (tunnel && !keepOnSuccess(value))
      await closePfTunnel(tunnel.session, tunnel.id).catch(() => undefined);
    return value;
  } catch (error) {
    if (tunnel)
      await closePfTunnel(tunnel.session, tunnel.id).catch(() => undefined);
    throw error;
  }
}

function openArgs(
  profile: Profile,
  password: string,
  port: number,
  tunnel: boolean,
  saved: SavedConnection | undefined,
  options: ConnectOptions,
) {
  return {
    profile:
      profile.engine === "sqlite"
        ? null
        : {
            ...profile,
            tlsMode: tlsModeOf(profile),
            disableTls: tlsModeOf(profile) === "disable",
            password,
            port,
            tunnel,
            clientKeyPem: options.clientKeyPem ?? null,
          },
    ...(saved
      ? {
          saved: { scope: saved.scope, id: saved.id, revision: saved.revision },
          sshHost: saved.sshHost,
        }
      : {}),
    databaseOverride: options.databaseOverride ?? null,
  };
}

interface Opened {
  id: string;
  name: string;
  database: string;
  serverVersion: string;
  writable: boolean;
}

/**
 * Opens a connection. `writable` false opens the session read-only on every
 * engine; a saved profile marked read-only is enforced by the backend anyway.
 */
export async function connect(
  profile: Profile,
  password: string,
  sshSession: string,
  writable: boolean,
  saved?: SavedConnection,
  options: ConnectOptions = {},
): Promise<DatabaseSession | null> {
  return withRoute(
    profile,
    sshSession,
    async (port, tunnel) => {
      const args = {
        ...openArgs(profile, password, port, !!tunnel, saved, options),
        writable,
      };
      const open = () => invoke<Opened | null>("database_open", args);
      const result =
        profile.engine === "sqlite" && !saved
          ? await withLeaveLockSuppressed(open)
          : await open();
      return result
        ? {
            id: result.id,
            name: result.name,
            database: result.database,
            serverVersion: result.serverVersion,
            engine: profile.engine,
            writable: result.writable,
            tunnel,
            saved: saved ? { scope: saved.scope, id: saved.id } : undefined,
          }
        : null;
    },
    (session) => !!session,
  );
}

/** Logs in and out again. Resolves with the server version or rejects with the driver's reason. */
export async function testConnection(
  profile: Profile,
  password: string,
  sshSession: string,
  saved?: SavedConnection,
  options: ConnectOptions = {},
): Promise<{ serverVersion: string; elapsedMs: number }> {
  return withRoute(
    profile,
    sshSession,
    async (port, tunnel) => {
      const started = performance.now();
      const serverVersion = await invoke<string>(
        "database_test",
        openArgs(profile, password, port, !!tunnel, saved, options),
      );
      return { serverVersion, elapsedMs: Math.round(performance.now() - started) };
    },
    () => false,
  );
}

export async function disconnect(session: DatabaseSession) {
  try {
    await invoke("database_close", { id: session.id });
  } finally {
    if (session.tunnel)
      await closePfTunnel(session.tunnel.session, session.tunnel.id);
  }
}

/** Cancels the statement running on this session without closing the connection. */
export function cancel(id: string): Promise<void> {
  return invoke("database_cancel", { id });
}

/** Default and maximum rows one result set may return to the UI. */
export const DEFAULT_MAX_ROWS = 500;
export const MAX_ROWS_LIMIT = 10_000;

function request<T>(
  id: string,
  op: string,
  statement?: Statement,
  maxRows?: number,
) {
  return invoke<T>("database_request", {
    id,
    op,
    sql: statement?.sql ?? "",
    parameters: statement?.parameters.map(encode) ?? [],
    maxRows: maxRows ?? null,
  });
}

export interface QueryOptions {
  /** Rows returned per result set before `truncated` is set (default 500, max 10,000). */
  maxRows?: number;
}

export async function query(
  id: string,
  statement: Statement,
  options: QueryOptions = {},
): Promise<ResultSet[]> {
  const maxRows =
    options.maxRows === undefined
      ? undefined
      : Math.min(Math.max(1, Math.floor(options.maxRows)), MAX_ROWS_LIMIT);
  return (await request<WireResult[]>(id, "query", statement, maxRows)).map(
    (r) => ({
      ...r,
      rows: r.rows.map((row) => row.map(decode)),
    }),
  );
}

export const transaction = (id: string, op: "begin" | "commit" | "rollback") =>
  request<void>(id, op);

export async function runScript(
  session: DatabaseSession,
  sql: string,
  onBatch?: (done: number, total: number) => void,
): Promise<number> {
  if (new TextEncoder().encode(sql).length > 1024 * 1024)
    throw Error("SQL script exceeds 1 MiB");
  if (session.engine === "sqlite")
    return request<number>(session.id, "script", { sql, parameters: [] });
  const batches = scriptBatches(session.engine, sql);
  for (const [i, batch] of batches.entries()) {
    try {
      await query(session.id, { sql: batch, parameters: [] });
      onBatch?.(i + 1, batches.length);
    } catch (e) {
      throw Error(
        "Batch " +
          (i + 1) +
          " failed after " +
          i +
          " completed. Earlier changes may be committed. " +
          String(e),
      );
    }
  }
  return batches.length;
}

/**
 * Writes grid edits. Outside a user transaction the edits run in their own
 * transaction; inside one (`inTransaction`) they join it and the user commits.
 */
export async function applyEdits(
  session: DatabaseSession,
  table: GridTable,
  edits: GridEdit[],
  inTransaction = false,
) {
  const statements = {
    rows: async (statement: Statement) =>
      (await query(session.id, statement))[0].rows,
    execute: async (statement: Statement) =>
      (await query(session.id, statement))[0]?.affected ?? -1,
  };
  await saveGridEdits(
    {
      engine: session.engine,
      positionalParameters: true,
      async writeTransaction(run) {
        if (inTransaction) return run(statements);
        await transaction(session.id, "begin");
        try {
          const value = await run(statements);
          await transaction(session.id, "commit");
          return value;
        } catch (e) {
          try {
            await transaction(session.id, "rollback");
          } catch {
            throw Error(
              "Transaction outcome unknown. Reconnect and verify the rows before retrying.",
            );
          }
          throw e;
        }
      },
    },
    table,
    edits,
  );
}

/** Encrypted per-vault storage for workbench data that must not sit in localStorage. */
export type StoreKind = "queries" | "history";

export async function storeGet(scope: string, kind: StoreKind): Promise<string | null> {
  return invoke<string | null>("database_store_get", { scope, kind });
}

export async function storeSet(scope: string, kind: StoreKind, value: string): Promise<void> {
  if (value.length > 1024 * 1024) throw Error("Stored workbench data exceeds 1 MiB");
  await invoke("database_store_set", { scope, kind, value });
}
