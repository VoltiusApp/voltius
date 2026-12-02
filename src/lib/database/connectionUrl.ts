// Connection string import/export: postgres://, mysql://, mariadb://,
// sqlserver://, jdbc:* URLs, ADO.NET/ODBC "Key=Value;" strings and ~/.pgpass.
//
// Choices worth knowing:
// - The user info ends at the last "@" before the query string, so unencoded
//   "@", "/" and ":" in passwords work; "?" and "#" must be percent-encoded.
// - Several hosts (postgres://a,b/db): the first one is used.
// - TLS: libpq prefer → "require" (encrypted without verification),
//   allow → "disable", verify-ca → "verify-full" (stricter, our only verifying mode).
// - A libpq Unix socket directory (host=/var/run/postgresql) becomes localhost.
// - sqlserver:// URLs follow go-mssqldb (path = instance, ?database=...);
//   jdbc:sqlserver:// and "sqlserver://host;databaseName=..." follow mssql-jdbc.
// - .pgpass wildcards are kept as "*" (port "*" becomes 0 = engine default);
//   the connection form treats "*" as "fill in yourself".
//
// CONTRACT: shared by the connection form and the explorer context menu.
import type { DatabaseEngine, TlsMode } from "./types.ts";

export interface ParsedConnection {
  engine: DatabaseEngine;
  host: string;
  port: number;
  database: string;
  user: string;
  /** Present only when the URL carried one. */
  password?: string;
  tlsMode?: TlsMode;
  applicationName?: string;
  connectTimeout?: number;
}

export const DEFAULT_PORTS: Record<DatabaseEngine, number> = {
  postgresql: 5432,
  mysql: 3306,
  mariadb: 3306,
  sqlserver: 1433,
  sqlite: 0,
};

const SCHEMES: Record<string, DatabaseEngine> = {
  postgres: "postgresql",
  postgresql: "postgresql",
  pgsql: "postgresql",
  mysql: "mysql",
  mariadb: "mariadb",
  sqlserver: "sqlserver",
  mssql: "sqlserver",
  sqlite: "sqlite",
  sqlite3: "sqlite",
};
const MAX_LENGTH = 4096;
const MAX_TIMEOUT = 120;

type Params = Map<string, string>;

function decode(text: string): string {
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
}

/** Lower-case keys without spaces: "SSL Mode" → "sslmode" (connect_timeout ≠ connectTimeout). */
function normalizeKey(key: string): string {
  return key.toLowerCase().replace(/\s+/g, "");
}

/** Lower-case option values without spaces, underscores or dashes: VERIFY_CA → verifyca. */
function normalizeValue(value: string): string {
  return value.toLowerCase().replace(/[\s_-]/g, "");
}

function get(params: Params, ...keys: string[]): string | undefined {
  for (const key of keys) {
    const value = params.get(normalizeKey(key));
    if (value !== undefined) return value;
  }
  return undefined;
}

function truthy(value: string | undefined): boolean | undefined {
  if (value === undefined) return undefined;
  const v = value.trim().toLowerCase();
  if (["true", "yes", "1", "on", "mandatory", "strict", "required"].includes(v)) return true;
  if (["false", "no", "0", "off", "optional", "disabled"].includes(v)) return false;
  return undefined;
}

function timeout(seconds: number | undefined): number | undefined {
  if (seconds === undefined || !Number.isFinite(seconds) || seconds <= 0) return undefined;
  return Math.min(MAX_TIMEOUT, Math.max(1, Math.ceil(seconds)));
}

function parsePort(text: string | undefined, engine: DatabaseEngine): number {
  if (text === undefined || text === "") return DEFAULT_PORTS[engine];
  const port = Number(text);
  if (!/^\d+$/.test(text) || port < 1 || port > 65535) throw Error("Invalid port: " + text);
  return port;
}

/** host[:port] or [v6]:port. */
function splitHost(text: string): { host: string; port?: string } {
  const v6 = /^\[([^\]]*)\](?::(.*))?$/.exec(text);
  if (v6) return { host: v6[1], port: v6[2] };
  const colon = text.lastIndexOf(":");
  if (colon >= 0 && text.indexOf(":") === colon) return { host: text.slice(0, colon), port: text.slice(colon + 1) };
  return { host: text };
}

