import type { DatabaseEngine } from "@/types";
import type {
  DbGrant, DbGrantObject, DbGrantObjectKind, DbPrincipal, DbPrincipalChange, DbPrincipalId, DbPrincipalKind, DbSchemaTree,
} from "@/services/database";
import { searchMatcher } from "@/utils/search";

const KIND_ORDER: Record<DbPrincipalKind, number> = { role: 0, user: 1, login: 2 };

/** A listed row: SQL Server can list a login and a database principal under one name. */
export interface PrincipalRef extends DbPrincipalId { kind: DbPrincipalKind }
/** A selection saved before rows kept their kind matches the first row of its name. */
export type PrincipalPick = DbPrincipalId & { kind?: DbPrincipalKind };

export interface UsersPrefs {
  selected: PrincipalPick | null;
  filter: string;
}

export const USERS_DEFAULTS: UsersPrefs = Object.freeze<UsersPrefs>({ selected: null, filter: "" });

export function usersPrefs(saved: Partial<UsersPrefs> | undefined): UsersPrefs {
  const id = saved?.selected;
  const valid = !!id && typeof id.name === "string" && (id.host === null || typeof id.host === "string");
  const kind = valid && typeof id.kind === "string" && id.kind in KIND_ORDER ? { kind: id.kind } : {};
  return {
    selected: valid ? { name: id.name, host: id.host, ...kind } : null,
    filter: typeof saved?.filter === "string" ? saved.filter : "",
  };
}

export const mysqlFamily = (engine: DatabaseEngine) => engine === "mysql" || engine === "mariadb";

export const principalKey = (id: DbPrincipalId): string => (id.host === null ? id.name : `${id.name}@${id.host}`);

export const sameId = (a: DbPrincipalId, b: DbPrincipalId) => a.name === b.name && a.host === b.host;

export const refOf = (p: DbPrincipal): PrincipalRef => ({ name: p.id.name, host: p.id.host, kind: p.kind });

export const idOf = ({ name, host }: DbPrincipalId): DbPrincipalId => ({ name, host });

export const isRef = (pick: PrincipalPick | null): pick is PrincipalRef => !!pick?.kind;

export const samePick = (a: PrincipalPick, b: PrincipalPick) => sameId(a, b) && (!a.kind || !b.kind || a.kind === b.kind);

export const isRow = (pick: PrincipalPick) => (p: DbPrincipal) => samePick(pick, refOf(p));

export const rowKey = (ref: PrincipalRef) => `${ref.kind}:${principalKey(ref)}`;

/** Every row key the pick can name: one when it has a kind, else one per kind. */
export const rowKeys = (pick: PrincipalPick): string[] =>
  (isRef(pick) ? [pick.kind] : (Object.keys(KIND_ORDER) as DbPrincipalKind[])).map((kind) => rowKey({ ...idOf(pick), kind }));

/** Grants and memberships never act on a login row, so they name no kind. */
export const changedPick = (change: DbPrincipalChange): PrincipalPick => {
  switch (change.kind) {
    case "create": return { name: change.name, host: change.host, kind: change.role ? "role" : "user" };
    case "grant":
    case "membership": return change.id;
    default: return { ...change.id, kind: change.principal };
  }
};

export function filterPrincipals(list: readonly DbPrincipal[], filter: string): DbPrincipal[] {
  const matches = searchMatcher(filter);
  return list.filter((p) => matches(p.id.name, p.id.host));
}

export function sortPrincipals(list: readonly DbPrincipal[]): DbPrincipal[] {
  return [...list].sort((a, b) =>
    Number(b.current) - Number(a.current)
    || KIND_ORDER[a.kind] - KIND_ORDER[b.kind]
    || a.id.name.localeCompare(b.id.name)
    || (a.id.host ?? "").localeCompare(b.id.host ?? ""));
}

export function membersOf(list: readonly DbPrincipal[], role: DbPrincipalId): DbPrincipal[] {
  return list.filter((p) => p.memberOf.some((m) => sameId(m, role)));
}

/** MariaDB and SQL Server limit membership to roles; PostgreSQL and MySQL accept any principal. */
const rolesOnlyMembership = (engine: DatabaseEngine) => engine === "mariadb" || engine === "mssql";

export function roleTargets(engine: DatabaseEngine, list: readonly DbPrincipal[], member: DbPrincipal): DbPrincipal[] {
  return list.filter((p) =>
    !sameId(p.id, member.id)
    && p.kind !== "login"
    && (!rolesOnlyMembership(engine) || p.kind === "role")
    && !member.memberOf.some((m) => sameId(m, p.id)));
}

const OBJECT_ORDER: DbGrantObjectKind[] = ["server", "database", "schema", "table", "column", "sequence", "function", "procedure"];

export const objectKey = (o: DbGrantObject) => JSON.stringify([o.kind, o.schema, o.name, o.detail]);

export interface GrantGroup { object: DbGrantObject; grants: DbGrant[] }

export function groupGrants(grants: readonly DbGrant[]): GrantGroup[] {
  const groups = new Map<string, GrantGroup>();
  for (const grant of grants) {
    const key = objectKey(grant.object);
    const group = groups.get(key);
    if (group) group.grants.push(grant);
    else groups.set(key, { object: grant.object, grants: [grant] });
  }
  return [...groups.values()].sort((a, b) =>
    OBJECT_ORDER.indexOf(a.object.kind) - OBJECT_ORDER.indexOf(b.object.kind)
    || (a.object.schema ?? "").localeCompare(b.object.schema ?? "")
    || (a.object.name ?? "").localeCompare(b.object.name ?? "")
    || (a.object.detail ?? "").localeCompare(b.object.detail ?? ""));
}

