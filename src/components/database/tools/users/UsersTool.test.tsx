// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ReactNode } from "react";

const t = vi.hoisted(() => (k: string, v?: Record<string, unknown>) => (v ? `${k} ${JSON.stringify(v)}` : k));
vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t }),
  initReactI18next: { type: "3rdParty", init: () => {} },
}));
vi.mock("@iconify/react", () => ({ Icon: () => null }));
const db = vi.hoisted(() => ({
  dbUsers: vi.fn(),
  dbUserGrants: vi.fn(),
  dbUserStatements: vi.fn(),
  dbUserChange: vi.fn(),
  dbSchema: vi.fn(),
  dbMonitorClose: vi.fn(async () => {}),
  dbToolCancel: vi.fn(async () => {}),
  dbCancel: vi.fn(async () => {}),
  dbClose: vi.fn(async () => {}),
}));
vi.mock("@/services/database", () => db);
const appToast = vi.hoisted(() => vi.fn());
vi.mock("@/services/appToast", () => ({ appToast }));
vi.mock("@/components/mobile/sheets/BottomSheet", () => ({
  default: ({ title, children }: { title?: string; children: ReactNode }) => <div role="dialog" aria-label={title}>{children}</div>,
}));
vi.mock("@/components/mobile/MobileEditScreen", () => ({
  default: ({ title, primary, children }: { title: string; primary: { label: string; disabled?: boolean; onClick: () => void }; children: ReactNode }) => (
    <div role="dialog" aria-label={title} data-mobile-edit-screen="">
      {children}
      <button type="button" data-mobile-submit="" disabled={primary.disabled} onClick={primary.onClick}>{primary.label}</button>
    </div>
  ),
}));
vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });

import type { Connection, DatabaseEngine, DatabaseSettings } from "@/types";
import type { DbGrant, DbGrantObject, DbPrincipal, DbPrincipalChange, DbPrincipalId, DbUsersOverview } from "@/services/database";
import { activeTab, useDatabaseStore, useDbSession } from "@/stores/databaseStore";
import { useDatabaseUsersStore } from "@/stores/databaseUsersStore";
import { useSessionStore } from "@/stores/sessionStore";
import { UsersTool } from "./UsersTool";

const SID = "s1";
const U = "database.tools.users";

const id = (name: string, host: string | null = null): DbPrincipalId => ({ name, host });
const principal = (name: string, change: Partial<DbPrincipal> = {}): DbPrincipal => ({
  id: id(name), kind: "user", canLogin: true, flags: [], memberOf: [], current: false, fixed: false, ...change,
});
const ORDERS: DbGrantObject = { kind: "table", schema: "public", name: "orders", detail: null };
const PUBLIC: DbGrantObject = { kind: "schema", schema: "public", name: null, detail: null };
const appGrants = (): DbGrant[] => [
  { object: ORDERS, privilege: "SELECT", state: "granted" },
  { object: ORDERS, privilege: "UPDATE", state: "withGrantOption" },
  { object: PUBLIC, privilege: "USAGE", state: "granted" },
];

const postgres = (): DbUsersOverview => ({
  principals: [
    principal("admin", { current: true, flags: ["superuser"] }),
    principal("app", { memberOf: [id("readers")] }),
    principal("readers", { kind: "role", canLogin: false }),
    principal("writers", { kind: "role", canLogin: false }),
  ],
  grantable: [{ object: "table", names: ["SELECT", "INSERT", "UPDATE"] }, { object: "schema", names: ["USAGE", "CREATE"] }],
  notes: [],
});

const mssql = (): DbUsersOverview => ({
  principals: [
    principal("app"),
    principal("db_owner", { kind: "role", canLogin: false, fixed: true }),
    principal("lg", { kind: "login" }),
  ],
  grantable: [{ object: "table", names: ["SELECT"] }],
  notes: [{ kind: "loginsLimited" }],
});

const host = (engine: DatabaseEngine, settings: Partial<DatabaseSettings> = {}) =>
  ({ id: "c1", name: "crm", host: "db", port: 5432, connection_type: "database", database: { engine, ...settings } }) as unknown as Connection;