// ---------------------------------------------------------------------------
// TLS, timeouts and application names per engine

const PG_SSL: Record<string, TlsMode> = {
  disable: "disable", allow: "disable", prefer: "require", require: "require",
  "verify-ca": "verify-full", "verify-full": "verify-full",
};
const MYSQL_SSL: Record<string, TlsMode> = {
  disabled: "disable", disable: "disable", preferred: "require", required: "require",
  require: "require", trust: "require", verifyca: "verify-full", verifyidentity: "verify-full",
  verifyfull: "verify-full", "skip-verify": "require", skipverify: "require",
};

function tlsMode(engine: DatabaseEngine, params: Params): TlsMode | undefined {
  if (engine === "postgresql") {
    const mode = get(params, "sslmode");
    if (mode !== undefined) return PG_SSL[mode.toLowerCase()];
    const ssl = truthy(get(params, "ssl"));
    return ssl === undefined ? undefined : ssl ? "verify-full" : "disable";
  }
  if (engine === "sqlserver") {
    const encrypt = truthy(get(params, "encrypt", "use encryption for data"));
    const trust = truthy(get(params, "trustServerCertificate"));
    if (encrypt === false) return "disable";
    if (trust) return "require";
    return encrypt ? "verify-full" : undefined;
  }
  const mode = get(params, "sslmode", "ssl-mode");
  if (mode !== undefined) return MYSQL_SSL[normalizeValue(mode)];
  const tls = get(params, "tls");
  if (tls !== undefined) return tls === "true" ? "verify-full" : MYSQL_SSL[normalizeValue(tls)] ?? (truthy(tls) === false ? "disable" : undefined);
  const ssl = truthy(get(params, "useSSL", "ssl", "requireSSL"));
  if (ssl === undefined) return undefined;
  if (!ssl) return "disable";
  if (truthy(get(params, "trustServerCertificate")) || truthy(get(params, "verifyServerCertificate")) === false)
    return "require";
  if (truthy(get(params, "verifyServerCertificate"))) return "verify-full";
  return engine === "mysql" ? "require" : "verify-full";
}

function connectTimeout(engine: DatabaseEngine, params: Params): number | undefined {
  const seconds = get(params, "connect_timeout", "loginTimeout", "connection timeout", "timeout");
  if (seconds !== undefined) return timeout(Number(seconds));
  const value = get(params, "connectTimeout");
  if (value === undefined) return undefined;
  // MySQL/MariaDB Connector/J count milliseconds, PgJDBC seconds.
  return timeout(engine === "mysql" || engine === "mariadb" ? Number(value) / 1000 : Number(value));
}

function applicationName(params: Params): string | undefined {
  const name = get(params, "application_name", "applicationName", "application name", "app");
  if (name) return name;
  const attributes = get(params, "connectionAttributes");
  const program = attributes ? /(?:^|,)program_name:([^,]*)/.exec(attributes) : null;
  return program ? program[1] : undefined;
}

function finish(
  engine: DatabaseEngine,
  base: { host: string; port: number; database: string; user: string; password?: string },
  params: Params,
): ParsedConnection {
  const host = base.host.startsWith("/") ? "localhost" : base.host;
  if (!host) throw Error("The connection URL has no host");
  const result: ParsedConnection = { engine, host, port: base.port, database: base.database, user: base.user };
  if (base.password !== undefined) result.password = base.password;
  const tls = tlsMode(engine, params);
  if (tls) result.tlsMode = tls;
  const name = applicationName(params);
  if (name) result.applicationName = name.slice(0, 128);
  const seconds = connectTimeout(engine, params);
  if (seconds) result.connectTimeout = seconds;
  return result;
}

// ---------------------------------------------------------------------------
// Parsers

function queryParams(query: string, separators: RegExp): Params {
  const params: Params = new Map();
  for (const part of query.split(separators)) {
    if (!part) continue;
    const eq = part.indexOf("=");
    const key = decode(eq < 0 ? part : part.slice(0, eq));
    params.set(normalizeKey(key), eq < 0 ? "" : decode(part.slice(eq + 1)));
  }
  return params;
}