export function objectLabel(engine: DatabaseEngine, { kind, schema, name, detail }: DbGrantObject, serverLabel: string): string {
  const mysql = mysqlFamily(engine);
  if (kind === "server") return mysql ? "*.*" : serverLabel;
  if (kind === "database") return mysql ? `${name ?? "*"}.*` : name ?? "";
  if (kind === "schema") return schema ?? name ?? "";
  const qualified = [schema, name].filter((part) => part !== null && part !== "").join(".");
  if (kind === "column") return detail ? `${qualified}.${detail}` : qualified;
  return engine === "postgres" && (kind === "function" || kind === "procedure") ? `${qualified}(${detail ?? ""})` : qualified;
}

export function grantTargets(engine: DatabaseEngine, kind: DbGrantObjectKind, database: string | null, tree: DbSchemaTree | null): DbGrantObject[] {
  const target = (schema: string | null, name: string | null, detail: string | null = null): DbGrantObject => ({ kind, schema, name, detail });
  if (kind === "database") return database === null ? [] : [target(null, database)];
  const schemas = tree?.schemas ?? [];
  switch (kind) {
    case "schema": return schemas.map((s) => target(s.name, null));
    case "table": return schemas.flatMap((s) => s.tables.map((tb) => target(s.name, tb.name)));
    case "sequence": return schemas.flatMap((s) => s.sequences.map((q) => target(s.name, q.name)));
    case "function":
    case "procedure":
      return schemas.flatMap((s) => s.routines
        .filter((r) => r.kind === kind)
        .map((r) => target(s.name, r.name, engine === "postgres" ? r.arguments ?? "" : null)));
    default: return [];
  }
}

const NAME_LIMIT = 128;
const P = "database.tools.users.problem";

/** `ignoreCase`: SQL Server compares names case-insensitively. */
export function nameProblem(name: string, existing: readonly string[], ignoreCase = false): string | null {
  if (!name.trim()) return `${P}.nameEmpty`;
  if ([...name].length > NAME_LIMIT) return `${P}.nameLong`;
  if (name.includes("\0")) return `${P}.nameNul`;
  const fold = (s: string) => (ignoreCase ? s.toLowerCase() : s);
  return existing.some((other) => fold(other) === fold(name)) ? `${P}.nameTaken` : null;
}

export function passwordProblem(password: string, repeat: string, required: boolean): string | null {
  if (required && !password) return `${P}.passwordRequired`;
  if (password.includes("\0")) return `${P}.passwordNul`;
  return password === repeat ? null : `${P}.passwordMismatch`;
}

export type UsersAction = "drop" | "password" | "login" | "grant" | "revoke" | "member";

export interface UsersContext { engine: DatabaseEngine; readOnly: boolean; connected: boolean }

const R = "database.tools.users.reason";

export const loginOff = (p: DbPrincipal) => p.flags.includes("disabled") || p.flags.includes("locked");

const lacksLogin = (engine: DatabaseEngine, p: DbPrincipal) =>
  p.kind === "role" ? engine !== "postgres" : engine === "mssql" && p.kind === "user" && !p.canLogin && !loginOff(p);

export function loginEnabled(engine: DatabaseEngine, p: DbPrincipal): boolean {
  if (engine === "postgres") return p.canLogin;
  return !p.flags.includes(engine === "mssql" ? "disabled" : "locked");
}

export const changeBlocked = ({ readOnly, connected }: UsersContext): string | null =>
  (!connected ? "database.tools.reason.disconnected" : readOnly ? "database.tools.reason.readOnly" : null);

/** The i18n key of why the action can't be done on this principal now, or null. */
export function actionBlocked(action: UsersAction, principal: DbPrincipal, ctx: UsersContext): string | null {
  const blocked = changeBlocked(ctx);
  if (blocked) return blocked;
  const { engine } = ctx;
  switch (action) {
    case "drop":
      if (principal.current) return `${R}.ownAccount`;
      return principal.fixed ? `${R}.builtIn` : null;
    case "password":
      if (principal.flags.includes("contained")) return `${R}.contained`;
      return lacksLogin(engine, principal) ? `${R}.noPassword` : null;
    case "login":
      if (principal.current) return `${R}.ownAccount`;
      if (principal.flags.includes("contained")) return `${R}.contained`;
      return lacksLogin(engine, principal) ? `${R}.noLogin` : null;
    case "revoke":
      return null;
    default:
      return principal.kind === "login" ? `${R}.loginOnly` : null;
  }
}

/** A revoke or a role removal the server accepted but didn't do, as PostgreSQL does for one another role granted. */
export function changeKept(change: DbPrincipalChange, principals: readonly DbPrincipal[], grants: readonly DbGrant[] | undefined): boolean {
  if (change.kind === "revoke") {
    const object = objectKey(change.object);
    return !!grants?.some((g) => objectKey(g.object) === object && change.privileges.includes(g.privilege));
  }
  if (change.kind !== "membership" || change.add) return false;
  return principals.some((p) => sameId(p.id, change.id) && p.memberOf.some((m) => sameId(m, change.role)));
}
