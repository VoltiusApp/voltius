// Server monitor (processes, locks, kill) and users/privileges.
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  killProcessStatement,
  listGrants,
  listLocks,
  listPrincipals,
  listProcesses,
  principalStatements,
  privilegeNames,
} from "../../src/lib/database/metadata.ts";
import { fakeContext, sqliteContext } from "./metadataFakes.mjs";

test("processes are parsed from every engine's session view", async () => {
  const row = [123n, "app", "shop", "10.0.0.5:5432 (psql)", "active", "7", "SELECT 1", "Lock: relation (blocked by 99)", "t"];
  const expected = {
    id: "123", user: "app", database: "shop", client: "10.0.0.5:5432 (psql)", state: "active",
    durationSeconds: 7, query: "SELECT 1", waiting: "Lock: relation (blocked by 99)", isCurrentSession: true,
  };
  const views = { postgresql: "pg_stat_activity", sqlserver: "sys.dm_exec_sessions", mysql: "information_schema.processlist", mariadb: "information_schema.processlist" };
  for (const [engine, view] of Object.entries(views)) {
    const { ctx, calls } = fakeContext(engine, [[view, ["p"], [row, [1n, null, null, null, null, null, null, null, 0n]]]]);
    const [first, second] = await listProcesses(ctx);
    assert.deepEqual(first, expected, engine);
    assert.deepEqual(second, { id: "1", user: "", database: "", client: "", state: "", durationSeconds: null, query: "", waiting: "", isCurrentSession: false });
    assert.equal(calls[0].options.maxRows, 5000);
  }
  const { ctx, calls } = fakeContext("postgresql");
  await listProcesses(ctx);
  assert.match(calls[0].sql, /pg_blocking_pids/);
  assert.match(calls[0].sql, /backend_type = 'client backend'/);
  assert.deepEqual(await listProcesses(sqliteContext().ctx), []);
});

test("locks per engine, with MySQL falling back to InnoDB transactions", async () => {
  const rows = [[5n, "app.orders", "RowExclusiveLock", "1"], ["6", "app.orders", "AccessExclusiveLock", 0n]];
  for (const [engine, view] of [["postgresql", "pg_locks"], ["sqlserver", "sys.dm_tran_locks"], ["mysql", "performance_schema.data_locks"], ["mariadb", "innodb_trx"]]) {
    const { ctx } = fakeContext(engine, [[view, ["l"], rows]]);
    assert.deepEqual(await listLocks(ctx), [
      { processId: "5", objectName: "app.orders", mode: "RowExclusiveLock", granted: true },
      { processId: "6", objectName: "app.orders", mode: "AccessExclusiveLock", granted: false },
    ], engine);
  }
  const { ctx, calls } = fakeContext("mysql", [
    ["performance_schema", new Error("SELECT command denied")],
    ["innodb_trx", ["l"], [[7n, "1 table(s), 3 row(s)", "LOCK WAIT", 0n]]],
  ]);
  assert.deepEqual(await listLocks(ctx), [{ processId: "7", objectName: "1 table(s), 3 row(s)", mode: "LOCK WAIT", granted: false }]);
  assert.equal(calls.length, 2);
  const pg = fakeContext("postgresql");
  await listLocks(pg.ctx);
  assert.match(pg.calls[0].sql, /NOT \(l\.locktype = 'virtualxid' AND l\.granted\)/);
  assert.deepEqual(await listLocks(sqliteContext().ctx), []);
});

test("kill statements validate the id and pick cancel or terminate", () => {
  assert.deepEqual(killProcessStatement("postgresql", " 42 ", "cancel"), { sql: "SELECT pg_catalog.pg_cancel_backend(CAST(? AS integer))", parameters: [42n] });
  assert.deepEqual(killProcessStatement("postgresql", "42", "terminate"), { sql: "SELECT pg_catalog.pg_terminate_backend(CAST(? AS integer))", parameters: [42n] });
  assert.deepEqual(killProcessStatement("mysql", "42", "cancel"), { sql: "KILL QUERY 42", parameters: [] });
  assert.deepEqual(killProcessStatement("mariadb", "42", "terminate"), { sql: "KILL 42", parameters: [] });
  assert.deepEqual(killProcessStatement("sqlserver", "42", "cancel"), { sql: "KILL 42", parameters: [] });
  for (const id of ["", "0", "-1", "1.5", "1; DROP TABLE x", "0x10", "12345678901234567890"])
    assert.throws(() => killProcessStatement("mysql", id, "terminate"), /Invalid process id/, id);
  assert.throws(() => killProcessStatement("sqlite", "1", "cancel"), /SQLite has no server sessions/);
});

