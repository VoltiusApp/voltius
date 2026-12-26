import type { ParsedConnection } from "./connectionUrl";
import { hostAndPort } from "@/utils/connectionType";

/** One `.pgpass` line without its password; null is libpq's `*` wildcard. */
export interface PgpassEntry {
  host: string | null;
  port: number | null;
  database: string | null;
  user: string | null;
}

export interface PgpassFile {
  path: string;
  found: boolean;
  entries: PgpassEntry[];
}

const ANY = "*";
const DEFAULT_SOCKET_DIRS = ["/var/run/postgresql", "/run/postgresql", "/tmp"];
const SOCKET_FILE = /\/\.s\.PGSQL\.(\d+)$/;

function socketDir(path: string): string {
  return path.replace(SOCKET_FILE, "").replace(/\/+$/, "") || "/";
}

/** libpq looks a socket up by its directory, and as `localhost` when that is its default directory. */
export function pgpassMatchesSocket(entry: PgpassEntry, socketPath: string): boolean {
  const filePort = SOCKET_FILE.exec(socketPath)?.[1];
  if (entry.port !== null && filePort !== undefined && entry.port !== Number(filePort)) return false;
  if (entry.host === null) return true;
  const dir = socketDir(socketPath);
  return entry.host === "localhost" ? DEFAULT_SOCKET_DIRS.includes(dir) : socketDir(entry.host) === dir;
}

/** On the socket route an entry libpq would use for that socket keeps the socket path as the host. */
export function pgpassConnection(entry: PgpassEntry, password: string | null, socketPath?: string): ParsedConnection {
  const keepSocket = !!socketPath && pgpassMatchesSocket(entry, socketPath);
  return {
    engine: "postgres",
    host: keepSocket ? socketPath : (entry.host ?? ""),
    ...(entry.port !== null && { port: entry.port }),
    database: entry.database ?? "",
    user: entry.user ?? "",
    ...(password ? { password } : {}),
  };
}

export function pgpassLabel(entry: PgpassEntry): { name: string; sub: string } {
  return {
    name: `${entry.user ?? ANY}@${entry.host ?? ANY}`,
    sub: `${hostAndPort({ host: entry.host ?? ANY, port: entry.port ?? ANY })}/${entry.database ?? ANY}`,
  };
}
