import { describe, expect, it } from "vitest";
import type { DbGrant, DbGrantObject, DbPrincipal, DbPrincipalId, DbSchemaTree } from "@/services/database";
import {
  actionBlocked, changedPick, changeKept, filterPrincipals, isRow, rowKey, rowKeys, grantTargets, groupGrants, loginEnabled, membersOf, nameProblem, objectLabel, passwordProblem, principalKey, roleTargets, sortPrincipals,
  usersPrefs, USERS_DEFAULTS, type UsersContext,
} from "./usersModel";

const id = (name: string, host: string | null = null): DbPrincipalId => ({ name, host });
const principal = (name: string, change: Partial<DbPrincipal> = {}, host: string | null = null): DbPrincipal => ({
  id: id(name, host), kind: "user", canLogin: true, flags: [], memberOf: [], current: false, fixed: false, ...change,
});
const names = (list: DbPrincipal[]) => list.map((p) => principalKey(p.id));

const ctx: UsersContext = { engine: "postgres", readOnly: false, connected: true };
const object = (kind: DbGrantObject["kind"], schema: string | null, name: string | null, detail: string | null = null): DbGrantObject => ({ kind, schema, name, detail });
const grant = (o: DbGrantObject, privilege: string): DbGrant => ({ object: o, privilege, state: "granted" });

describe("usersPrefs", () => {
  it("defaults to nothing selected and no filter", () => {
    expect(usersPrefs(undefined)).toEqual({ selected: null, filter: "" });
    expect(USERS_DEFAULTS).toEqual({ selected: null, filter: "" });
  });

  it("keeps what the tab saved and drops what it can't be", () => {
    expect(usersPrefs({ selected: id("app", "%"), filter: "ap" })).toEqual({ selected: id("app", "%"), filter: "ap" });
    expect(usersPrefs({ selected: { name: 3, host: undefined }, filter: 4 } as never)).toEqual(USERS_DEFAULTS);
    expect(usersPrefs({ selected: { ...id("lg"), kind: "login" }, filter: "" }).selected).toEqual({ ...id("lg"), kind: "login" });
    expect(usersPrefs({ selected: { ...id("lg"), kind: "admin" }, filter: "" } as never).selected).toEqual(id("lg"));
  });
});

describe("principal rows", () => {
  const role = principal("rep", { kind: "role" });
  const login = principal("rep", { kind: "login" });

  it("tells a login from a same-named role, and lets a pick without a kind match either", () => {
    expect([role, login].find(isRow({ ...id("rep"), kind: "login" }))).toBe(login);
    expect([role, login].find(isRow(id("rep")))).toBe(role);
    expect(rowKey({ ...id("rep"), kind: "login" })).not.toBe(rowKey({ ...id("rep"), kind: "role" }));
    expect(rowKeys({ ...id("rep"), kind: "role" })).toEqual(["role:rep"]);
    expect(rowKeys(id("rep"))).toHaveLength(3);
  });

  it("names the kind a change acts on, and the kind a create makes", () => {
    expect(changedPick({ kind: "drop", id: id("rep"), principal: "login" })).toEqual({ ...id("rep"), kind: "login" });
    expect(changedPick({ kind: "setLogin", id: id("rep"), principal: "user", enabled: false })).toEqual({ ...id("rep"), kind: "user" });
    const create = { kind: "create" as const, name: "r", host: null, role: true, login: false, password: null, forLogin: null };
    expect(changedPick(create)).toEqual({ ...id("r"), kind: "role" });
    expect(changedPick({ ...create, role: false, login: true })).toEqual({ ...id("r"), kind: "user" });
    expect(changedPick({ kind: "membership", id: id("u"), role: id("r"), add: true })).toEqual(id("u"));
  });
});

describe("principalKey", () => {
  it("is name@host for an account with a host and the bare name otherwise", () => {
    expect(principalKey(id("app", "%"))).toBe("app@%");
    expect(principalKey(id("app"))).toBe("app");
  });
});

describe("filterPrincipals", () => {
  const list = [principal("Alice"), principal("bob", {}, "10.0.0.%"), principal("éric")];

  it("matches the name or the host, ignoring case and accents", () => {
    expect(names(filterPrincipals(list, "ALI"))).toEqual(["Alice"]);
    expect(names(filterPrincipals(list, "10.0"))).toEqual(["bob@10.0.0.%"]);
    expect(names(filterPrincipals(list, "eric"))).toEqual(["éric"]);
  });

  it("keeps everything for a blank filter", () => {
    expect(filterPrincipals(list, "  ")).toHaveLength(3);
  });
});

