// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DbGrant, DbPrincipal, DbPrincipalChange, DbPrincipalId, DbPrincipalKind, DbUsersOverview } from "@/services/database";

const db = vi.hoisted(() => ({
  dbUsers: vi.fn(),
  dbUserGrants: vi.fn(),
  dbUserStatements: vi.fn(),
  dbUserChange: vi.fn(),
  dbToolCancel: vi.fn(async () => {}),
  dbCancel: vi.fn(async () => {}),
  dbClose: vi.fn(async () => {}),
  dbSchema: vi.fn(async () => ({ schemas: [] })),
}));
vi.mock("@/services/database", () => db);
vi.mock("@/services/appToast", () => ({ appToast: vi.fn() }));

import { useDatabaseUsersStore } from "./databaseUsersStore";
import { activeTab, hostDrafts, useDatabaseStore } from "./databaseStore";
import { disposeTool } from "./databaseTools";
import { useSessionStore } from "./sessionStore";
import { useDatabaseWorkbenchStore } from "./databaseWorkbenchStore";
import { held as heldCall } from "@/test/held";

const SID = "s1";

const id = (name: string): DbPrincipalId => ({ name, host: null });
const ref = (name: string, kind: DbPrincipalKind = "user") => ({ ...id(name), kind });
const key = (name: string, kind: DbPrincipalKind = "user") => `${kind}:${name}`;
const principal = (name: string): DbPrincipal => ({ id: id(name), kind: "user", canLogin: true, flags: [], memberOf: [], current: false, fixed: false });
const overview = (...who: string[]): DbUsersOverview => ({ principals: who.map(principal), grantable: [], notes: [] });
const table = (privilege: string): DbGrant => ({ object: { kind: "table", schema: "public", name: "t", detail: null }, privilege, state: "granted" });

let tabId = "";
const opened: string[] = [];
const store = () => useDatabaseUsersStore.getState();
const current = () => store().users[tabId];
const session = () => useDatabaseStore.getState().sessions[SID];
const tab = () => session().tabs.find((t) => t.id === tabId)!;
const saved = () => tab().tool?.users;
const grantsHeld = () => heldCall<DbGrant[]>(db.dbUserGrants);
const overviewHeld = () => heldCall<DbUsersOverview>(db.dbUsers);

const open = (database?: string | null) => {
  useDatabaseStore.getState().openTool(SID, "users", database === undefined ? undefined : { database });
  const opened_ = activeTab(session()).id;
  opened.push(opened_);
  return opened_;
};
const settle = () => new Promise<void>((resolve) => setTimeout(resolve, 0));
const watched = async () => {
  store().watch(SID, tabId);
  await vi.waitFor(() => expect(current()?.loading).toBe(false));
};

beforeEach(() => {
  vi.clearAllMocks();
  db.dbUsers.mockReset();
  db.dbUserGrants.mockReset();
  db.dbUserStatements.mockReset();
  db.dbUserChange.mockReset();
  db.dbUsers.mockResolvedValue(overview("ann", "bob"));
  db.dbUserGrants.mockImplementation(async (_s: string, _d: string | null, who: DbPrincipalId) => [table(`SELECT:${who.name}`)]);
  db.dbUserChange.mockResolvedValue(undefined);
  useDatabaseUsersStore.setState({ users: {} });
  useDatabaseWorkbenchStore.setState({ drafts: {} });
  useSessionStore.setState({ sessions: [{ id: SID, connectionId: "c1", connectionName: "db", status: "connected", type: "database" }], activeSessionId: SID });
  useDatabaseStore.setState({ sessions: {} });
  useDatabaseStore.getState().ensure(SID, "postgres");
  tabId = open();
});

afterEach(async () => {
  for (const tool of opened.splice(0)) await store().dispose(tool);
  useSessionStore.setState({ sessions: [], activeSessionId: null });
  await vi.waitFor(() => expect(session()).toBeUndefined());
});