function parseUrl(engine: DatabaseEngine, rest: string): ParsedConnection {
  const fragment = rest.indexOf("#", Math.max(0, rest.indexOf("?")));
  const body = fragment >= 0 && rest.indexOf("?") >= 0 ? rest.slice(0, fragment) : rest;
  const queryAt = body.indexOf("?");
  const beforeQuery = queryAt < 0 ? body : body.slice(0, queryAt);
  const params = queryParams(queryAt < 0 ? "" : body.slice(queryAt + 1), /&/);
  const at = beforeQuery.lastIndexOf("@");
  const userinfo = at < 0 ? "" : beforeQuery.slice(0, at);
  const hostAndPath = beforeQuery.slice(at + 1);
  const slash = hostAndPath.indexOf("/");
  const authority = slash < 0 ? hostAndPath : hostAndPath.slice(0, slash);
  const path = slash < 0 ? "" : decode(hostAndPath.slice(slash + 1).replace(/\/+$/, ""));
  const colon = userinfo.indexOf(":");
  const user = decode(colon < 0 ? userinfo : userinfo.slice(0, colon));
  const password = colon < 0 ? undefined : decode(userinfo.slice(colon + 1));
  const first = splitHost(decode(authority.split(",")[0] ?? ""));
  const hostParam = get(params, "host", "server");
  let host = first.host || (hostParam ? splitHost(hostParam.split(",")[0]).host : "") || "localhost";
  let database = path || get(params, "dbname", "database", "databaseName") || "";
  if (engine === "sqlserver" && path) {
    host += "\\" + path;
    database = get(params, "database", "databaseName") ?? "";
  }
  return finish(
    engine,
    {
      host,
      port: parsePort(first.port || get(params, "port"), engine),
      database,
      user: user || get(params, "user", "username") || "",
      password: password ?? get(params, "password"),
    },
    params,
  );
}

/** `a=1;b={x;y}}z}` → a: 1, b: x;y}z (mssql-jdbc brace escaping). */
function semicolonParams(text: string): { head: string; params: Params } {
  const parts: string[] = [];
  let part = "";
  let braces = false;
  let quote = "";
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (braces) {
      if (c === "}" && text[i + 1] === "}") {
        part += "}";
        i++;
      } else if (c === "}") braces = false;
      else part += c;
    } else if (quote) {
      // ADO.NET quoted values keep the quotes here; `unquote` removes them.
      part += c;
      if (c === quote && text[i + 1] === quote) part += text[++i];
      else if (c === quote) quote = "";
    } else if (c === "{" && /=\s*$/.test(part)) braces = true;
    else if ((c === "'" || c === '"') && /=\s*$/.test(part)) {
      quote = c;
      part += c;
    } else if (c === ";") {
      parts.push(part);
      part = "";
    } else part += c;
  }
  parts.push(part);
  const head = parts[0].includes("=") ? "" : parts.shift() ?? "";
  const params: Params = new Map();
  for (const entry of parts) {
    const eq = entry.indexOf("=");
    if (eq < 0) continue;
    params.set(normalizeKey(entry.slice(0, eq).trim()), unquote(entry.slice(eq + 1).trim()));
  }
  return { head, params };
}

function unquote(value: string): string {
  const quote = value[0];
  if ((quote === "'" || quote === '"') && value.endsWith(quote) && value.length >= 2)
    return value.slice(1, -1).replaceAll(quote + quote, quote);
  return value;
}

/** host[\instance][:port] or tcp:host,port. */
function sqlServerHost(text: string): { host: string; port?: string } {
  const server = text.trim().replace(/^(?:tcp|np|lpc|admin):/i, "");
  const comma = server.lastIndexOf(",");
  if (comma >= 0) return { host: server.slice(0, comma), port: server.slice(comma + 1).trim() };
  const parts = splitHost(server);
  const local = parts.host === "." || /^\(local\)$/i.test(parts.host);
  return { host: local ? "localhost" : parts.host, port: parts.port };
}

