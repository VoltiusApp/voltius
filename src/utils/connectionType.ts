import type { Connection, DatabaseEngine, DatabaseSettings } from "@/types";

export function isFileOnlyProtocol(c: Pick<Connection, "connection_type">): boolean {
  return c.connection_type === "ftp" || c.connection_type === "webdav";
}

/** Web hosts (HTTP/HTTPS) open a web UI in a webview: no terminal and no file browser. */
export function isWebProtocol(c: Pick<Connection, "connection_type">): boolean {
  return c.connection_type === "web";
}

export function isDatabaseProtocol(c: Pick<Connection, "connection_type">): boolean {
  return c.connection_type === "database";
}

export function opensTerminal(c: Pick<Connection, "connection_type">): boolean {
  return !isFileOnlyProtocol(c) && !isWebProtocol(c) && !isDatabaseProtocol(c);
}

/** Serial hosts are ruled out by each caller, which tells them apart differently. */
export function hasFileBrowser(c: Pick<Connection, "connection_type">): boolean {
  return !isWebProtocol(c) && !isDatabaseProtocol(c);
}

export const DATABASE_ENGINE_LABELS: Record<DatabaseEngine, string> = {
  postgres: "PostgreSQL",
  mysql: "MySQL",
  mariadb: "MariaDB",
  mssql: "SQL Server",
  sqlite: "SQLite",
};

export const DATABASE_ENGINE_SHORT_LABELS: Record<DatabaseEngine, string> = {
  postgres: "PG",
  mysql: "MySQL",
  mariadb: "MariaDB",
  mssql: "MSSQL",
  sqlite: "SQLite",
};

export const DATABASE_ENGINES = Object.keys(DATABASE_ENGINE_LABELS) as DatabaseEngine[];

type DatabaseHost = Pick<Connection, "host"> & { database?: Pick<DatabaseSettings, "engine" | "database" | "sqlite_path"> };

/** What the host card's connect preview names: `database@host`, or a SQLite file's name. */
export function databasePreview({ host, database }: DatabaseHost): { user: string; target: string } {
  if (database?.engine === "sqlite") return { user: "", target: database.sqlite_path?.split(/[\\/]/).pop() ?? "" };
  return { user: database?.database ?? "", target: host };
}

/** `Engine · database`, or `SQLite · path`; the host stands in for a missing database name. */
export function databaseSubtitle({ host, database }: DatabaseHost): string {
  if (!database) return host;
  const target = database.engine === "sqlite" ? database.sqlite_path : database.database || host;
  return [DATABASE_ENGINE_LABELS[database.engine], target].filter(Boolean).join(" · ");
}

export function databaseDefaultPort(engine: DatabaseEngine): number | undefined {
  switch (engine) {
    case "postgres": return 5432;
    case "mysql":
    case "mariadb": return 3306;
    case "mssql": return 1433;
    case "sqlite": return undefined;
  }
}

export function webDefaultPort(secure: boolean | undefined): number {
  return secure ? 443 : 80;
}

/** URL a web host opens. Brackets a bare IPv6 literal and drops the scheme's default port. */
export function webUrl(c: Pick<Connection, "host" | "port" | "web_secure">): string {
  const host = c.host.includes(":") && !c.host.startsWith("[") ? `[${c.host}]` : c.host;
  const port = c.port && c.port !== webDefaultPort(c.web_secure) ? `:${c.port}` : "";
  return `${c.web_secure ? "https" : "http"}://${host}${port}/`;
}

export function protocolLabel(c: Pick<Connection, "connection_type" | "ftp_secure" | "web_secure" | "database">): string {
  switch (c.connection_type) {
    case "serial": return "SERIAL";
    case "ftp": return c.ftp_secure ? "FTPS" : "FTP";
    case "webdav": return "WebDAV";
    case "web": return c.web_secure ? "HTTPS" : "HTTP";
    case "database": return c.database ? DATABASE_ENGINE_SHORT_LABELS[c.database.engine] : "DB";
    default: return "SSH";
  }
}

export interface WebdavTarget {
  url: string;
  host: string;
  port: number;
  secure: boolean;
}

/** Mirrors `DavBase::parse` in src-tauri/src/webdav/paths.rs. */
export function parseWebdavUrl(raw: string): WebdavTarget | null {
  let u: URL;
  try {
    u = new URL(raw.trim());
  } catch {
    return null;
  }
  if (u.protocol !== "http:" && u.protocol !== "https:") return null;
  if (!u.hostname || u.username || u.password || u.search || u.hash || raw.includes("?") || raw.includes("#")) return null;
  if (!u.pathname.endsWith("/")) u.pathname += "/";
  const secure = u.protocol === "https:";
  return {
    url: u.toString(),
    host: u.hostname.replace(/^\[|\]$/g, ""),
    port: u.port ? Number(u.port) : secure ? 443 : 80,
    secure,
  };
}