describe("databaseUsersStore loading", () => {
  it("reads the overview once when watched, for the tab's database", async () => {
    await watched();
    store().watch(SID, tabId);
    expect(db.dbUsers).toHaveBeenCalledTimes(1);
    expect(db.dbUsers).toHaveBeenCalledWith(SID, null);
    expect(current().overview?.principals.map((p) => p.id.name)).toEqual(["ann", "bob"]);
    expect(current().error).toBeNull();
  });

  it("asks for the database the tab was opened on", async () => {
    const other = open("billing");
    store().watch(SID, other);
    await vi.waitFor(() => expect(db.dbUsers).toHaveBeenCalledWith(SID, "billing"));
  });

  it("ignores a tab that isn't a users tool", async () => {
    const query = useDatabaseStore.getState().addTab(SID);
    store().watch(SID, query);
    store().watch(SID, "gone");
    await settle();
    expect(db.dbUsers).not.toHaveBeenCalled();
    await store().select(query, id("ann"));
    await store().reload("gone");
    expect(db.dbUserGrants).not.toHaveBeenCalled();
  });

  it("shows the error and keeps the last overview when a reload fails", async () => {
    await watched();
    const first = current().overview;
    db.dbUsers.mockRejectedValueOnce(new Error("connection reset"));
    await store().reload(tabId);
    expect(current().overview).toBe(first);
    expect(current().error?.message).toBe("connection reset");
    expect(current().loading).toBe(false);
    await store().reload(tabId);
    expect(current().error).toBeNull();
  });

  it("restores a selection saved without a kind as the row of its name, and drops one the server no longer lists", async () => {
    useDatabaseStore.getState().setToolOptions(SID, tabId, { users: { selected: id("bob"), filter: "b" } });
    await watched();
    await vi.waitFor(() => expect(current().grants[key("bob")]).toEqual([table("SELECT:bob")]));
    expect(saved()?.selected).toEqual(ref("bob"));
    db.dbUsers.mockResolvedValueOnce(overview("ann"));
    await store().reload(tabId);
    expect(saved()).toEqual({ selected: null, filter: "b" });
  });

  it("an overview that settles after a newer one is ignored", async () => {
    const first = overviewHeld();
    store().watch(SID, tabId);
    const second = overviewHeld();
    const reloading = store().reload(tabId);
    second.finish(overview("new"));
    await reloading;
    first.finish(overview("old"));
    await settle();
    expect(current().overview?.principals.map((p) => p.id.name)).toEqual(["new"]);
  });
});