test("principals per engine with memberships", async () => {
  let { ctx } = fakeContext("postgresql", [["pg_roles", ["r"], [["app", "user", 1n, 0n, '["readers","writers"]'], ["readers", "role", 0n, 0n, null]]]]);
  assert.deepEqual(await listPrincipals(ctx), [
    { name: "app", kind: "user", canLogin: true, superuser: false, memberOf: ["readers", "writers"] },
    { name: "readers", kind: "role", canLogin: false, superuser: false, memberOf: [] },
  ]);
  ({ ctx } = fakeContext("sqlserver", [["sys.database_principals", ["p"], [["sa", "login", 1n, 1n, '[{"n":"sysadmin"}]'], ["dbo", "user", 1n, 1n, null]]]]));
  assert.deepEqual((await listPrincipals(ctx)).map((p) => [p.name, p.kind, p.superuser, p.memberOf]), [["sa", "login", true, ["sysadmin"]], ["dbo", "user", true, []]]);
  let calls;
  ({ ctx, calls } = fakeContext("mysql", [
    ["mysql.user", ["u"], [["app@%", "user", 1n, 0n], ["reader@%", "role", 0n, 0n]]],
    ["mysql.role_edges", ["m"], [["app@%", "reader@%"]]],
  ]));
  assert.deepEqual(await listPrincipals(ctx), [
    { name: "app@%", kind: "user", canLogin: true, superuser: false, memberOf: ["reader@%"] },
    { name: "reader@%", kind: "role", canLogin: false, superuser: false, memberOf: [] },
  ]);
  assert.match(calls[0].sql, /authentication_string = ''/);
  ({ ctx, calls } = fakeContext("mariadb", [
    ["mysql.user", ["u"], [["app@localhost", "user", 1n, 1n], ["reader", "role", 0n, 0n]]],
    ["mysql.roles_mapping", new Error("denied")],
  ]));
  assert.deepEqual((await listPrincipals(ctx)).map((p) => [p.name, p.kind, p.superuser, p.memberOf]), [["app@localhost", "user", true, []], ["reader", "role", false, []]]);
  assert.match(calls[0].sql, /is_role = 'Y'/);
  ({ ctx } = fakeContext("mysql", [
    ["mysql.user", new Error("SELECT command denied to user")],
    ["user_privileges", ["g"], [["'app'@'%'"], ["'o''neil'@'localhost'"]]],
  ]));
  assert.deepEqual((await listPrincipals(ctx)).map((p) => p.name), ["app@%", "o'neil@localhost"]);
  assert.deepEqual(await listPrincipals(sqliteContext().ctx), []);
});

test("grants bind the principal for each catalog branch", async () => {
  let { ctx, calls } = fakeContext("postgresql", [["aclexplode", ["g"], [["app.orders", "SELECT", 1n], ["app.*", "USAGE", "f"], ["", "CONNECT", 0n]]]]);
  assert.deepEqual(await listGrants(ctx, "app"), [
    { principal: "app", privilege: "SELECT", objectName: "app.orders", grantable: true },
    { principal: "app", privilege: "USAGE", objectName: "app.*", grantable: false },
    { principal: "app", privilege: "CONNECT", objectName: "", grantable: false },
  ]);
  assert.deepEqual(calls[0].parameters, ["app", "app", "app", "app"]);
  assert.match(calls[0].sql, /current_database\(\)/);
  ({ ctx, calls } = fakeContext("sqlserver"));
  await listGrants(ctx, "bob");
  assert.deepEqual(calls[0].parameters, ["bob", "bob"]);
  ({ ctx, calls } = fakeContext("mysql"));
  await listGrants(ctx, "o'neil@localhost");
  assert.deepEqual(calls[0].parameters, ["'o''neil'@'localhost'", "'o''neil'@'localhost'", "'o''neil'@'localhost'"]);
  ({ ctx, calls } = fakeContext("mariadb"));
  await listGrants(ctx, "reader");
  assert.deepEqual(calls[0].parameters, ["'reader'", "'reader'", "'reader'"]);
  ({ ctx, calls } = fakeContext("mysql"));
  await listGrants(ctx, "app");
  assert.equal(calls[0].parameters[0], "'app'@'%'");
  assert.deepEqual(await listGrants(sqliteContext().ctx, "x"), []);
});

test("privilege names per engine", () => {
  assert.ok(privilegeNames("postgresql").includes("TRUNCATE"));
  assert.ok(privilegeNames("sqlserver").includes("VIEW DEFINITION"));
  assert.deepEqual(privilegeNames("mariadb"), privilegeNames("mysql"));
  assert.deepEqual(privilegeNames("sqlite"), []);
});