function Tool({ layout, settings, connected }: { layout: "desktop" | "mobile"; settings: Partial<DatabaseSettings>; connected: boolean }) {
  const session = useDbSession(SID);
  if (!session) return null;
  return (
    <UsersTool sessionId={SID} session={session} tab={activeTab(session)} connection={host(session.engine, settings)} connected={connected} layout={layout} />
  );
}

let tabId = "";
const show = async ({ layout = "desktop", engine = "postgres", settings = {}, connected = true, first = "app" }: {
  layout?: "desktop" | "mobile"; engine?: DatabaseEngine; settings?: Partial<DatabaseSettings>; connected?: boolean; first?: string;
} = {}) => {
  useDatabaseStore.getState().ensure(SID, engine);
  useDatabaseStore.getState().openTool(SID, "users");
  tabId = activeTab(useDatabaseStore.getState().sessions[SID]).id;
  render(<Tool layout={layout} settings={settings} connected={connected} />);
  await waitFor(() => expect(row(first)).toBeTruthy());
};

const row = (name: string) => document.querySelector<HTMLElement>(`[data-users-principal="${name}"]`);
const tap = (name: string) => {
  const el = row(name)!;
  fireEvent.click(el.tagName === "BUTTON" ? el : el.querySelector("button")!);
};
const choose = async (name: string) => {
  tap(name);
  await waitFor(() => expect(document.querySelector("[data-users-detail] [data-users-grants-section]")).toBeTruthy());
};
const found = <E extends Element = HTMLElement>(selector: string) => waitFor(() => {
  const el = document.querySelector<E>(selector);
  if (!el) throw new Error(`${selector} not shown`);
  return el;
});
const action = (key: string) => document.querySelector<HTMLButtonElement>(`[data-users-action="${key}"]`)!;
const dialog = () => screen.getByRole("dialog");
const runButton = () => within(dialog()).getByRole("button", { name: `${U}.confirm.run` }) as HTMLButtonElement;
const statementsShown = () => waitFor(() => expect(dialog().querySelector("[data-users-statements]")).toBeTruthy());
const type = (attr: string, value: string) => fireEvent.change(document.querySelector(`[${attr}]`)!, { target: { value } });
const pick = (trigger: string, option: string) => {
  fireEvent.click(screen.getByRole("button", { name: trigger }));
  fireEvent.click(screen.getAllByText(option).slice(-1)[0].closest("button")!);
};
const statementsFor = (change: DbPrincipalChange) => expect(db.dbUserStatements).toHaveBeenLastCalledWith(SID, null, change);

afterEach(async () => {
  cleanup();
  await useDatabaseUsersStore.getState().dispose(tabId);
});
beforeEach(() => {
  vi.clearAllMocks();
  for (const fn of [db.dbUsers, db.dbUserGrants, db.dbUserStatements, db.dbUserChange, db.dbSchema]) fn.mockReset();
  db.dbUsers.mockResolvedValue(postgres());
  db.dbUserGrants.mockImplementation(async (_s: string, _d: string | null, who: DbPrincipalId) => (who.name === "app" ? appGrants() : []));
  db.dbUserStatements.mockImplementation(async (_s: string, _d: string | null, change: DbPrincipalChange) =>
    (change.kind === "create" ? [`CREATE ROLE "${change.name}" WITH LOGIN PASSWORD '********'`] : [`${change.kind.toUpperCase()} …`]));
  db.dbUserChange.mockResolvedValue(undefined);
  db.dbSchema.mockResolvedValue({
    schemas: [{ name: "public", tables: [{ name: "orders", kind: "table", columns: [], rows: null }], routines: [], triggers: [], sequences: [] }],
  });
  useDatabaseUsersStore.setState({ users: {} });
  useDatabaseStore.setState({ sessions: {} });
  useSessionStore.setState({ sessions: [{ id: SID, connectionId: "c1", connectionName: "crm", status: "connected", type: "database" }], activeSessionId: SID });
});