function parseSqlServerJdbc(rest: string): ParsedConnection {
  const { head, params } = semicolonParams(rest);
  const server = sqlServerHost(head || get(params, "serverName", "server") || "localhost");
  const instance = get(params, "instanceName");
  return finish(
    "sqlserver",
    {
      host: instance && !server.host.includes("\\") ? server.host + "\\" + instance : server.host,
      port: parsePort(server.port || get(params, "portNumber", "port"), "sqlserver"),
      database: get(params, "databaseName", "database") ?? "",
      user: get(params, "user", "userName") ?? "",
      password: get(params, "password"),
    },
    params,
  );
}

function engineOfKeyValues(params: Params): DatabaseEngine {
  const driver = (get(params, "driver", "provider") ?? "").toLowerCase();
  if (driver.includes("postgres")) return "postgresql";
  if (driver.includes("maria")) return "mariadb";
  if (driver.includes("mysql")) return "mysql";
  if (driver.includes("sql server") || driver.includes("sqlncli") || driver.includes("msoledbsql")) return "sqlserver";
  if (get(params, "host", "username") !== undefined) return "postgresql";
  const port = get(params, "port");
  if (port !== undefined) return port.trim() === "5432" ? "postgresql" : "mysql";
  return "sqlserver";
}

/** ADO.NET / ODBC style `Server=...;Database=...;User Id=...`. */
function parseKeyValues(text: string): ParsedConnection {
  const { params } = semicolonParams(";" + text);
  const engine = engineOfKeyValues(params);
  const serverText = get(params, "server", "data source", "address", "addr", "network address", "host") ?? "";
  const server = engine === "sqlserver" ? sqlServerHost(serverText) : splitHost(serverText);
  const mode = get(params, "ssl mode", "sslmode");
  const tlsParams = new Map(params);
  if (mode !== undefined && engine === "postgresql") tlsParams.set("sslmode", mode.toLowerCase());
  return finish(
    engine,
    {
      host: server.host || "localhost",
      port: parsePort(server.port || get(params, "port"), engine),
      database: get(params, "initial catalog", "database", "dbname") ?? "",
      user: get(params, "user id", "uid", "user", "username", "userid") ?? "",
      password: get(params, "password", "pwd"),
    },
    tlsParams,
  );
}

