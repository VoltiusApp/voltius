// Users, roles and privileges. Names are always quoted identifiers and
// passwords escaped literals; privilege keywords come from an allow-list.
import type {
  DatabaseEngine,
  GrantInfo,
  MetadataContext,
  PrincipalChange,
  PrincipalInfo,
} from "../types.ts";
import {
  bool,
  isMysqlLike,
  jsonStrings,
  pgUserSchema,
  qualified,
  quote,
  select,
  stringLiteral,
  text,
  type Row,
} from "./shared.ts";

const PG_PRINCIPALS = `SELECT r.rolname, CASE WHEN r.rolcanlogin THEN 'user' ELSE 'role' END, CASE WHEN r.rolcanlogin THEN 1 ELSE 0 END, CASE WHEN r.rolsuper THEN 1 ELSE 0 END,
  (SELECT json_agg(m.rolname ORDER BY m.rolname) FROM pg_catalog.pg_auth_members am JOIN pg_catalog.pg_roles m ON m.oid = am.roleid WHERE am.member = r.oid)::text
FROM pg_catalog.pg_roles r
WHERE r.rolname !~ '^pg_'
ORDER BY r.rolname`;

const SQLSERVER_PRINCIPALS = `SELECT dp.name, CASE WHEN dp.type = 'R' THEN 'role' ELSE 'user' END,
  CASE WHEN dp.type = 'R' OR dp.authentication_type = 0 THEN 0 ELSE 1 END,
  CASE WHEN dp.name = 'dbo' OR IS_ROLEMEMBER('db_owner', dp.name) = 1 THEN 1 ELSE 0 END,
  (SELECT r.name AS n FROM sys.database_role_members rm JOIN sys.database_principals r ON r.principal_id = rm.role_principal_id WHERE rm.member_principal_id = dp.principal_id ORDER BY r.name FOR JSON PATH)
FROM sys.database_principals dp
WHERE dp.type IN ('S', 'U', 'G', 'E', 'X', 'R') AND dp.name NOT IN ('sys', 'INFORMATION_SCHEMA', 'guest')
UNION ALL
SELECT sp.name, 'login', CASE WHEN sp.is_disabled = 1 THEN 0 ELSE 1 END, CASE WHEN IS_SRVROLEMEMBER('sysadmin', sp.name) = 1 THEN 1 ELSE 0 END,
  (SELECT r.name AS n FROM sys.server_role_members rm JOIN sys.server_principals r ON r.principal_id = rm.role_principal_id WHERE rm.member_principal_id = sp.principal_id ORDER BY r.name FOR JSON PATH)
FROM sys.server_principals sp
WHERE sp.type IN ('S', 'U', 'G', 'E', 'X') AND sp.name NOT LIKE '##%' AND NOT EXISTS (SELECT 1 FROM sys.database_principals d WHERE d.sid = sp.sid)
ORDER BY 2, 1`;

const MYSQL_PRINCIPALS = {
  mysql:
    "SELECT CONCAT(user, '@', host), CASE WHEN account_locked = 'Y' AND authentication_string = '' THEN 'role' ELSE 'user' END, CASE WHEN account_locked = 'Y' THEN 0 ELSE 1 END, CASE WHEN super_priv = 'Y' THEN 1 ELSE 0 END FROM mysql.user ORDER BY 1",
  mariadb:
    "SELECT CASE WHEN is_role = 'Y' THEN user ELSE CONCAT(user, '@', host) END, CASE WHEN is_role = 'Y' THEN 'role' ELSE 'user' END, CASE WHEN is_role = 'Y' OR account_locked = 'Y' THEN 0 ELSE 1 END, CASE WHEN super_priv = 'Y' THEN 1 ELSE 0 END FROM mysql.user ORDER BY 1",
  /** member, role */
  mysqlMembers:
    "SELECT CONCAT(to_user, '@', to_host), CONCAT(from_user, '@', from_host) FROM mysql.role_edges ORDER BY 2",
  mariadbMembers:
    "SELECT CASE WHEN host = '' THEN user ELSE CONCAT(user, '@', host) END, role FROM mysql.roles_mapping ORDER BY 2",
  /** Without access to the mysql schema: accounts that hold any privilege. */
  fallback: "SELECT DISTINCT grantee FROM information_schema.user_privileges ORDER BY grantee",
};