describe("sortPrincipals", () => {
  it("puts the current account first, then roles, users and logins, each by name", () => {
    const list = [
      principal("zed", { kind: "login" }), principal("bob"), principal("staff", { kind: "role" }), principal("me", { current: true }),
      principal("ann"), principal("admin", { kind: "role" }), principal("bob", {}, "%"),
    ];
    expect(names(sortPrincipals(list))).toEqual(["me", "admin", "staff", "ann", "bob", "bob@%", "zed"]);
  });

  it("leaves its input alone", () => {
    const list = [principal("b"), principal("a")];
    sortPrincipals(list);
    expect(names(list)).toEqual(["b", "a"]);
  });
});

describe("membersOf", () => {
  it("lists the principals that are members of the role", () => {
    const staff = id("staff");
    const list = [principal("ann", { memberOf: [staff] }), principal("bob"), principal("cy", { memberOf: [id("other"), staff] })];
    expect(names(membersOf(list, staff))).toEqual(["ann", "cy"]);
    expect(membersOf(list, id("staff", "%"))).toEqual([]);
  });
});

describe("roleTargets", () => {
  const staff = principal("staff", { kind: "role" });
  const ann = principal("ann", { memberOf: [staff.id] });
  const list = [staff, ann, principal("bob"), principal("ops", { kind: "role" }), principal("lg", { kind: "login" })];

  it("offers any principal but the member itself, its roles and bare logins on PostgreSQL and MySQL", () => {
    for (const engine of ["postgres", "mysql"] as const) expect(names(roleTargets(engine, list, ann))).toEqual(["bob", "ops"]);
  });

  it("offers roles only on MariaDB and SQL Server", () => {
    for (const engine of ["mariadb", "mssql"] as const) expect(names(roleTargets(engine, list, principal("bob")))).toEqual(["staff", "ops"]);
  });
});

describe("groupGrants", () => {
  it("groups a table's privileges, with the server and database first and a column apart from its table", () => {
    const orders = object("table", "public", "orders");
    const column = object("column", "public", "orders", "total");
    const db = object("database", null, "crm");
    const server = object("server", null, null);
    const groups = groupGrants([grant(orders, "SELECT"), grant(column, "UPDATE"), grant(db, "CONNECT"), grant(orders, "INSERT"), grant(server, "SELECT")]);
    expect(groups.map((g) => [g.object.kind, g.grants.map((x) => x.privilege)])).toEqual([
      ["server", ["SELECT"]], ["database", ["CONNECT"]], ["table", ["SELECT", "INSERT"]], ["column", ["UPDATE"]],
    ]);
  });

  it("tells two routines of one name apart by their arguments", () => {
    const groups = groupGrants([grant(object("function", "s", "f", "integer"), "EXECUTE"), grant(object("function", "s", "f", "text"), "EXECUTE")]);
    expect(groups).toHaveLength(2);
  });

  it("is empty for no grants", () => {
    expect(groupGrants([])).toEqual([]);
  });
});

describe("objectLabel", () => {
  it("names each kind the way its engine writes it", () => {
    expect(objectLabel("postgres", object("table", "public", "orders"), "Server")).toBe("public.orders");
    expect(objectLabel("postgres", object("column", "public", "orders", "total"), "Server")).toBe("public.orders.total");
    expect(objectLabel("postgres", object("function", "s", "f", "integer, text"), "Server")).toBe("s.f(integer, text)");
    expect(objectLabel("postgres", object("schema", "s", null), "Server")).toBe("s");
    expect(objectLabel("postgres", object("database", null, "crm"), "Server")).toBe("crm");
    expect(objectLabel("postgres", object("sequence", "s", "q"), "Server")).toBe("s.q");
    expect(objectLabel("mysql", object("server", null, null), "Server")).toBe("*.*");
    expect(objectLabel("mariadb", object("database", null, "crm"), "Server")).toBe("crm.*");
    expect(objectLabel("mysql", object("procedure", "crm", "p"), "Server")).toBe("crm.p");
    expect(objectLabel("mssql", object("server", null, null), "Server")).toBe("Server");
    expect(objectLabel("mssql", object("table", "dbo", "t"), "Server")).toBe("dbo.t");
    expect(objectLabel("mssql", object("database", null, "crm"), "Server")).toBe("crm");
  });
});