function parseSqlite(rest: string): ParsedConnection {
  let path = decode(rest.replace(/^\/\//, "").replace(/[?#].*$/, ""));
  if (/^\/[A-Za-z]:[\\/]/.test(path)) path = path.slice(1);
  if (!path) throw Error("The SQLite URL has no file path");
  return { engine: "sqlite", host: "", port: 0, database: path, user: "" };
}

/** Throws with a readable message when the text is not a supported URL. */
export function parseConnectionUrl(text: string): ParsedConnection {
  const input = text.trim();
  if (!input) throw Error("Paste a connection URL");
  if (input.length > MAX_LENGTH) throw Error("The connection URL is too long");
  if (input.includes("\0")) throw Error("The connection URL contains a NUL character");
  const body = input.replace(/^jdbc:/i, "");
  const scheme = /^([a-z][a-z0-9+.-]*):/i.exec(body);
  if (!scheme || !SCHEMES[scheme[1].toLowerCase()]) {
    if (/=/.test(input) && /;|^[^:]*=/.test(input) && !/^[a-z][a-z0-9+.-]*:\/\//i.test(body))
      return parseKeyValues(input);
    throw Error(
      "Unsupported connection URL" +
        (scheme ? ' "' + scheme[1] + ':"' : "") +
        ". Use postgres://, mysql://, mariadb://, sqlserver://, a jdbc: URL or Server=...;Database=...",
    );
  }
  const engine = SCHEMES[scheme[1].toLowerCase()];
  const rest = body.slice(scheme[0].length);
  if (engine === "sqlite") return parseSqlite(rest);
  if (!rest.startsWith("//")) throw Error('Expected "//" after "' + scheme[1] + ':"');
  const authority = rest.slice(2);
  const semicolon = authority.indexOf(";");
  const query = authority.indexOf("?");
  if (engine === "sqlserver" && semicolon >= 0 && (query < 0 || semicolon < query))
    return parseSqlServerJdbc(authority);
  return parseUrl(engine, authority);
}

// ---------------------------------------------------------------------------
// Building

const MYSQL_TLS: Record<TlsMode, string> = { disable: "DISABLED", require: "REQUIRED", "verify-full": "VERIFY_IDENTITY" };
const MARIADB_TLS: Record<TlsMode, string> = { disable: "disable", require: "trust", "verify-full": "verify-full" };

function urlHost(host: string): string {
  return host.includes(":") && !host.startsWith("[") ? "[" + host + "]" : host;
}

function query(params: [string, string | number | undefined][]): string {
  const parts = params
    .filter((entry): entry is [string, string | number] => entry[1] !== undefined && entry[1] !== "")
    .map(([key, value]) => key + "=" + encodeURIComponent(String(value)));
  return parts.length ? "?" + parts.join("&") : "";
}

function braced(value: string): string {
  return /[;{}]/.test(value) || value.trim() !== value ? "{" + value.replaceAll("}", "}}") + "}" : value;
}

/** URL without the password, suitable for the clipboard. */
export function buildConnectionUrl(
  connection: Omit<ParsedConnection, "password">,
): string {
  const { engine, host, database, user, tlsMode: tls, applicationName: app, connectTimeout: seconds } = connection;
  const port = connection.port || DEFAULT_PORTS[engine];
  const authority = (user ? encodeURIComponent(user) + "@" : "") + urlHost(host) + ":" + port;
  switch (engine) {
    case "sqlite":
      return "sqlite:" + database;
    case "postgresql":
      return (
        "postgresql://" + authority + "/" + encodeURIComponent(database) +
        query([["sslmode", tls], ["application_name", app], ["connect_timeout", seconds]])
      );
    case "mysql":
    case "mariadb":
      return (
        engine + "://" + authority + "/" + encodeURIComponent(database) +
        query([
          ["sslMode", tls ? (engine === "mysql" ? MYSQL_TLS : MARIADB_TLS)[tls] : undefined],
          ["connectTimeout", seconds ? seconds * 1000 : undefined],
          ["connectionAttributes", app ? "program_name:" + app : undefined],
        ])
      );
    case "sqlserver": {
      const props: [string, string | undefined][] = [
        ["databaseName", database],
        ["user", user],
        ["encrypt", tls ? String(tls !== "disable") : undefined],
        ["trustServerCertificate", tls && tls !== "disable" ? String(tls === "require") : undefined],
        ["applicationName", app],
        ["loginTimeout", seconds ? String(seconds) : undefined],
      ];
      return (
        "sqlserver://" + urlHost(host) + ":" + port +
        props.filter((p): p is [string, string] => !!p[1]).map(([k, v]) => ";" + k + "=" + braced(v)).join("")
      );
    }
  }
}

/** One .pgpass field list: backslash escapes `\:` and `\\`; the password is the rest of the line. */
function pgpassFields(line: string): string[] {
  const fields: string[] = [];
  let field = "";
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (c === "\\" && i + 1 < line.length) field += line[++i];
    else if (c === ":" && fields.length < 4) {
      fields.push(field);
      field = "";
    } else field += c;
  }
  fields.push(field);
  return fields;
}

/** Entries of a .pgpass file (comments and malformed lines skipped). */
export function parsePgpass(text: string): ParsedConnection[] {
  const entries: ParsedConnection[] = [];
  for (const line of text.replace(/^﻿/, "").split(/\r?\n/)) {
    if (!line.trim() || line.trimStart().startsWith("#")) continue;
    const fields = pgpassFields(line);
    if (fields.length !== 5) continue;
    const [host, portText, database, user, password] = fields;
    if (!host) continue;
    const port = portText === "*" ? 0 : Number(portText);
    if (portText !== "*" && (!/^\d+$/.test(portText) || port < 1 || port > 65535)) continue;
    entries.push({
      engine: "postgresql",
      host: host.startsWith("/") ? "localhost" : host,
      port,
      database,
      user,
      password,
    });
  }
  return entries;
}