// Canonical principal row: name, kind, can login, superuser, member-of JSON.
function toPrincipal(row: Row, memberOf?: string[]): PrincipalInfo {
  const kind = text(row[1]);
  return {
    name: text(row[0]),
    kind: kind === "role" || kind === "login" ? kind : "user",
    canLogin: bool(row[2]),
    superuser: bool(row[3]),
    memberOf: memberOf ?? jsonStrings(row[4]),
  };
}

/** "'user'@'host'" → "user@host". */
function fromGrantee(grantee: string): string {
  const match = /^'(.*)'@'(.*)'$/.exec(grantee);
  return match ? match[1].replaceAll("''", "'") + "@" + match[2].replaceAll("''", "'") : grantee;
}

async function mysqlPrincipals(ctx: MetadataContext): Promise<PrincipalInfo[]> {
  const mariadb = ctx.engine === "mariadb";
  let rows: Row[];
  try {
    rows = await select(ctx, mariadb ? MYSQL_PRINCIPALS.mariadb : MYSQL_PRINCIPALS.mysql);
  } catch {
    // No SELECT on mysql.user. Failed SELECTs leave MySQL transactions intact.
    const grantees = await select(ctx, MYSQL_PRINCIPALS.fallback);
    return grantees.map((row) => toPrincipal([fromGrantee(text(row[0])), "user", 1, 0], []));
  }
  let members: Row[] = [];
  try {
    members = await select(ctx, mariadb ? MYSQL_PRINCIPALS.mariadbMembers : MYSQL_PRINCIPALS.mysqlMembers);
  } catch {
    members = [];
  }
  return rows.map((row) =>
    toPrincipal(
      row,
      members.filter((m) => text(m[0]) === text(row[0])).map((m) => text(m[1])),
    ),
  );
}

export async function listPrincipals(ctx: MetadataContext): Promise<PrincipalInfo[]> {
  switch (ctx.engine) {
    case "sqlite":
      return [];
    case "postgresql":
      return (await select(ctx, PG_PRINCIPALS)).map((row) => toPrincipal(row));
    case "sqlserver":
      return (await select(ctx, SQLSERVER_PRINCIPALS)).map((row) => toPrincipal(row));
    default:
      return mysqlPrincipals(ctx);
  }
}

const PG_USER_SCHEMA = pgUserSchema("n.nspname");
const PG_ACL = (object: string, acl: string, from: string, where: string) =>
  "SELECT " + object + ", a.privilege_type, CASE WHEN a.is_grantable THEN 1 ELSE 0 END FROM " + from +
  " CROSS JOIN LATERAL aclexplode(" + acl + ") a JOIN pg_catalog.pg_roles r ON r.oid = a.grantee WHERE r.rolname = ? AND " + where;