describe("nameProblem", () => {
  it("accepts a name, hostile characters included", () => {
    expect(nameProblem(`a"b'c]d\`é`, ["x"])).toBeNull();
    expect(nameProblem("x".repeat(128), [])).toBeNull();
  });

  it("refuses an empty, over-long, NUL or taken name", () => {
    expect(nameProblem("  ", [])).toBe("database.tools.users.problem.nameEmpty");
    expect(nameProblem("x".repeat(129), [])).toBe("database.tools.users.problem.nameLong");
    expect(nameProblem("a\0b", [])).toBe("database.tools.users.problem.nameNul");
    expect(nameProblem("app", ["app"])).toBe("database.tools.users.problem.nameTaken");
  });

  it("compares case only where the engine does", () => {
    expect(nameProblem("APP", ["app"])).toBeNull();
    expect(nameProblem("APP", ["app"], true)).toBe("database.tools.users.problem.nameTaken");
  });
});

describe("passwordProblem", () => {
  it("wants a password when required, and two equal ones", () => {
    expect(passwordProblem("", "", true)).toBe("database.tools.users.problem.passwordRequired");
    expect(passwordProblem("a", "b", true)).toBe("database.tools.users.problem.passwordMismatch");
    expect(passwordProblem("a\0", "a\0", false)).toBe("database.tools.users.problem.passwordNul");
    expect(passwordProblem("s3cret'", "s3cret'", true)).toBeNull();
  });

  it("lets an optional password stay empty", () => {
    expect(passwordProblem("", "", false)).toBeNull();
    expect(passwordProblem("", "x", false)).toBe("database.tools.users.problem.passwordMismatch");
  });
});

describe("actionBlocked", () => {
  const R = "database.tools.users.reason";
  const user = principal("app");
  const role = principal("staff", { kind: "role", canLogin: false });
  const actions = ["drop", "password", "login", "grant", "revoke", "member"] as const;

  it("allows every action on an ordinary user", () => {
    for (const action of actions) expect(actionBlocked(action, user, ctx)).toBeNull();
  });

  it("blocks every action while disconnected, ahead of any other reason", () => {
    for (const action of actions) {
      expect(actionBlocked(action, principal("me", { current: true }), { ...ctx, connected: false })).toBe("database.tools.reason.disconnected");
    }
  });

  it("blocks every action on a read-only host", () => {
    for (const action of actions) expect(actionBlocked(action, user, { ...ctx, readOnly: true })).toBe("database.tools.reason.readOnly");
  });

  it("won't drop or disable the account you are connected as", () => {
    const me = principal("me", { current: true });
    expect(actionBlocked("drop", me, ctx)).toBe(`${R}.ownAccount`);
    expect(actionBlocked("login", me, ctx)).toBe(`${R}.ownAccount`);
    expect(actionBlocked("password", me, ctx)).toBeNull();
    expect(actionBlocked("grant", me, ctx)).toBeNull();
  });

  it("won't drop a built-in principal but grants and revokes on it", () => {
    const fixed = principal("db_owner", { kind: "role", fixed: true });
    expect(actionBlocked("drop", fixed, { ...ctx, engine: "mssql" })).toBe(`${R}.builtIn`);
    expect(actionBlocked("revoke", fixed, { ...ctx, engine: "mssql" })).toBeNull();
  });

  it("gives a role that can't log in no password and no login switch on MySQL, MariaDB and SQL Server, but does on PostgreSQL", () => {
    for (const engine of ["mysql", "mariadb", "mssql"] as const) {
      expect(actionBlocked("password", role, { ...ctx, engine })).toBe(`${R}.noPassword`);
      expect(actionBlocked("login", role, { ...ctx, engine })).toBe(`${R}.noLogin`);
    }
    expect(actionBlocked("password", role, ctx)).toBeNull();
    expect(actionBlocked("login", role, ctx)).toBeNull();
  });

  it("gives a SQL Server user without a login no password, and a login-only row one", () => {
    const ctxMssql = { ...ctx, engine: "mssql" as const };
    expect(actionBlocked("password", principal("orphan", { canLogin: false }), ctxMssql)).toBe(`${R}.noPassword`);
    expect(actionBlocked("password", principal("lg", { kind: "login" }), ctxMssql)).toBeNull();
  });

  it("lets a SQL Server user whose login is disabled have it enabled again", () => {
    const off = principal("off", { canLogin: false, flags: ["disabled"] });
    expect(actionBlocked("login", off, { ...ctx, engine: "mssql" })).toBeNull();
    expect(actionBlocked("password", off, { ...ctx, engine: "mssql" })).toBeNull();
  });

  it("keeps grants and memberships off a login with no user in this database, but revokes its server grants", () => {
    const login = principal("lg", { kind: "login" });
    for (const action of ["grant", "member"] as const) expect(actionBlocked(action, login, { ...ctx, engine: "mssql" })).toBe(`${R}.loginOnly`);
    expect(actionBlocked("revoke", login, { ...ctx, engine: "mssql" })).toBeNull();
    expect(actionBlocked("drop", login, { ...ctx, engine: "mssql" })).toBeNull();
  });

  it("gives a SQL Server contained user no server login to change", () => {
    const contained = principal("cu", { flags: ["contained"] });
    for (const action of ["password", "login"] as const) expect(actionBlocked(action, contained, { ...ctx, engine: "mssql" })).toBe(`${R}.contained`);
    expect(actionBlocked("grant", contained, { ...ctx, engine: "mssql" })).toBeNull();
  });
});