const tricky = "p'w\\d\"`]$voltius";

test("PostgreSQL principal statements escape names and passwords", () => {
  assert.deepEqual(principalStatements("postgresql", { kind: "create", name: 'ro"le', password: tricky, canLogin: true, role: false }), [
    `CREATE ROLE "ro""le" WITH LOGIN PASSWORD E'p''w\\\\d"\`]$voltius'`,
  ]);
  assert.deepEqual(principalStatements("postgresql", { kind: "create", name: "g", canLogin: false, role: true }), ['CREATE ROLE "g" WITH NOLOGIN']);
  assert.deepEqual(principalStatements("postgresql", { kind: "password", name: "a", password: "x'y" }), ["ALTER ROLE \"a\" WITH PASSWORD E'x''y'"]);
  assert.deepEqual(principalStatements("postgresql", { kind: "drop", name: "a" }), ['DROP ROLE "a"']);
  assert.deepEqual(principalStatements("postgresql", { kind: "grant", name: "a", privileges: ["select", " execute ", "Usage", "update"], object: { schema: "s", name: "t" } }), [
    'GRANT EXECUTE ON ROUTINE "s"."t" TO "a"',
    'GRANT USAGE ON SEQUENCE "s"."t" TO "a"',
    'GRANT SELECT, UPDATE ON TABLE "s"."t" TO "a"',
  ]);
  assert.deepEqual(principalStatements("postgresql", { kind: "revoke", name: "a", privileges: ["usage", "create"], object: { schema: "s", name: "*" } }), ['REVOKE USAGE, CREATE ON SCHEMA "s" FROM "a"']);
  assert.deepEqual(principalStatements("postgresql", { kind: "grant", name: "o'b", privileges: ["connect", "temp"], object: null }), [
    "DO $voltius$ BEGIN EXECUTE format('GRANT CONNECT, TEMPORARY ON DATABASE %I TO %I', current_database(), E'o''b'); END $voltius$",
  ]);
  assert.throws(() => principalStatements("postgresql", { kind: "grant", name: "a", privileges: ["SELECT"], object: null }), /Choose an object/);
  assert.throws(() => principalStatements("postgresql", { kind: "grant", name: "x$voltius$", privileges: ["CONNECT"], object: null }), /Unsupported role name/);
  assert.deepEqual(principalStatements("postgresql", { kind: "add-member", name: "a", role: "r" }), ['GRANT "r" TO "a"']);
  assert.deepEqual(principalStatements("postgresql", { kind: "remove-member", name: "a", role: "r" }), ['REVOKE "r" FROM "a"']);
  assert.throws(() => principalStatements("postgresql", { kind: "grant", name: "a", privileges: ["SELECT; DROP TABLE x"], object: { schema: "s", name: "t" } }), /Unknown privilege/);
  assert.throws(() => principalStatements("postgresql", { kind: "grant", name: "a", privileges: [], object: { schema: "s", name: "t" } }), /at least one privilege/);
  assert.throws(() => principalStatements("postgresql", { kind: "password", name: "a", password: "x\0y" }), /NUL/);
  assert.throws(() => principalStatements("postgresql", { kind: "drop", name: "  " }), /user or role name/);
});