// Grant queries return: object, privilege, grantable. Schema-wide grants use "schema.*".
const GRANT_SQL = {
  postgresql: [
    PG_ACL("n.nspname || '.' || c.relname", "c.relacl", "pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace", "c.relkind IN ('r','p','f','v','m','S') AND " + PG_USER_SCHEMA),
    PG_ACL("n.nspname || '.*'", "n.nspacl", "pg_catalog.pg_namespace n", PG_USER_SCHEMA),
    PG_ACL("n.nspname || '.' || p.proname || '(' || pg_catalog.pg_get_function_identity_arguments(p.oid) || ')'", "p.proacl", "pg_catalog.pg_proc p JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace", PG_USER_SCHEMA),
    PG_ACL("''", "d.datacl", "pg_catalog.pg_database d", "d.datname = current_database()"),
  ].join(" UNION ALL ") + " ORDER BY 1, 2",
  sqlserver: `SELECT CASE pe.class WHEN 1 THEN OBJECT_SCHEMA_NAME(pe.major_id) + '.' + OBJECT_NAME(pe.major_id) WHEN 3 THEN SCHEMA_NAME(pe.major_id) + '.*' ELSE '' END,
  CASE WHEN pe.state = 'D' THEN 'DENY ' + pe.permission_name ELSE pe.permission_name END,
  CASE WHEN pe.state = 'W' THEN 1 ELSE 0 END
FROM sys.database_permissions pe JOIN sys.database_principals pr ON pr.principal_id = pe.grantee_principal_id
WHERE pr.name = ? AND pe.class IN (0, 1, 3)
UNION ALL
SELECT 'SERVER', CASE WHEN pe.state = 'D' THEN 'DENY ' + pe.permission_name ELSE pe.permission_name END, CASE WHEN pe.state = 'W' THEN 1 ELSE 0 END
FROM sys.server_permissions pe JOIN sys.server_principals pr ON pr.principal_id = pe.grantee_principal_id
WHERE pr.name = ? AND pe.class = 100
ORDER BY 1, 2`,
  mysql: `SELECT '', privilege_type, CASE WHEN is_grantable = 'YES' THEN 1 ELSE 0 END FROM information_schema.user_privileges WHERE grantee = ? AND privilege_type <> 'USAGE'
UNION ALL SELECT CONCAT(table_schema, '.*'), privilege_type, CASE WHEN is_grantable = 'YES' THEN 1 ELSE 0 END FROM information_schema.schema_privileges WHERE grantee = ?
UNION ALL SELECT CONCAT(table_schema, '.', table_name), privilege_type, CASE WHEN is_grantable = 'YES' THEN 1 ELSE 0 END FROM information_schema.table_privileges WHERE grantee = ?
ORDER BY 1, 2`,
};

/** How often each grant query binds the principal. */
const GRANT_PARAMETERS = { postgresql: 4, sqlserver: 2, mysql: 3 };

/** "user@host" → MySQL GRANTEE text "'user'@'host'". */
function mysqlGrantee(engine: DatabaseEngine, principal: string): string {
  const { user, host } = splitAccount(engine, principal);
  const part = (value: string) => "'" + value.replaceAll("'", "''") + "'";
  return host === null ? part(user) : part(user) + "@" + part(host);
}

export async function listGrants(ctx: MetadataContext, principal: string): Promise<GrantInfo[]> {
  const current = ctx.engine;
  if (current === "sqlite") return [];
  const engine = current === "mysql" || current === "mariadb" ? "mysql" : current;
  const key = engine === "mysql" ? mysqlGrantee(ctx.engine, principal) : principal;
  const rows = await select(ctx, GRANT_SQL[engine], Array.from({ length: GRANT_PARAMETERS[engine] }, () => key));
  return rows.map((row) => ({
    principal,
    privilege: text(row[1]),
    objectName: text(row[0]),
    grantable: bool(row[2]),
  }));
}

const PRIVILEGES: Record<DatabaseEngine, string[]> = {
  postgresql: ["SELECT", "INSERT", "UPDATE", "DELETE", "TRUNCATE", "REFERENCES", "TRIGGER", "USAGE", "EXECUTE", "CREATE", "CONNECT", "TEMPORARY", "ALL PRIVILEGES"],
  sqlserver: ["SELECT", "INSERT", "UPDATE", "DELETE", "EXECUTE", "REFERENCES", "ALTER", "CONTROL", "VIEW DEFINITION", "TAKE OWNERSHIP", "CREATE TABLE", "CREATE VIEW", "CREATE PROCEDURE", "CREATE FUNCTION", "CONNECT"],
  mysql: ["SELECT", "INSERT", "UPDATE", "DELETE", "CREATE", "DROP", "ALTER", "INDEX", "REFERENCES", "CREATE VIEW", "SHOW VIEW", "TRIGGER", "EXECUTE", "CREATE ROUTINE", "ALTER ROUTINE", "EVENT", "LOCK TABLES", "CREATE TEMPORARY TABLES", "ALL PRIVILEGES"],
  mariadb: [],
  sqlite: [],
};

export function privilegeNames(engine: DatabaseEngine): string[] {
  return [...(engine === "mariadb" ? PRIVILEGES.mysql : PRIVILEGES[engine])];
}