describe("changeKept", () => {
  const table = object("table", "app", "orders");
  const revoke = { kind: "revoke" as const, id: id("u"), principal: "user" as const, object: table, privileges: ["SELECT", "UPDATE"] };

  it("holds when a revoked privilege on that object is still listed", () => {
    expect(changeKept(revoke, [], [grant(table, "UPDATE")])).toBe(true);
    expect(changeKept(revoke, [], [grant(table, "INSERT"), grant(object("table", "app", "other"), "SELECT")])).toBe(false);
    expect(changeKept(revoke, [], undefined)).toBe(false);
  });

  it("holds when the member is still in the role it left, and never for other changes", () => {
    const leave = { kind: "membership" as const, id: id("u"), role: id("staff"), add: false };
    expect(changeKept(leave, [principal("u", { memberOf: [id("staff")] })], undefined)).toBe(true);
    expect(changeKept(leave, [principal("u")], undefined)).toBe(false);
    expect(changeKept({ ...leave, add: true }, [principal("u", { memberOf: [id("staff")] })], undefined)).toBe(false);
    expect(changeKept({ kind: "drop", id: id("u"), principal: "user" }, [principal("u")], undefined)).toBe(false);
  });
});

describe("loginEnabled", () => {
  it("reads PostgreSQL's LOGIN, MySQL's account lock and SQL Server's disabled login", () => {
    expect(loginEnabled("postgres", principal("r", { kind: "role", canLogin: false }))).toBe(false);
    expect(loginEnabled("postgres", principal("u"))).toBe(true);
    expect(loginEnabled("mysql", principal("u", { canLogin: false, flags: ["locked"] }))).toBe(false);
    expect(loginEnabled("mariadb", principal("u"))).toBe(true);
    expect(loginEnabled("mssql", principal("u", { canLogin: false, flags: ["disabled"] }))).toBe(false);
    expect(loginEnabled("mssql", principal("u", { flags: ["locked"] }))).toBe(true);
  });
});

describe("grantTargets", () => {
  const tree: DbSchemaTree = {
    schemas: [{
      name: "app",
      tables: [{ name: "orders", kind: "table", columns: [], rows: null }, { name: "open_orders", kind: "view", columns: [], rows: null }],
      routines: [
        { name: "total", kind: "function", arguments: "integer, text", returns: "numeric" },
        { name: "purge", kind: "procedure", arguments: null, returns: null },
      ],
      triggers: [],
      sequences: [{ name: "orders_id_seq", type_name: "bigint" }],
    }],
  };

  it("names the tab's database for a database grant, and nothing without one", () => {
    expect(grantTargets("postgres", "database", "shop", null)).toEqual([object("database", null, "shop")]);
    expect(grantTargets("mysql", "database", null, tree)).toEqual([]);
  });

  it("lists schemas, tables with views, and sequences from the tree", () => {
    expect(grantTargets("postgres", "schema", "shop", tree)).toEqual([object("schema", "app", null)]);
    expect(grantTargets("postgres", "table", "shop", tree).map((o) => o.name)).toEqual(["orders", "open_orders"]);
    expect(grantTargets("postgres", "sequence", "shop", tree)).toEqual([object("sequence", "app", "orders_id_seq")]);
    expect(grantTargets("postgres", "table", "shop", null)).toEqual([]);
  });

  it("keeps PostgreSQL routine arguments, which tell overloads apart, and only there", () => {
    expect(grantTargets("postgres", "function", "shop", tree)).toEqual([object("function", "app", "total", "integer, text")]);
    expect(grantTargets("postgres", "procedure", "shop", tree)).toEqual([object("procedure", "app", "purge", "")]);
    expect(grantTargets("mysql", "function", "shop", tree)).toEqual([object("function", "app", "total")]);
  });
});