test("SQL Server principal statements", () => {
  assert.deepEqual(principalStatements("sqlserver", { kind: "create", name: "b]ob", password: tricky, canLogin: true, role: false }), [
    "CREATE LOGIN [b]]ob] WITH PASSWORD = N'p''w\\d\"`]$voltius'",
    "CREATE USER [b]]ob] FOR LOGIN [b]]ob]",
  ]);
  assert.deepEqual(principalStatements("sqlserver", { kind: "create", name: "svc", canLogin: false, role: false }), ["CREATE USER [svc] WITHOUT LOGIN"]);
  assert.deepEqual(principalStatements("sqlserver", { kind: "create", name: "r", canLogin: false, role: true }), ["CREATE ROLE [r]"]);
  assert.deepEqual(principalStatements("sqlserver", { kind: "create", name: "u", canLogin: true, role: false }), ["CREATE USER [u] FOR LOGIN [u]"]);
  const [drop] = principalStatements("sqlserver", { kind: "drop", name: "o'b" });
  assert.match(drop, /^IF EXISTS \(SELECT 1 FROM sys\.database_principals WHERE name = N'o''b' AND type = 'R'\) DROP ROLE \[o'b\];\nELSE IF .* DROP USER \[o'b\];\nELSE IF .*sys\.server_principals.* DROP LOGIN \[o'b\];$/s);
  assert.deepEqual(principalStatements("sqlserver", { kind: "grant", name: "u", privileges: ["select", "view definition"], object: null }), ["GRANT SELECT, VIEW DEFINITION TO [u]"]);
  assert.deepEqual(principalStatements("sqlserver", { kind: "revoke", name: "u", privileges: ["DENY SELECT"], object: { schema: "dbo", name: "" } }), ["REVOKE SELECT ON SCHEMA::[dbo] FROM [u]"]);
  assert.deepEqual(principalStatements("sqlserver", { kind: "grant", name: "u", privileges: ["EXECUTE"], object: { schema: "dbo", name: "p" } }), ["GRANT EXECUTE ON [dbo].[p] TO [u]"]);
  assert.deepEqual(principalStatements("sqlserver", { kind: "add-member", name: "u", role: "db_datareader" }), ["ALTER ROLE [db_datareader] ADD MEMBER [u]"]);
  assert.deepEqual(principalStatements("sqlserver", { kind: "remove-member", name: "u", role: "r" }), ["ALTER ROLE [r] DROP MEMBER [u]"]);
  assert.deepEqual(principalStatements("sqlserver", { kind: "password", name: "u", password: "n'" }), ["ALTER LOGIN [u] WITH PASSWORD = N'n'''"]);
});

test("MySQL and MariaDB principal statements quote accounts with backticks", () => {
  assert.deepEqual(principalStatements("mysql", { kind: "create", name: "app@10.0.%", password: tricky, canLogin: true, role: false }), [
    "CREATE USER `app`@`10.0.%` IDENTIFIED BY 'p''w\\\\d\"`]$voltius'",
  ]);
  assert.deepEqual(principalStatements("mysql", { kind: "create", name: "lock`ed", canLogin: false, role: false }), ["CREATE USER `lock``ed`@`%` ACCOUNT LOCK"]);
  assert.deepEqual(principalStatements("mysql", { kind: "create", name: "reader", canLogin: false, role: true }), ["CREATE ROLE `reader`@`%`"]);
  assert.deepEqual(principalStatements("mariadb", { kind: "create", name: "reader@%", canLogin: false, role: true }), ["CREATE ROLE `reader`"]);
  assert.deepEqual(principalStatements("mariadb", { kind: "drop", name: "reader" }), ["DROP ROLE `reader`"]);
  assert.deepEqual(principalStatements("mariadb", { kind: "drop", name: "a@b@host" }), ["DROP USER `a@b`@`host`"]);
  assert.deepEqual(principalStatements("mysql", { kind: "drop", name: "reader" }), ["DROP USER `reader`@`%`"]);
  assert.deepEqual(principalStatements("mysql", { kind: "password", name: "a@h", password: "x" }), ["ALTER USER `a`@`h` IDENTIFIED BY 'x'"]);
  assert.deepEqual(principalStatements("mysql", { kind: "grant", name: "a@h", privileges: ["select", "all"], object: null }), ["GRANT SELECT, ALL PRIVILEGES ON * TO `a`@`h`"]);
  assert.deepEqual(principalStatements("mariadb", { kind: "revoke", name: "a@h", privileges: ["insert"], object: { schema: "shop", name: "" } }), ["REVOKE INSERT ON `shop`.* FROM `a`@`h`"]);
  assert.deepEqual(principalStatements("mysql", { kind: "grant", name: "a@h", privileges: ["execute"], object: { schema: "shop", name: "p" } }), ["GRANT EXECUTE ON PROCEDURE `shop`.`p` TO `a`@`h`"]);
  assert.deepEqual(principalStatements("mysql", { kind: "grant", name: "a@h", privileges: ["select"], object: { schema: "shop", name: "t" } }), ["GRANT SELECT ON `shop`.`t` TO `a`@`h`"]);
  assert.deepEqual(principalStatements("mysql", { kind: "add-member", name: "a@h", role: "reader@%" }), ["GRANT `reader`@`%` TO `a`@`h`"]);
  assert.deepEqual(principalStatements("mariadb", { kind: "remove-member", name: "a@h", role: "reader" }), ["REVOKE `reader` FROM `a`@`h`"]);
  assert.throws(() => principalStatements("mysql", { kind: "grant", name: "a", privileges: ["SUPER"], object: null }), /Unknown privilege/);
  assert.throws(() => principalStatements("sqlite", { kind: "drop", name: "a" }), /SQLite has no users/);
});