describe("databaseUsersStore selection", () => {
  it("loads a principal's grants once and serves the second visit from the cache", async () => {
    await watched();
    await store().select(tabId, id("ann"));
    expect(saved()?.selected).toEqual(ref("ann"));
    expect(current().grants[key("ann")]).toEqual([table("SELECT:ann")]);
    await store().select(tabId, id("bob"));
    await store().select(tabId, id("ann"));
    expect(db.dbUserGrants).toHaveBeenCalledTimes(2);
    expect(db.dbUserGrants).toHaveBeenNthCalledWith(1, SID, null, id("ann"), "user");
    expect(current().pending).toBeNull();
  });

  it("keeps a principal with host apart from one without", async () => {
    const at = (host: string): DbPrincipal => ({ ...principal("ann"), id: { name: "ann", host } });
    db.dbUsers.mockResolvedValue({ principals: [at("%"), at("localhost")], grantable: [], notes: [] });
    await watched();
    await store().select(tabId, { name: "ann", host: "%" });
    await store().select(tabId, { name: "ann", host: "localhost" });
    expect(Object.keys(current().grants)).toEqual([key("ann@%"), key("ann@localhost")]);
  });

  it("keeps a SQL Server login apart from a same-named role, in the selection, the grants and a drop", async () => {
    const role: DbPrincipal = { ...principal("rep"), kind: "role", canLogin: false };
    db.dbUsers.mockResolvedValue({ principals: [role, { ...principal("rep"), kind: "login" }], grantable: [], notes: [] });
    db.dbUserGrants.mockImplementation(async (_s: string, _d: string | null, who: DbPrincipalId, kind: DbPrincipalKind) => [table(`${kind}:${who.name}`)]);
    await watched();
    await store().select(tabId, ref("rep", "login"));
    expect(saved()?.selected).toEqual(ref("rep", "login"));
    await store().select(tabId, ref("rep", "role"));
    expect(db.dbUserGrants).toHaveBeenNthCalledWith(1, SID, null, id("rep"), "login");
    expect(db.dbUserGrants).toHaveBeenNthCalledWith(2, SID, null, id("rep"), "role");
    expect(current().grants[key("rep", "login")]).toEqual([table("login:rep")]);
    expect(current().grants[key("rep", "role")]).toEqual([table("role:rep")]);
    db.dbUsers.mockResolvedValue({ principals: [role], grantable: [], notes: [] });
    await store().apply(tabId, { kind: "drop", id: id("rep"), principal: "login" });
    expect(saved()?.selected).toEqual(ref("rep", "role"));
    expect(current().grants[key("rep", "login")]).toBeUndefined();
    expect(current().grants[key("rep", "role")]).toEqual([table("role:rep")]);
  });

  it("ignores a response for a previous selection but caches it for later", async () => {
    await watched();
    const slow = grantsHeld();
    const first = store().select(tabId, id("ann"));
    expect(current().pending).toBe(key("ann"));
    await store().select(tabId, id("bob"));
    expect(current().pending).toBeNull();
    slow.finish([table("SELECT:late")]);
    await first;
    expect(saved()?.selected).toEqual(ref("bob"));
    expect(current().pending).toBeNull();
    expect(current().grants[key("bob")]).toEqual([table("SELECT:bob")]);
    expect(current().grants[key("ann")]).toEqual([table("SELECT:late")]);
  });

  it("a stale response doesn't clear the pending read of the newer selection", async () => {
    await watched();
    const slow = grantsHeld();
    const first = store().select(tabId, id("ann"));
    const newer = grantsHeld();
    const second = store().select(tabId, id("bob"));
    slow.finish([table("a")]);
    await first;
    expect(current().pending).toBe(key("bob"));
    newer.finish([table("b")]);
    await second;
    expect(current().pending).toBeNull();
  });

  it("a failed read for a selection that was left shows no error", async () => {
    await watched();
    const slow = grantsHeld();
    const first = store().select(tabId, id("ann"));
    await store().select(tabId, id("bob"));
    slow.fail(new Error("permission denied"));
    await first;
    expect(current().grantsError).toBeNull();
    expect(current().error).toBeNull();
  });

  it("selecting nothing clears the selection", async () => {
    await watched();
    await store().select(tabId, id("ann"));
    await store().select(tabId, null);
    expect(saved()?.selected).toBeNull();
  });

  it("keeps a grants error apart from the overview's, for its principal, until it is read again", async () => {
    await watched();
    db.dbUserGrants.mockRejectedValueOnce(new Error("permission denied"));
    await store().select(tabId, id("ann"));
    expect(current().grantsError).toEqual({ key: key("ann"), error: new Error("permission denied") });
    expect(current().error).toBeNull();
    expect(current().overview).not.toBeNull();
    expect(current().pending).toBeNull();
    await store().select(tabId, id("ann"));
    expect(current().grantsError).toBeNull();
    expect(current().grants[key("ann")]).toEqual([table("SELECT:ann")]);
  });

  it("keeps the selection and the filter on the tab, so they are saved with it", async () => {
    await watched();
    await store().select(tabId, id("bob"));
    store().setFilter(tabId, "bo");
    const prefs = { selected: ref("bob"), filter: "bo" };
    expect(tab().tool).toEqual({ kind: "users", table: null, schema: null, users: prefs });
    expect(hostDrafts(session()).tabs.find((t) => t.id === tabId)?.tool?.users).toEqual(prefs);
  });
});