/** Normalized, allow-listed privilege keywords ("DENY x" revokes become "x"). */
function privileges(engine: DatabaseEngine, requested: readonly string[]): string[] {
  const allowed = new Set(privilegeNames(engine));
  const result = requested.map((p) => {
    const normalized = p.trim().replace(/\s+/g, " ").toUpperCase().replace(/^DENY /, "");
    const value = normalized === "ALL" ? "ALL PRIVILEGES" : normalized === "TEMP" ? "TEMPORARY" : normalized;
    if (!allowed.has(value)) throw new Error("Unknown privilege: " + p);
    return value;
  });
  if (!result.length) throw new Error("Choose at least one privilege");
  return [...new Set(result)];
}

/** "user@host" (last @); MariaDB roles and bare names have no host. */
function splitAccount(engine: DatabaseEngine, name: string): { user: string; host: string | null } {
  const at = name.lastIndexOf("@");
  if (at > 0) return { user: name.slice(0, at), host: name.slice(at + 1) };
  return { user: name, host: engine === "mariadb" ? null : "%" };
}

function mysqlAccount(engine: DatabaseEngine, name: string): string {
  const { user, host } = splitAccount(engine, name);
  return host === null ? quote(engine, user) : quote(engine, user) + "@" + quote(engine, host);
}

type Grant = Extract<PrincipalChange, { kind: "grant" | "revoke" }>;

const PG_DATABASE_PRIVILEGES = new Set(["CONNECT", "CREATE", "TEMPORARY", "ALL PRIVILEGES"]);

const isSchemaWide = (object: Grant["object"]) => object !== null && (object.name === "" || object.name === "*");

function pgGrant(change: Grant): string[] {
  const list = privileges("postgresql", change.privileges);
  const grantee = quote("postgresql", change.name);
  const verb = change.kind === "grant" ? "GRANT " : "REVOKE ";
  const to = change.kind === "grant" ? " TO " : " FROM ";
  if (change.object === null) {
    const invalid = list.find((p) => !PG_DATABASE_PRIVILEGES.has(p));
    if (invalid) throw new Error("Choose an object to " + verb.trim().toLowerCase() + " " + invalid + " on");
    // GRANT ... ON DATABASE needs the name; current_database() keeps it implicit.
    const literal = stringLiteral("postgresql", change.name);
    if (literal.includes("$voltius$")) throw new Error("Unsupported role name");
    return [
      "DO $voltius$ BEGIN EXECUTE format('" + verb + list.join(", ") + " ON DATABASE %I" + to + "%I', current_database(), " +
        literal + "); END $voltius$",
    ];
  }
  if (isSchemaWide(change.object))
    return [verb + list.join(", ") + " ON SCHEMA " + quote("postgresql", change.object.schema) + to + grantee];
  const target = qualified("postgresql", change.object.schema, change.object.name);
  const groups: [string, string[]][] = [
    ["ROUTINE ", list.filter((p) => p === "EXECUTE")],
    ["SEQUENCE ", list.filter((p) => p === "USAGE")],
    ["TABLE ", list.filter((p) => p !== "EXECUTE" && p !== "USAGE")],
  ];
  return groups
    .filter(([, privs]) => privs.length)
    .map(([kind, privs]) => verb + privs.join(", ") + " ON " + kind + target + to + grantee);
}

function pgStatements(change: PrincipalChange): string[] {
  const role = quote("postgresql", change.name);
  switch (change.kind) {
    case "create":
      return [
        "CREATE ROLE " + role + " WITH " + (change.canLogin ? "LOGIN" : "NOLOGIN") +
          (change.password ? " PASSWORD " + stringLiteral("postgresql", change.password) : ""),
      ];
    case "drop":
      return ["DROP ROLE " + role];
    case "password":
      return ["ALTER ROLE " + role + " WITH PASSWORD " + stringLiteral("postgresql", change.password)];
    case "grant":
    case "revoke":
      return pgGrant(change);
    case "add-member":
      return ["GRANT " + quote("postgresql", change.role) + " TO " + role];
    case "remove-member":
      return ["REVOKE " + quote("postgresql", change.role) + " FROM " + role];
  }
}

