import type { DatabaseEngine, DatabaseSettings, DatabaseTlsMode } from "@/types";

type NetworkEngine = Exclude<DatabaseEngine, "sqlite">;

export type ParsedConnection =
  | { engine: "sqlite"; sqlitePath: string }
  | {
    engine: NetworkEngine;
    host: string;
    port?: number;
    database: string;
    user: string;
    password?: string;
    tlsMode?: DatabaseTlsMode;
  };

export type UrlProblem = "unreadable" | "namedInstance";
type Read = ParsedConnection | UrlProblem | null;

const NETWORK_SCHEMES = new Map<string, NetworkEngine>([
  ["postgres", "postgres"],
  ["postgresql", "postgres"],
  ["pgsql", "postgres"],
  ["mysql", "mysql"],
  ["mariadb", "mariadb"],
  ["sqlserver", "mssql"],
  ["mssql", "mssql"],
]);

const NETWORK_URL = /^(?:jdbc:)?([a-z][a-z0-9]*)(?:\+[\w.-]+)?:\/\/(.*)$/is;
const SQLITE_URL = /^(?:jdbc:)?(sqlite3?|file):(.*)$/is;
const FILE_PATH = /^(?:~|\.{1,2})?[\\/]|^[a-z]:[\\/]/i;
const SQLITE_EXTENSION = /\.(?:db|db3|sqlite|sqlite3|s3db|sl3)$/i;

type Params = Map<string, string>;

const normalize = (text: string) => text.toLowerCase().replace(/[\s_-]/g, "");

function decode(text: string): string {
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
}

const networkEngine = (scheme: string) => NETWORK_SCHEMES.get(scheme.toLowerCase());

const isSqliteFile = (text: string) => FILE_PATH.test(text) && SQLITE_EXTENSION.test(text);