describe("databaseUsersStore changes", () => {
  const grant = { kind: "grant" as const, id: id("ann"), object: table("x").object, privileges: ["SELECT"], grantOption: false };

  it("previews the statements for the tab's database", async () => {
    await watched();
    db.dbUserStatements.mockResolvedValueOnce(["GRANT SELECT ON TABLE \"public\".\"t\" TO \"ann\""]);
    await expect(store().statements(tabId, grant)).resolves.toEqual(["GRANT SELECT ON TABLE \"public\".\"t\" TO \"ann\""]);
    expect(db.dbUserStatements).toHaveBeenCalledWith(SID, null, grant);
  });

  it("rejects a preview the server refuses with an Error", async () => {
    await watched();
    db.dbUserStatements.mockRejectedValueOnce("Choose at least one privilege");
    await expect(store().statements(tabId, grant)).rejects.toThrow("Choose at least one privilege");
  });

  it("reloads the overview and the selected principal's grants after a change", async () => {
    await watched();
    await store().select(tabId, id("ann"));
    db.dbUsers.mockResolvedValueOnce(overview("ann", "bob", "cy"));
    db.dbUserGrants.mockResolvedValueOnce([table("SELECT:after")]);
    await expect(store().apply(tabId, grant)).resolves.toBe("done");
    expect(db.dbUserChange).toHaveBeenCalledWith(SID, null, grant);
    expect(current().overview?.principals).toHaveLength(3);
    expect(current().grants[key("ann")]).toEqual([table("SELECT:after")]);
  });

  it("drops only the changed principal's cached grants", async () => {
    await watched();
    await store().select(tabId, id("bob"));
    await store().select(tabId, id("ann"));
    await store().apply(tabId, { ...grant, id: id("bob") });
    expect(current().grants[key("ann")]).toEqual([table("SELECT:ann")]);
    expect(current().grants[key("bob")]).toBeUndefined();
    expect(db.dbUserGrants).toHaveBeenCalledTimes(2);
  });

  it("creates a principal, which has no id yet, and reads the overview again", async () => {
    await watched();
    await store().select(tabId, id("ann"));
    db.dbUsers.mockResolvedValueOnce(overview("ann", "bob", "cy"));
    const create: DbPrincipalChange = { kind: "create", name: "cy", host: null, role: false, login: true, password: "pw", forLogin: null };
    await store().apply(tabId, create);
    expect(db.dbUserChange).toHaveBeenCalledWith(SID, null, create);
    expect(current().overview?.principals.map((p) => p.id.name)).toEqual(["ann", "bob", "cy"]);
    expect(saved()?.selected).toEqual(ref("cy"));
    expect(current().grants[key("cy")]).toEqual([table("SELECT:cy")]);
    expect(current().grants[key("ann")]).toEqual([table("SELECT:ann")]);
    expect(current().error).toBeNull();
  });

  it("says a revoke the server ran without removing the grant was kept", async () => {
    await watched();
    await store().select(tabId, id("ann"));
    const revoke: DbPrincipalChange = { kind: "revoke", id: id("ann"), principal: "user", object: table("x").object, privileges: ["SELECT:ann"] };
    await expect(store().apply(tabId, revoke)).resolves.toBe("kept");
    db.dbUserGrants.mockResolvedValueOnce([]);
    await expect(store().apply(tabId, revoke)).resolves.toBe("done");
  });

  it("clears the selection when its principal is dropped", async () => {
    await watched();
    await store().select(tabId, id("ann"));
    db.dbUsers.mockResolvedValueOnce(overview("bob"));
    await store().apply(tabId, { kind: "drop", id: id("ann"), principal: "user" });
    expect(saved()?.selected).toBeNull();
    expect(current().grants[key("ann")]).toBeUndefined();
    expect(db.dbUserGrants).toHaveBeenCalledTimes(1);
  });

  it("rejects with an Error and keeps the last overview and grants when the change fails", async () => {
    await watched();
    await store().select(tabId, id("ann"));
    const before = current();
    db.dbUserChange.mockRejectedValueOnce("role \"ann\" owns objects");
    await expect(store().apply(tabId, { kind: "drop", id: id("ann"), principal: "user" })).rejects.toThrow("role \"ann\" owns objects");
    expect(current().overview).toBe(before.overview);
    expect(current().grants).toBe(before.grants);
    expect(saved()?.selected).toEqual(ref("ann"));
    expect(db.dbUsers).toHaveBeenCalledTimes(1);
  });

  it("a grants read that started before a change can't put its old answer back", async () => {
    await watched();
    const slow = grantsHeld();
    const reading = store().select(tabId, id("ann"));
    await store().apply(tabId, grant);
    slow.finish([table("before")]);
    await reading;
    expect(current().grants[key("ann")]).toEqual([table("SELECT:ann")]);
  });

  it("reload forgets every cached principal", async () => {
    await watched();
    await store().select(tabId, id("bob"));
    await store().select(tabId, id("ann"));
    await store().reload(tabId);
    expect(Object.keys(current().grants)).toEqual([key("ann")]);
  });
});

describe("databaseUsersStore disposal", () => {
  it("drops the tab's state when the tool's disposer runs, and a late answer doesn't bring it back", async () => {
    const late = overviewHeld();
    store().watch(SID, tabId);
    await disposeTool(tab());
    expect(current()).toBeUndefined();
    late.finish(overview("ann"));
    await settle();
    expect(current()).toBeUndefined();
  });

  it("refuses a preview or a change for a tab that is gone", async () => {
    await watched();
    await store().dispose(tabId);
    await expect(store().statements(tabId, { kind: "drop", id: id("ann"), principal: "user" })).rejects.toThrow();
    await expect(store().apply(tabId, { kind: "drop", id: id("ann"), principal: "user" })).rejects.toThrow();
    expect(db.dbUserChange).not.toHaveBeenCalled();
  });

  it("drops the state when the tab closes", async () => {
    await watched();
    await useDatabaseStore.getState().closeTab(SID, tabId);
    expect(current()).toBeUndefined();
  });
});
