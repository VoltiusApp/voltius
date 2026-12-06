import type { ParsedConnection } from "./connectionUrl";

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

export function pgpassConnection(entry: PgpassEntry, password: string | null): ParsedConnection {
  return {
    engine: "postgres",
    host: entry.host ?? "",
    ...(entry.port !== null && { port: entry.port }),
    database: entry.database ?? "",
    user: entry.user ?? "",
    ...(password ? { password } : {}),
  };
}

export function pgpassLabel(entry: PgpassEntry): { name: string; sub: string } {
  return {
    name: `${entry.user ?? ANY}@${entry.host ?? ANY}`,
    sub: `${entry.host ?? ANY}:${entry.port ?? ANY}/${entry.database ?? ANY}`,
  };
}