describe("desktop", () => {
  test("lists principals with their badges; the chosen one shows its roles, and a role its members", async () => {
    await show();
    expect(row("admin")!.querySelector('[data-users-badge="you"]')).toBeTruthy();
    expect(row("admin")!.querySelector('[data-users-badge="superuser"]')).toBeTruthy();
    expect(row("app")!.querySelector("[data-users-badge]")).toBeNull();
    expect(row("readers")!.querySelector('[data-users-badge="noLogin"]')).toBeNull();
    expect(screen.getByText(`${U}.choose`)).toBeTruthy();
    await choose("app");
    expect(row("app")!.getAttribute("data-selected")).toBe("true");
    expect(document.querySelector("[data-users-detail-header]")!.textContent).toContain("app");
    expect(document.querySelector('[data-users-member-of] [data-users-role="readers"]')).toBeTruthy();
    expect(document.querySelector("[data-users-members]")).toBeNull();
    fireEvent.click(within(document.querySelector<HTMLElement>('[data-users-role="readers"]')!).getByText("readers"));
    await waitFor(() => expect(row("readers")!.getAttribute("data-selected")).toBe("true"));
    expect(document.querySelector('[data-users-members] [data-users-member="app"]')).toBeTruthy();
  });

  test("grants are grouped by object, with their grant option", async () => {
    await show();
    await choose("app");
    const orders = await found<HTMLElement>('[data-users-grant-object="public.orders"]');
    expect([...orders.querySelectorAll("[data-users-grant]")].map((c) => c.getAttribute("data-users-grant"))).toEqual(["SELECT", "UPDATE"]);
    expect(orders.querySelector('[data-users-grant="UPDATE"]')!.getAttribute("data-users-grant-state")).toBe("withGrantOption");
    expect(document.querySelector('[data-users-grant-object="public"] [data-users-grant="USAGE"]')).toBeTruthy();
  });

  test("the account you are connected as can't be dropped or disabled, and says why", async () => {
    await show();
    await choose("admin");
    for (const key of ["drop", "login"]) {
      expect(action(key).getAttribute("aria-disabled")).toBe("true");
      expect(action(key).title).toBe(`${U}.reason.ownAccount`);
      fireEvent.click(action(key));
    }
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(action("password").getAttribute("aria-disabled")).toBeNull();
  });

  test("a read-only host greys every change out with the read-only reason and sends nothing", async () => {
    await show({ settings: { read_only: true } });
    const reason = "database.tools.reason.readOnly";
    const create = document.querySelector<HTMLButtonElement>("[data-users-create]")!;
    expect(create.title).toBe(reason);
    fireEvent.click(create);
    await choose("app");
    for (const key of ["password", "login", "drop"]) expect(action(key).title).toBe(reason);
    expect(document.querySelector<HTMLElement>("[data-users-grant-open]")!.title).toBe(reason);
    expect(document.querySelector<HTMLElement>("[data-users-add-role]")!.title).toBe(reason);
    const revoke = await found<HTMLButtonElement>('[data-users-grant="SELECT"] [data-users-chip-remove]');
    expect(revoke.title).toBe(reason);
    fireEvent.click(revoke);
    fireEvent.click(action("drop"));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(db.dbUserStatements).not.toHaveBeenCalled();
  });

  test("Create shows the masked statements before it applies the change", async () => {
    await show();
    fireEvent.click(document.querySelector("[data-users-create]")!);
    type("data-users-name", "app2");
    type("data-users-password", "s3cret");
    type("data-users-repeat", "nope");
    const submit = document.querySelector<HTMLButtonElement>("[data-users-submit]")!;
    expect(submit.title).toBe(`${U}.problem.passwordMismatch`);
    fireEvent.click(submit);
    expect(db.dbUserStatements).not.toHaveBeenCalled();
    type("data-users-repeat", "s3cret");
    fireEvent.click(submit);
    await statementsShown();
    const change: DbPrincipalChange = { kind: "create", name: "app2", host: null, role: false, login: true, password: "s3cret", forLogin: null };
    statementsFor(change);
    expect(dialog().querySelector("[data-users-statements]")!.textContent).toBe(`CREATE ROLE "app2" WITH LOGIN PASSWORD '********';`);
    expect(dialog().textContent).not.toContain("s3cret");
    expect(db.dbUserChange).not.toHaveBeenCalled();
    fireEvent.click(runButton());
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(db.dbUserChange).toHaveBeenCalledWith(SID, null, change);
    expect(appToast).toHaveBeenCalledWith("success", `${U}.done.createUser {"name":"app2"}`);
  });

  test("revoking one privilege sends that grant's object; Revoke all sends every privilege on it", async () => {
    await show();
    await choose("app");
    fireEvent.click(await found('[data-users-grant-object="public.orders"] [data-users-grant="SELECT"] [data-users-chip-remove]'));
    await statementsShown();
    statementsFor({ kind: "revoke", id: id("app"), principal: "user", object: ORDERS, privileges: ["SELECT"] });
    fireEvent.click(runButton());
    await waitFor(() => expect(db.dbUserChange).toHaveBeenCalledWith(SID, null, { kind: "revoke", id: id("app"), principal: "user", object: ORDERS, privileges: ["SELECT"] }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(appToast).toHaveBeenCalledWith("warning", `${U}.done.kept {"name":"app"}`);
    fireEvent.click(await found('[data-users-grant-object="public.orders"] [data-users-revoke-object]'));
    await statementsShown();
    statementsFor({ kind: "revoke", id: id("app"), principal: "user", object: ORDERS, privileges: ["SELECT", "UPDATE"] });
  });

  test("Grant offers the allow-listed privileges of the chosen kind and objects from the schema tree", async () => {
    await show();
    await choose("app");
    fireEvent.click(document.querySelector("[data-users-grant-open]")!);
    const offered = () => [...document.querySelectorAll("[data-users-privilege]")].map((o) => o.getAttribute("data-users-privilege"));
    expect(offered()).toEqual(["SELECT", "INSERT", "UPDATE"]);
    pick(`${U}.grant.kind`, `${U}.objectKind.schema`);
    expect(offered()).toEqual(["USAGE", "CREATE"]);
    pick(`${U}.grant.kind`, `${U}.objectKind.table`);
    await waitFor(() => expect(screen.getByRole("button", { name: `${U}.grant.object` })).toBeTruthy());
    expect(db.dbSchema).toHaveBeenCalledWith(SID, null);
    pick(`${U}.grant.object`, "public.orders");
    fireEvent.click(document.querySelector('[data-users-privilege="SELECT"]')!);
    fireEvent.click(document.querySelector("[data-users-grant-option]")!);
    fireEvent.click(document.querySelector("[data-users-submit]")!);
    await statementsShown();
    statementsFor({ kind: "grant", id: id("app"), object: ORDERS, privileges: ["SELECT"], grantOption: true });
    fireEvent.click(within(dialog()).getByRole("button", { name: "common.action.cancel" }));
    expect(document.querySelector('[data-users-privilege="SELECT"]')!.getAttribute("aria-checked")).toBe("true");
  });

  test("Grant finds an object among many", async () => {
    const tables = Array.from({ length: 12 }, (_, i) => ({ name: `t${i}`, kind: "table", columns: [], rows: null }));
    db.dbSchema.mockResolvedValue({ schemas: [{ name: "public", tables, routines: [], triggers: [], sequences: [] }] });
    await show();
    await choose("app");
    fireEvent.click(document.querySelector("[data-users-grant-open]")!);
    await found("[data-users-grant-find]");
    type("data-users-grant-find", "t11");
    fireEvent.click(screen.getByRole("button", { name: `${U}.grant.object` }));
    expect(screen.queryByText("public.t10")).toBeNull();
    expect(screen.getAllByText("public.t11").length).toBeGreaterThan(0);
  });

  test("a MySQL tab without a database picks the database to grant on", async () => {
    db.dbUsers.mockResolvedValue({
      principals: [{ ...principal("app"), id: id("app", "%") }],
      grantable: [{ object: "database", names: ["SELECT"] }, { object: "table", names: ["SELECT"] }],
      notes: [],
    });
    await show({ engine: "mysql", first: "app@%" });
    useDatabaseStore.setState((s) => ({
      sessions: { ...s.sessions, [SID]: { ...s.sessions[SID], databases: { default: null, names: ["shop"], complete: true } } },
    }));
    await choose("app@%");
    fireEvent.click(document.querySelector("[data-users-grant-open]")!);
    expect(document.querySelector<HTMLElement>("[data-users-submit]")!.title).toBe(`${U}.grant.chooseDatabase`);
    pick(`${U}.objectKind.database`, "shop");
    expect(document.querySelector("[data-users-grant-database]")!.textContent).toBe("shop.*");
    fireEvent.click(document.querySelector('[data-users-privilege="SELECT"]')!);
    fireEvent.click(document.querySelector("[data-users-submit]")!);
    await statementsShown();
    const database: DbGrantObject = { kind: "database", schema: null, name: "shop", detail: null };
    statementsFor({ kind: "grant", id: id("app", "%"), object: database, privileges: ["SELECT"], grantOption: false });
  });

  test("a failed change stays in its dialog with the error, and says nothing else", async () => {
    db.dbUserChange.mockRejectedValueOnce(new Error('role "app" cannot be dropped because some objects depend on it'));
    await show();
    await choose("app");
    fireEvent.click(action("drop"));
    await statementsShown();
    expect(dialog().querySelector("[data-users-confirm]")!.getAttribute("data-danger")).toBe("true");
    expect(dialog().querySelector("[data-production]")).toBeNull();
    fireEvent.click(runButton());
    await waitFor(() => expect(within(dialog()).getByRole("alert").textContent).toContain("cannot be dropped"));
    expect(appToast).not.toHaveBeenCalled();
  });

  test("a preview the server refuses is said, and the change can't run", async () => {
    db.dbUserStatements.mockRejectedValueOnce(new Error("Choose at least one privilege"));
    await show();
    await choose("app");
    fireEvent.click(action("password"));
    type("data-users-password", "pw");
    type("data-users-repeat", "pw");
    fireEvent.click(document.querySelector("[data-users-submit]")!);
    await waitFor(() => expect(within(dialog()).getByRole("alert").textContent).toBe("Choose at least one privilege"));
    expect(runButton().disabled).toBe(true);
    fireEvent.click(runButton());
    expect(db.dbUserChange).not.toHaveBeenCalled();
  });

  test("a failed grants read says so in the section and tries again, without blaming the overview", async () => {
    db.dbUserGrants.mockRejectedValueOnce(new Error("permission denied for pg_class"));
    await show();
    await choose("app");
    const failed = await found("[data-users-grants-failed]");
    expect(within(failed).getByRole("alert").textContent).toBe(`${U}.grants.failed {"error":"permission denied for pg_class"}`);
    expect(document.querySelector("[data-users-error]")).toBeNull();
    expect(screen.queryByText(`${U}.grants.loading`)).toBeNull();
    fireEvent.click(failed.querySelector("[data-users-grants-retry]")!);
    await found('[data-users-grant-object="public.orders"]');
    expect(document.querySelector("[data-users-grants-failed]")).toBeNull();
  });

  test("MySQL accounts take a host, % by default; MariaDB roles have none", async () => {
    db.dbUsers.mockResolvedValue({ ...postgres(), principals: [{ ...principal("app"), id: id("app", "%") }] });
    await show({ engine: "mysql", first: "app@%" });
    fireEvent.click(document.querySelector("[data-users-create]")!);
    expect(document.querySelector('[data-users-create-kind="user"]')!.getAttribute("aria-checked")).toBe("true");
    expect(document.querySelector<HTMLInputElement>("[data-users-host]")!.value).toBe("%");
    type("data-users-name", "app");
    type("data-users-password", "pw");
    type("data-users-repeat", "pw");
    expect(document.querySelector<HTMLElement>("[data-users-submit]")!.title).toBe(`${U}.problem.nameTaken`);
    type("data-users-host", "10.%");
    fireEvent.click(document.querySelector("[data-users-submit]")!);
    await statementsShown();
    statementsFor({ kind: "create", name: "app", host: "10.%", role: false, login: true, password: "pw", forLogin: null });
    cleanup();
    await useDatabaseUsersStore.getState().dispose(tabId);
    useDatabaseStore.setState({ sessions: {} });
    await show({ engine: "mariadb", first: "app@%" });
    fireEvent.click(document.querySelector("[data-users-create]")!);
    fireEvent.click(document.querySelector('[data-users-create-kind="role"]')!);
    expect(document.querySelector("[data-users-host]")).toBeNull();
    expect(document.querySelector("[data-users-password]")).toBeNull();
    type("data-users-name", "auditors");
    fireEvent.click(document.querySelector("[data-users-submit]")!);
    await statementsShown();
    statementsFor({ kind: "create", name: "auditors", host: null, role: true, login: false, password: null, forLogin: null });
  });

  test("a production host confirms in the production style", async () => {
    await show({ settings: { environment: "production" } });
    await choose("app");
    fireEvent.click(action("login"));
    await statementsShown();
    statementsFor({ kind: "setLogin", id: id("app"), principal: "user", enabled: false });
    expect(dialog().querySelector("[data-production]")).toBeTruthy();
  });

  test("SQL Server lists logins without a user apart, and offers to add one to the database", async () => {
    db.dbUsers.mockResolvedValue(mssql());
    const server: DbGrantObject = { kind: "server", schema: null, name: null, detail: null };
    db.dbUserGrants.mockResolvedValue([{ object: server, privilege: "VIEW SERVER STATE", state: "granted" }]);
    await show({ engine: "mssql" });
    expect(document.querySelector('[data-users-note="loginsLimited"]')).toBeTruthy();
    const heading = document.querySelector("[data-users-group='logins']")!;
    expect(heading.compareDocumentPosition(row("lg")!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(heading.compareDocumentPosition(row("app")!) & Node.DOCUMENT_POSITION_PRECEDING).toBeTruthy();
    await choose("lg");
    expect(db.dbUserGrants).toHaveBeenLastCalledWith(SID, null, id("lg"), "login");
    const revoke = await found<HTMLElement>('[data-users-grant="VIEW SERVER STATE"] [data-users-chip-remove]');
    expect(revoke.getAttribute("aria-disabled")).toBeNull();
    expect(document.querySelector<HTMLElement>("[data-users-grant-open]")!.title).toBe(`${U}.reason.loginOnly`);
    expect(action("drop").getAttribute("aria-disabled")).toBeNull();
    fireEvent.click(action("addToDatabase"));
    expect(document.querySelector('[data-users-create-kind="existing"]')!.getAttribute("aria-checked")).toBe("true");
    expect(document.querySelector<HTMLInputElement>("[data-users-name]")!.value).toBe("lg");
    expect(document.querySelector("[data-users-password]")).toBeNull();
    fireEvent.click(document.querySelector("[data-users-submit]")!);
    await statementsShown();
    statementsFor({ kind: "create", name: "lg", host: null, role: false, login: true, password: null, forLogin: "lg" });
  });

  test("SQL Server keeps a login apart from a same-named role: each row opens itself and drops its own kind", async () => {
    db.dbUsers.mockResolvedValue({ ...mssql(), principals: [principal("rep", { kind: "role", canLogin: false }), principal("rep", { kind: "login" })] });
    await show({ engine: "mssql", first: "rep" });
    const rowOf = (kind: string) => document.querySelector<HTMLElement>(`[data-users-principal="rep"][data-users-kind="${kind}"]`)!;
    for (const [kind, other] of [["login", "role"], ["role", "login"]] as const) {
      fireEvent.click(rowOf(kind));
      await waitFor(() => expect(db.dbUserGrants).toHaveBeenLastCalledWith(SID, null, id("rep"), kind));
      expect(rowOf(kind).getAttribute("data-selected")).toBe("true");
      expect(rowOf(other).getAttribute("data-selected")).toBeNull();
      fireEvent.click(action("drop"));
      await statementsShown();
      statementsFor({ kind: "drop", id: id("rep"), principal: kind });
      fireEvent.click(within(dialog()).getByRole("button", { name: "common.action.cancel" }));
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    }
  });

  test("a SQL Server deny reads apart from a grant", async () => {
    db.dbUsers.mockResolvedValue(mssql());
    db.dbUserGrants.mockResolvedValue([
      { object: ORDERS, privilege: "SELECT", state: "granted" },
      { object: ORDERS, privilege: "DELETE", state: "denied" },
    ]);
    await show({ engine: "mssql" });
    await choose("app");
    const denied = await found<HTMLElement>('[data-users-grant="DELETE"]');
    expect(denied.getAttribute("data-users-grant-state")).toBe("denied");
    expect(denied.className).toContain("--t-status-warning");
    expect(document.querySelector<HTMLElement>('[data-users-grant="SELECT"]')!.className).not.toContain("--t-status-warning");
  });

  test("a new SQL Server login needs a password; a built-in role can't be dropped", async () => {
    db.dbUsers.mockResolvedValue(mssql());
    await show({ engine: "mssql" });
    fireEvent.click(document.querySelector("[data-users-create]")!);
    expect(document.querySelector('[data-users-create-kind="login"]')!.getAttribute("aria-checked")).toBe("true");
    type("data-users-name", "svc");
    expect(document.querySelector<HTMLElement>("[data-users-submit]")!.title).toBe(`${U}.problem.passwordRequired`);
    fireEvent.click(within(dialog()).getByRole("button", { name: "common.action.cancel" }));
    await choose("db_owner");
    expect(action("drop").title).toBe(`${U}.reason.builtIn`);
  });
});

describe("mobile", () => {
  test("principals are rows; a tap opens the detail screen, whose actions are in a sheet", async () => {
    await show({ layout: "mobile" });
    expect(row("app")!.textContent).toContain(`${U}.kind.user`);
    expect(row("admin")!.querySelector('[data-users-badge="superuser"]')).toBeTruthy();
    expect(row("admin")!.textContent).not.toContain(`${U}.flag.superuser`);
    tap("app");
    const detail = await found<HTMLElement>("[data-users-detail]");
    expect(detail.querySelector('[data-users-member-of] [data-users-role="readers"]')).toBeTruthy();
    await waitFor(() => expect(detail.querySelector('[data-users-grant-object="public.orders"] [data-users-grant="SELECT"]')).toBeTruthy());
    fireEvent.click(detail.querySelector("[data-users-actions]")!);
    const sheet = screen.getByRole("dialog", { name: "app" });
    expect([...sheet.querySelectorAll("[data-users-sheet-action]")].map((b) => b.getAttribute("data-users-sheet-action"))).toEqual(["password", "login", "drop"]);
    fireEvent.click(sheet.querySelector('[data-users-sheet-action="drop"]')!);
    expect(screen.queryByRole("dialog", { name: "app" })).toBeNull();
    await statementsShown();
    fireEvent.click(runButton());
    await waitFor(() => expect(db.dbUserChange).toHaveBeenCalledWith(SID, null, { kind: "drop", id: id("app"), principal: "user" }));
  });

  test("the sheet greys the own account's actions out and says why", async () => {
    await show({ layout: "mobile" });
    tap("admin");
    fireEvent.click(await found("[data-users-actions]"));
    const drop = document.querySelector<HTMLButtonElement>('[data-users-sheet-action="drop"]')!;
    expect(drop.disabled).toBe(true);
    expect(drop.textContent).toContain(`${U}.reason.ownAccount`);
    expect(document.querySelector("[data-users-detail] header")!.textContent).toContain(`${U}.badge.you`);
  });

  test("on a read-only host a tap on a greyed control says why and changes nothing", async () => {
    await show({ layout: "mobile", settings: { read_only: true } });
    tap("app");
    const reason = "database.tools.reason.readOnly";
    for (const selector of ["[data-users-grant-open]", "[data-users-add-role]", '[data-users-grant="SELECT"] [data-users-chip-remove]', "[data-users-revoke-object]"]) {
      appToast.mockClear();
      fireEvent.click(await found(selector));
      expect(appToast).toHaveBeenCalledWith("info", reason, { archive: false });
    }
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(db.dbUserStatements).not.toHaveBeenCalled();
  });

  test("Add to role picks the role from a sheet", async () => {
    await show({ layout: "mobile" });
    tap("app");
    fireEvent.click(await found("[data-users-add-role]"));
    const sheet = screen.getByRole("dialog", { name: `${U}.memberOf.add` });
    expect([...sheet.querySelectorAll("[data-users-role-target]")].map((b) => b.getAttribute("data-users-role-target"))).toEqual(["admin", "writers"]);
    fireEvent.click(sheet.querySelector('[data-users-role-target="writers"]')!);
    await statementsShown();
    statementsFor({ kind: "membership", id: id("app"), role: id("writers"), add: true });
  });

  test("Create opens full screen and confirms like on desktop", async () => {
    await show({ layout: "mobile" });
    fireEvent.click(document.querySelector("[data-users-create]")!);
    const screenForm = document.querySelector<HTMLElement>("[data-mobile-edit-screen]")!;
    expect(within(screenForm).getByRole("button", { name: `${U}.review` })).toHaveProperty("disabled", true);
    fireEvent.click(document.querySelector("[data-users-can-login]")!);
    type("data-users-name", "auditors");
    expect(document.querySelector("[data-users-password]")).toBeNull();
    fireEvent.click(document.querySelector("[data-mobile-submit]")!);
    await statementsShown();
    statementsFor({ kind: "create", name: "auditors", host: null, role: true, login: false, password: null, forLogin: null });
  });
});