function sqlServerStatements(change: PrincipalChange): string[] {
  const q = (name: string) => quote("sqlserver", name);
  const lit = (value: string) => stringLiteral("sqlserver", value);
  const name = q(change.name);
  switch (change.kind) {
    case "create":
      if (change.role) return ["CREATE ROLE " + name];
      if (!change.canLogin) return ["CREATE USER " + name + " WITHOUT LOGIN"];
      return [
        ...(change.password ? ["CREATE LOGIN " + name + " WITH PASSWORD = " + lit(change.password)] : []),
        "CREATE USER " + name + " FOR LOGIN " + name,
      ];
    case "drop":
      return [
        "IF EXISTS (SELECT 1 FROM sys.database_principals WHERE name = " + lit(change.name) + " AND type = 'R') DROP ROLE " + name +
          ";\nELSE IF EXISTS (SELECT 1 FROM sys.database_principals WHERE name = " + lit(change.name) + ") DROP USER " + name +
          ";\nELSE IF EXISTS (SELECT 1 FROM sys.server_principals WHERE name = " + lit(change.name) + ") DROP LOGIN " + name + ";",
      ];
    case "password":
      return ["ALTER LOGIN " + name + " WITH PASSWORD = " + lit(change.password)];
    case "grant":
    case "revoke": {
      const list = privileges("sqlserver", change.privileges).join(", ");
      const on =
        change.object === null
          ? ""
          : isSchemaWide(change.object)
            ? " ON SCHEMA::" + q(change.object.schema)
            : " ON " + qualified("sqlserver", change.object.schema, change.object.name);
      return [(change.kind === "grant" ? "GRANT " : "REVOKE ") + list + on + (change.kind === "grant" ? " TO " : " FROM ") + name];
    }
    case "add-member":
      return ["ALTER ROLE " + q(change.role) + " ADD MEMBER " + name];
    case "remove-member":
      return ["ALTER ROLE " + q(change.role) + " DROP MEMBER " + name];
  }
}

function mysqlStatements(engine: DatabaseEngine, change: PrincipalChange): string[] {
  const account = mysqlAccount(engine, change.name);
  switch (change.kind) {
    case "create":
      if (change.role)
        return ["CREATE ROLE " + (engine === "mariadb" ? quote(engine, splitAccount(engine, change.name).user) : account)];
      return [
        "CREATE USER " + account +
          (change.password ? " IDENTIFIED BY " + stringLiteral(engine, change.password) : "") +
          (change.canLogin ? "" : " ACCOUNT LOCK"),
      ];
    case "drop":
      return [(engine === "mariadb" && !change.name.includes("@") ? "DROP ROLE " : "DROP USER ") + account];
    case "password":
      return ["ALTER USER " + account + " IDENTIFIED BY " + stringLiteral(engine, change.password)];
    case "grant":
    case "revoke": {
      const list = privileges(engine, change.privileges);
      const routine = change.object !== null && !isSchemaWide(change.object) && list.some((p) => p === "EXECUTE" || p === "ALTER ROUTINE");
      // `*` is the current database (global when none is selected).
      const target =
        change.object === null
          ? "*"
          : isSchemaWide(change.object)
            ? quote(engine, change.object.schema) + ".*"
            : (routine ? "PROCEDURE " : "") + qualified(engine, change.object.schema, change.object.name);
      return [(change.kind === "grant" ? "GRANT " : "REVOKE ") + list.join(", ") + " ON " + target + (change.kind === "grant" ? " TO " : " FROM ") + account];
    }
    case "add-member":
      return ["GRANT " + mysqlAccount(engine, change.role) + " TO " + account];
    case "remove-member":
      return ["REVOKE " + mysqlAccount(engine, change.role) + " FROM " + account];
  }
}

export function principalStatements(engine: DatabaseEngine, change: PrincipalChange): string[] {
  if (!change.name.trim()) throw new Error("Enter a user or role name");
  if (engine === "postgresql") return pgStatements(change);
  if (engine === "sqlserver") return sqlServerStatements(change);
  if (isMysqlLike(engine)) return mysqlStatements(engine, change);
  throw new Error("SQLite has no users or privileges");
}
