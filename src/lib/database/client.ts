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
  disableTls?: boolean;
}
export interface DatabaseSession {
  id: string;
  name: string;
  engine: DatabaseEngine;
  writable: boolean;
  tunnel?: { session: string; id: string };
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

export async function connect(
  profile: Profile,
  password: string,
  sshSession: string,
  writable: boolean,
  saved?: SavedConnection,
) {
  let tunnel: DatabaseSession["tunnel"];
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
    const args = {
      profile:
        profile.engine === "sqlite"
          ? null
          : { ...profile, password, port, tunnel: !!tunnel },
      writable,
      ...(saved
        ? {
            saved: {
              scope: saved.scope,
              id: saved.id,
              revision: saved.revision,
            },
            sshHost: saved.sshHost,
          }
        : {}),
    };
    const open = () =>
      invoke<{ id: string; name: string } | null>("database_open", args);
    const result =
      profile.engine === "sqlite" && !saved
        ? await withLeaveLockSuppressed(open)
        : await open();
    return result
      ? {
          ...result,
          engine: profile.engine,
          writable: profile.engine !== "sqlite" || writable,
          tunnel,
        }
      : null;
  } catch (error) {
    if (tunnel)
      await closePfTunnel(tunnel.session, tunnel.id).catch(() => undefined);
    throw error;
  }
}

export async function disconnect(session: DatabaseSession) {
  try {
    await invoke("database_close", { id: session.id });
  } finally {
    if (session.tunnel)
      await closePfTunnel(session.tunnel.session, session.tunnel.id);
  }
}

function request<T>(id: string, op: string, statement?: Statement) {
  return invoke<T>("database_request", {
    id,
    op,
    sql: statement?.sql ?? "",
    parameters: statement?.parameters.map(encode) ?? [],
  });
}
export async function query(
  id: string,
  statement: Statement,
): Promise<ResultSet[]> {
  return (await request<WireResult[]>(id, "query", statement)).map((r) => ({
    ...r,
    rows: r.rows.map((row) => row.map(decode)),
  }));
}

export const transaction = (id: string, op: "begin" | "commit" | "rollback") =>
  request<void>(id, op);

export async function runScript(
  session: DatabaseSession,
  sql: string,
): Promise<number> {
  if (new TextEncoder().encode(sql).length > 1024 * 1024)
    throw Error("SQL script exceeds 1 MiB");
  if (session.engine === "sqlite")
    return request<number>(session.id, "script", { sql, parameters: [] });
  const batches = scriptBatches(session.engine, sql);
  for (const [i, batch] of batches.entries()) {
    try {
      await query(session.id, { sql: batch, parameters: [] });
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

export async function applyEdits(
  session: DatabaseSession,
  table: GridTable,
  edits: GridEdit[],
) {
  await saveGridEdits(
    {
      engine: session.engine,
      positionalParameters: true,
      async writeTransaction(run) {
        await transaction(session.id, "begin");
        try {
          const value = await run({
            rows: async (statement) =>
              (await query(session.id, statement))[0].rows,
            execute: async (statement) =>
              (await query(session.id, statement))[0]?.affected ?? -1,
          });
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
