// Rules that recognise database containers: image names, credential
// variables of the official and bitnami images, and service ports. Pure;
// imported by node tests, so keep `.ts` suffixes and no enums.
import type { DatabaseEngine, Environment } from "./types.ts";

export type ServerEngine = Exclude<DatabaseEngine, "sqlite">;

export type UnsupportedKind = "redis" | "mongodb" | "clickhouse";

const DEFAULT_PORTS: Record<ServerEngine, number> = {
  postgresql: 5432,
  mysql: 3306,
  mariadb: 3306,
  sqlserver: 1433,
};

// ---------------------------------------------------------------------------
// Image classification

/** Repository path without registry host, tag or digest, lower-case. */
export function imageRepository(image: string): string {
  let ref = image.trim().toLowerCase();
  const at = ref.indexOf("@");
  if (at >= 0) ref = ref.slice(0, at);
  const slash = ref.lastIndexOf("/");
  const colon = ref.lastIndexOf(":");
  if (colon > slash) ref = ref.slice(0, colon);
  const parts = ref.split("/");
  if (parts.length > 1 && /[.:]|^localhost$/.test(parts[0])) parts.shift();
  return parts.join("/");
}

const ENGINE_PATTERNS: [RegExp, ServerEngine][] = [
  [/(^|\/)mssql\/server$|(^|\/)azure-sql-edge$|(^|\/)mssql(-server)?$/, "sqlserver"],
  [/(^|\/)(alpine-)?mariadb$/, "mariadb"],
  [/(^|\/)(mysql|mysql-server|percona|percona-server)$/, "mysql"],
  [/(^|\/)(postgres|postgresql|postgis|timescaledb(-ha)?|pgvector|postgresql-repmgr)$/, "postgresql"],
];

const UNSUPPORTED_PATTERNS: [RegExp, UnsupportedKind][] = [
  [/(^|\/)(redis|redis-stack|redis-stack-server|valkey|keydb|dragonfly)$/, "redis"],
  [/(^|\/)(mongo|mongodb|mongodb-community-server)$/, "mongodb"],
  [/(^|\/)clickhouse(-server)?$/, "clickhouse"],
];

export function classifyImage(
  image: string,
): { engine: ServerEngine } | { unsupported: UnsupportedKind } | null {
  const repo = imageRepository(image);
  for (const [pattern, engine] of ENGINE_PATTERNS) if (pattern.test(repo)) return { engine };
  for (const [pattern, kind] of UNSUPPORTED_PATTERNS) if (pattern.test(repo)) return { unsupported: kind };
  return null;
}

// ---------------------------------------------------------------------------
// Credentials

export type Env = Record<string, string>;

export function envMap(list: unknown): Env {
  const env: Env = {};
  if (!Array.isArray(list)) return env;
  for (const item of list) {
    if (typeof item !== "string") continue;
    const eq = item.indexOf("=");
    if (eq > 0) env[item.slice(0, eq)] = item.slice(eq + 1);
  }
  return env;
}

export interface Credentials {
  user: string;
  password: string | null;
  database: string;
  /** The password is kept in a file inside the container (`*_PASSWORD_FILE`). */
  passwordFile: boolean;
}

const first = (env: Env, ...keys: string[]) => {
  for (const key of keys) if (env[key]) return env[key];
  return "";
};
const has = (env: Env, ...keys: string[]) => keys.some((key) => key in env);
const fileOnly = (env: Env, ...keys: string[]) =>
  keys.some((key) => !!env[key + "_FILE"]) && !keys.some((key) => key in env);

function postgresCredentials(env: Env): Credentials {
  const user = first(env, "POSTGRES_USER", "POSTGRESQL_USERNAME", "POSTGRESQL_USER") || "postgres";
  const custom = user !== "postgres";
  const passwordKeys = custom
    ? ["POSTGRES_PASSWORD", "POSTGRESQL_PASSWORD"]
    : ["POSTGRES_PASSWORD", "POSTGRESQL_POSTGRES_PASSWORD", "POSTGRESQL_PASSWORD"];
  return {
    user,
    password: has(env, ...passwordKeys) ? first(env, ...passwordKeys) : null,
    database: first(env, "POSTGRES_DB", "POSTGRESQL_DATABASE") || user,
    passwordFile: fileOnly(env, ...passwordKeys),
  };
}

function mysqlCredentials(env: Env, mariadb: boolean): Credentials {
  const prefixes = mariadb ? ["MARIADB_", "MYSQL_"] : ["MYSQL_"];
  const keys = (suffix: string) => prefixes.map((p) => p + suffix);
  const appUser = first(env, ...keys("USER"));
  const appPassword = keys("PASSWORD");
  const database = first(env, ...keys("DATABASE")) || "mysql";
  if (appUser && has(env, ...appPassword))
    return { user: appUser, password: first(env, ...appPassword), database, passwordFile: false };
  const rootUser = first(env, ...keys("ROOT_USER")) || "root";
  const rootPassword = keys("ROOT_PASSWORD");
  if (has(env, ...rootPassword))
    return { user: rootUser, password: first(env, ...rootPassword), database, passwordFile: false };
  const emptyAllowed = keys("ALLOW_EMPTY_PASSWORD").some((key) => /^(1|yes|true)$/i.test(env[key] ?? ""));
  const allowEmptyBitnami = /^(1|yes|true)$/i.test(env.ALLOW_EMPTY_PASSWORD ?? "");
  return {
    user: appUser || rootUser,
    password: emptyAllowed || allowEmptyBitnami ? "" : null,
    database,
    passwordFile: fileOnly(env, ...appPassword, ...rootPassword),
  };
}

function sqlServerCredentials(env: Env): Credentials {
  const keys = ["MSSQL_SA_PASSWORD", "SA_PASSWORD"];
  return {
    user: "sa",
    password: has(env, ...keys) ? first(env, ...keys) : null,
    database: "master",
    passwordFile: fileOnly(env, ...keys),
  };
}

export function credentialsFor(engine: ServerEngine, env: Env): Credentials {
  switch (engine) {
    case "postgresql":
      return postgresCredentials(env);
    case "mysql":
      return mysqlCredentials(env, false);
    case "mariadb":
      return mysqlCredentials(env, true);
    case "sqlserver":
      return sqlServerCredentials(env);
  }
}

// ---------------------------------------------------------------------------
// Addressing

const PORT_ENV: Record<ServerEngine, string[]> = {
  postgresql: ["POSTGRESQL_PORT_NUMBER", "PGPORT"],
  mysql: ["MYSQL_PORT_NUMBER", "MYSQL_TCP_PORT"],
  mariadb: ["MARIADB_PORT_NUMBER", "MYSQL_TCP_PORT"],
  sqlserver: ["MSSQL_TCP_PORT"],
};

export function validPort(text: string | undefined): number | null {
  const value = Number(text);
  return Number.isInteger(value) && value > 0 && value < 65536 ? value : null;
}

export function internalPort(engine: ServerEngine, env: Env): number {
  for (const key of PORT_ENV[engine]) {
    const port = validPort(env[key]);
    if (port) return port;
  }
  return DEFAULT_PORTS[engine];
}

// ---------------------------------------------------------------------------
// Environment names

export function guessEnvironment(text: string): Environment {
  const value = text.trim().toLowerCase();
  if (!value) return "";
  if (/stag|preprod|pre-prod/.test(value)) return "staging";
  if (/prod|^live$/.test(value)) return "production";
  if (/^(dev|develop|development|local)$|^dev[-_]/.test(value)) return "development";
  if (/^(test|testing|qa|ci|uat)$|^test[-_]/.test(value)) return "test";
  return "";
}