function sqlitePath(rest: string): string {
  let path = decode(rest.replace(/[?#].*$/s, ""));
  if (path.startsWith("//")) path = path.slice(2).replace(/^\/{2,}/, "/");
  return /^\/[a-z]:[\\/]/i.test(path) ? path.slice(1) : path;
}

function param(params: Params, ...keys: string[]): string | undefined {
  for (const key of keys) {
    const value = params.get(normalize(key));
    if (value !== undefined) return value;
  }
  return undefined;
}

function flag(value: string | undefined): boolean | undefined {
  if (value === undefined) return undefined;
  const v = normalize(value);
  if (["true", "yes", "1", "on", "mandatory", "strict", "required"].includes(v)) return true;
  if (["false", "no", "0", "off", "optional", "disabled"].includes(v)) return false;
  return undefined;
}

const PG_SSLMODE = new Map<string, DatabaseTlsMode>([
  ["disable", "disable"],
  ["require", "no_verify"],
  ["verifyca", "verify"],
  ["verifyfull", "verify"],
]);

const MYSQL_SSLMODE = new Map<string, DatabaseTlsMode>([
  ["disabled", "disable"],
  ["disable", "disable"],
  ["false", "disable"],
  ["required", "no_verify"],
  ["require", "no_verify"],
  ["trust", "no_verify"],
  ["skipverify", "no_verify"],
  ["verifyca", "verify"],
  ["verifyidentity", "verify"],
  ["verifyfull", "verify"],
  ["true", "verify"],
]);

function tlsModeOf(engine: NetworkEngine, params: Params): DatabaseTlsMode | undefined {
  if (engine === "mssql") {
    const encrypt = flag(param(params, "encrypt"));
    if (encrypt === false) return "disable";
    if (encrypt === undefined) return undefined;
    return flag(param(params, "trustServerCertificate")) ? "no_verify" : "verify";
  }
  const mode = engine === "postgres" ? param(params, "sslmode") : param(params, "sslmode", "tls");
  if (mode !== undefined) return (engine === "postgres" ? PG_SSLMODE : MYSQL_SSLMODE).get(normalize(mode));
  const ssl = flag(param(params, "ssl", "useSSL", "requireSSL"));
  if (ssl === undefined) return undefined;
  if (!ssl) return "disable";
  return flag(param(params, "verifyServerCertificate")) ? "verify" : "no_verify";
}

function parsePort(text: string | undefined): number | undefined | null {
  if (!text) return undefined;
  const port = Number(text);
  return /^\d+$/.test(text) && port >= 1 && port <= 65535 ? port : null;
}

function splitHostPort(text: string): { host: string; port?: string } {
  const v6 = /^\[([^\]]*)\](?::(.*))?$/.exec(text);
  if (v6) return { host: v6[1], port: v6[2] };
  const colon = text.lastIndexOf(":");
  if (colon >= 0 && text.indexOf(":") === colon) return { host: text.slice(0, colon), port: text.slice(colon + 1) };
  return { host: text };
}

function queryParams(query: string): Params {
  const params: Params = new Map();
  for (const part of query.split("&")) {
    if (!part) continue;
    const eq = part.indexOf("=");
    params.set(normalize(decode(eq < 0 ? part : part.slice(0, eq))), eq < 0 ? "" : decode(part.slice(eq + 1)));
  }
  return params;
}

interface Endpoint { host: string; port?: string; database?: string; user?: string; password?: string }

function network(engine: NetworkEngine, endpoint: Endpoint, params: Params): Read {
  const port = parsePort(endpoint.port ?? param(params, "port", "portNumber"));
  if (port === null || !endpoint.host || (engine === "mssql" && endpoint.host.startsWith("/"))) return null;
  const [host, instance] = endpoint.host.split("\\");
  if (instance !== undefined && engine !== "mssql") return null;
  if (instance !== undefined && port === undefined) return "namedInstance";
  const tlsMode = tlsModeOf(engine, params);
  const password = endpoint.password ?? param(params, "password", "pwd");
  return {
    engine,
    host,
    ...(port !== undefined && { port }),
    database: param(params, "dbname", "database", "databaseName", "initialCatalog") ?? endpoint.database ?? "",
    user: endpoint.user || param(params, "user", "username", "userName", "userId", "uid") || "",
    ...(password !== undefined && { password }),
    ...(tlsMode && { tlsMode }),
  };
}

function parseUrlBody(engine: NetworkEngine, rest: string): Read {
  const queryAt = rest.indexOf("?");
  const head = queryAt < 0 ? rest : rest.slice(0, queryAt);
  const params = queryParams(queryAt < 0 ? "" : rest.slice(queryAt + 1).split("#")[0]);
  const at = head.lastIndexOf("@");
  const userinfo = at < 0 ? "" : head.slice(0, at);
  const location = head.slice(at + 1).split("#")[0];
  const slash = location.indexOf("/");
  const authority = slash < 0 ? location : location.slice(0, slash);
  const path = slash < 0 ? "" : decode(location.slice(slash + 1).replace(/\/+$/, ""));
  const colon = userinfo.indexOf(":");
  const first = splitHostPort(decode(authority.split(",")[0]));
  const hostParam = param(params, "host", "server");
  const fallback = hostParam ? splitHostPort(hostParam.split(",")[0]) : { host: "" };
  const socket = engine === "mysql" || engine === "mariadb" ? param(params, "unix_socket", "socket", "localSocket") : undefined;
  return network(engine, {
    host: socket || first.host || fallback.host,
    port: first.port || (first.host ? undefined : fallback.port),
    database: path || undefined,
    user: decode(colon < 0 ? userinfo : userinfo.slice(0, colon)),
    password: colon < 0 ? undefined : decode(userinfo.slice(colon + 1)),
  }, params);
}

/** `host:1433;databaseName=x;password={a;b}}c}`, braces quoting values as in mssql-jdbc. */
function semicolonProps(text: string): { head: string; params: Params } {
  const parts: string[] = [];
  let part = "";
  let braced = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (braced) {
      if (c === "}" && text[i + 1] === "}") {
        part += "}";
        i++;
      } else if (c === "}") braced = false;
      else part += c;
    } else if (c === "{" && /=\s*$/.test(part)) braced = true;
    else if (c === ";") {
      parts.push(part);
      part = "";
    } else part += c;
  }
  parts.push(part);
  const head = parts[0].includes("=") ? "" : parts.shift() ?? "";
  const params: Params = new Map();
  for (const entry of parts) {
    const eq = entry.indexOf("=");
    if (eq > 0) params.set(normalize(entry.slice(0, eq)), entry.slice(eq + 1).trim());
  }
  return { head, params };
}

function parseSqlServerProps(rest: string): Read {
  const { head, params } = semicolonProps(rest);
  const server = (head || param(params, "serverName", "server") || "").trim().replace(/^tcp:/i, "");
  const comma = server.lastIndexOf(",");
  const { host, port } = comma >= 0 ? { host: server.slice(0, comma), port: server.slice(comma + 1) } : splitHostPort(server);
  return network("mssql", { host, port: port?.trim() || undefined }, params);
}

function read(input: string): Read {
  const net = NETWORK_URL.exec(input);
  const engine = net && networkEngine(net[1]);
  if (net && engine) {
    const rest = net[2];
    const semicolon = rest.indexOf(";");
    const query = rest.indexOf("?");
    if (engine === "mssql" && semicolon >= 0 && (query < 0 || semicolon < query)) return parseSqlServerProps(rest);
    return rest ? parseUrlBody(engine, rest) : null;
  }
  const sqlite = SQLITE_URL.exec(input);
  if (sqlite) {
    const path = sqlitePath(sqlite[2]);
    return path ? { engine: "sqlite", sqlitePath: path } : null;
  }
  return isSqliteFile(input) ? { engine: "sqlite", sqlitePath: input } : null;
}

const looksLikeConnectionUrl = (input: string) => {
  const net = NETWORK_URL.exec(input);
  const sqlite = SQLITE_URL.exec(input);
  if (net && networkEngine(net[1])) return true;
  if (sqlite) return sqlite[1].toLowerCase() !== "file" || SQLITE_EXTENSION.test(sqlitePath(sqlite[2]));
  return isSqliteFile(input);
};

/** null: not a database URL at all, so the text is left to the field. */
export function parseConnectionUrl(text: string): ParsedConnection | UrlProblem | null {
  const input = text.trim();
  if (!looksLikeConnectionUrl(input)) return null;
  return read(input) ?? "unreadable";
}

/** A URL without TLS options keeps the form's mode. */
export function databasePatchOf(c: ParsedConnection): Partial<DatabaseSettings> {
  if (c.engine === "sqlite") return { engine: c.engine, sqlite_path: c.sqlitePath };
  return { engine: c.engine, database: c.database, container: undefined, ...(c.tlsMode && { tls_mode: c.tlsMode }) };
}
