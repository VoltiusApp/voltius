// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { DbDesignOutcome, DbDesignPlan, DbTableDetails } from "@/services/database";

const db = vi.hoisted(() => ({
  dbDesignPlan: vi.fn(),
  dbDesignApply: vi.fn(),
  dbDescribeTable: vi.fn(),
  dbToolCancel: vi.fn(async () => {}),
  dbCancel: vi.fn(async () => {}),
  dbClose: vi.fn(async () => {}),
  dbSchema: vi.fn(async () => ({ schemas: [] })),
}));
vi.mock("@/services/database", () => db);

import { column } from "@/lib/database/erTestFixtures";
import { addColumn, toDesign, type TableDraft } from "@/lib/database/designModel";
import { held } from "@/test/held";
import { designDirty, useDatabaseDesignStore } from "./databaseDesignStore";
import { activeTab, closeGuard, isRunning, useDatabaseStore } from "./databaseStore";
import { disposeTool } from "./databaseTools";
import { useDatabaseWorkbenchStore } from "./databaseWorkbenchStore";
import { useSessionStore } from "./sessionStore";

const SID = "s1";
const ORDERS = { schema: "public", table: "orders" };

const details = (...names: string[]): DbTableDetails => ({
  columns: names.map((name, i) => column(name, { primary_key: i === 0 })),
  indexes: [],
  constraints: [],
  comment: null,
  ddl: `CREATE TABLE orders (${names.join(", ")})`,
});
const plan = (statements: string[]): DbDesignPlan =>
  ({ statements, script: statements, renames: [], changes: [], notes: [], alsoChanges: [], transactional: true, rebuild: false, blocked: null });

const store = () => useDatabaseDesignStore.getState();
const workspace = () => useDatabaseStore.getState();
const tabOf = (id: string) => workspace().sessions[SID].tabs.find((t) => t.id === id)!;
let tabId = "";
const tab = () => tabOf(tabId);
const current = () => store().designs[tabId];
const names = (draft: TableDraft | undefined) => draft?.columns.map((c) => c.name);

/** Reviews `edit` of the open table, then applies it with `outcome`, the details read after being `after`. */
async function applied(id: string, edit: (draft: TableDraft) => TableDraft, statements: string[], outcome: DbDesignOutcome, after: DbTableDetails) {
  store().change(id, edit);
  db.dbDesignPlan.mockResolvedValueOnce(plan(statements));
  await store().review(SID, id);
  db.dbDesignApply.mockResolvedValueOnce(outcome);
  db.dbDescribeTable.mockResolvedValueOnce(after);
  db.dbSchema.mockClear();
  await store().apply(SID, id);
}

beforeEach(async () => {
  vi.clearAllMocks();
  for (const mock of [db.dbDesignPlan, db.dbDesignApply, db.dbDescribeTable]) mock.mockReset();
  db.dbDescribeTable.mockResolvedValue(details("id", "total"));
  useDatabaseWorkbenchStore.setState({ drafts: {}, history: [], objects: {} });
  useDatabaseDesignStore.setState({ designs: {} });
  useDatabaseStore.setState({ sessions: {} });
  useSessionStore.setState({ sessions: [{ id: SID, connectionId: "c1", connectionName: "db", status: "connected", type: "database" }] });
  workspace().ensure(SID, "postgres");
  await workspace().openTable(SID, ORDERS, "structure");
  tabId = activeTab(workspace().sessions[SID]).id;
});

describe("databaseDesignStore", () => {
  it("edit then discard restores no draft", () => {
    store().edit(SID, tabId);
    expect(current()?.draft).toMatchObject({ name: "orders", originalName: "orders" });
    expect(designDirty(tabId)).toBe(false);
    expect(closeGuard(tab())).toBeNull();
    store().change(tabId, (d) => addColumn(d, { name: "note", typeName: "text" }));
    expect(designDirty(tabId)).toBe(true);
    expect(closeGuard(tab())).toBe("design");
    store().discard(tabId);
    expect(current()).toBeUndefined();
    expect(closeGuard(tab())).toBeNull();
  });

  it("a change after the review drops the plan, so what applies is always what was reviewed", async () => {
    store().edit(SID, tabId);
    store().change(tabId, (d) => addColumn(d, { name: "note", typeName: "text" }));
    db.dbDesignPlan.mockResolvedValueOnce(plan(["ALTER TABLE orders ADD COLUMN note text"]));
    await store().review(SID, tabId);
    expect(current()).toMatchObject({ planning: false, plan: plan(["ALTER TABLE orders ADD COLUMN note text"]) });
    store().change(tabId, (d) => ({ ...d, comment: "Orders" }));
    expect(current()?.plan).toBeNull();
    await store().apply(SID, tabId);
    expect(db.dbDesignApply).not.toHaveBeenCalled();
  });

  it("apply success reloads details and leaves edit mode", async () => {
    store().edit(SID, tabId);
    const statements = ["ALTER TABLE orders ADD COLUMN note text"];
    const edit = (d: TableDraft) => addColumn(d, { name: "note", typeName: "text" });
    const sent = toDesign(edit(current()!.draft));
    await applied(tabId, edit, statements, { done: 1, error: null, remaining: [] }, details("id", "total", "note"));
    const [sessionId, database, design, ran, runId] = db.dbDesignApply.mock.calls[0];
    expect([sessionId, database, design, ran]).toEqual([SID, null, sent, statements]);
    expect(typeof runId).toBe("string");
    expect(current()).toBeUndefined();
    expect(db.dbSchema).toHaveBeenCalledWith(SID, null);
    expect(db.dbDescribeTable).toHaveBeenLastCalledWith(SID, null, ORDERS);
    expect(tab()).toMatchObject({ table: ORDERS, view: "structure", tool: null, name: "orders" });
    expect(tab().details?.columns.map((c) => c.name)).toEqual(["id", "total", "note"]);
    expect(isRunning(tab())).toBe(false);
  });

  it("apply partial failure keeps outcome with remaining statements and reloads details", async () => {
    store().edit(SID, tabId);
    const statements = ["ALTER TABLE orders ADD COLUMN a int", "ALTER TABLE orders ADD COLUMN b int"];
    const outcome = { done: 1, error: "Duplicate column name 'b'", remaining: [statements[1]] };
    const edit = (d: TableDraft) => addColumn(addColumn(d, { name: "a", typeName: "int" }), { name: "b", typeName: "int" });
    await applied(tabId, edit, statements, outcome, details("id", "total", "a"));
    expect(current()).toMatchObject({ outcome, ran: [statements[0]], plan: null, applying: false, applyError: null });
    expect(names(current()?.draft)).toEqual(["id", "total", "a"]);
    expect(designDirty(tabId)).toBe(false);
    expect(tab().details?.columns.map((c) => c.name)).toEqual(["id", "total", "a"]);
    store().closeReview(tabId);
    expect(current()).toMatchObject({ outcome: null, ran: [] });
  });

  it("a run that stopped before its first statement keeps the draft and changes nothing else", async () => {
    store().edit(SID, tabId);
    const statements = ["ALTER TABLE orders ADD COLUMN a int"];
    const outcome = { done: 0, error: "Lock wait timeout exceeded", remaining: statements };
    await applied(tabId, (d) => addColumn(d, { name: "a", typeName: "int" }), statements, outcome, details("id", "total"));
    expect(current()).toMatchObject({ outcome, plan: null });
    expect(names(current()?.draft)).toEqual(["id", "total", "a"]);
    expect(db.dbSchema).not.toHaveBeenCalled();
  });

  it("a run that failed right after MySQL's session setting counts as nothing ran", async () => {
    store().edit(SID, tabId);
    const statements = ["SET FOREIGN_KEY_CHECKS=0", "ALTER TABLE orders ADD COLUMN a int", "SET FOREIGN_KEY_CHECKS=1"];
    const outcome = { done: 1, error: "Lock wait timeout exceeded", remaining: statements.slice(1) };
    await applied(tabId, (d) => addColumn(d, { name: "a", typeName: "int" }), statements, outcome, details("id", "total"));
    expect(current()).toMatchObject({ outcome, plan: null, ran: [] });
    expect(names(current()?.draft)).toEqual(["id", "total", "a"]);
    expect(db.dbSchema).not.toHaveBeenCalled();
  });

  it("new table tab becomes the table's tab after apply", async () => {
    workspace().openTool(SID, "new-table", { schema: "public" });
    const id = activeTab(workspace().sessions[SID]).id;
    expect(tabOf(id)).toMatchObject({ name: "New table", table: null, tool: { kind: "new-table", table: null, schema: "public" } });
    store().create(id, "postgres", "public");
    expect(designDirty(id)).toBe(false);
    expect(closeGuard(tabOf(id))).toBeNull();
    store().change(id, (d) => ({ ...d, name: "invoices" }));
    expect(designDirty(id)).toBe(true);
    await applied(id, (d) => ({ ...d, name: "invoices" }), ["CREATE TABLE public.invoices (id bigint)"], { done: 1, error: null, remaining: [] }, details("id"));
    expect(db.dbDesignPlan).toHaveBeenCalledWith(SID, null, expect.objectContaining({ original: null, table: { schema: "public", table: "invoices", qualify: true } }));
    expect(store().designs[id]).toBeUndefined();
    expect(tabOf(id)).toMatchObject({ tool: null, table: { schema: "public", table: "invoices" }, view: "structure", name: "invoices" });
    expect(db.dbDescribeTable).toHaveBeenLastCalledWith(SID, null, { schema: "public", table: "invoices" });
    expect(tabOf(id).details?.columns.map((c) => c.name)).toEqual(["id"]);
  });

  it("a renamed table re-points its tab", async () => {
    store().edit(SID, tabId);
    await applied(tabId, (d) => ({ ...d, name: "purchases" }), ["ALTER TABLE orders RENAME TO purchases"], { done: 1, error: null, remaining: [] }, details("id", "total"));
    expect(tab()).toMatchObject({ table: { schema: "public", table: "purchases" }, name: "purchases" });
    expect(db.dbDescribeTable).toHaveBeenLastCalledWith(SID, null, { schema: "public", table: "purchases" });
  });

  it("cancel stops the apply by its run id, and closing the tab drops the design", async () => {
    store().edit(SID, tabId);
    store().change(tabId, (d) => addColumn(d, { name: "note", typeName: "text" }));
    db.dbDesignPlan.mockResolvedValueOnce(plan(["ALTER TABLE orders ADD COLUMN note text"]));
    await store().review(SID, tabId);
    const settle = held<DbDesignOutcome>(db.dbDesignApply);
    const applying = store().apply(SID, tabId);
    await vi.waitFor(() => expect(current()?.applying).toBe(true));
    expect(closeGuard(tab())).toBe("running");
    store().discard(tabId);
    expect(current()).toBeDefined();
    await store().cancel(tabId);
    expect(db.dbToolCancel).toHaveBeenCalledWith(current()?.runId);
    expect(db.dbCancel).not.toHaveBeenCalled();
    settle.fail(new Error("cancelled"));
    await applying;
    expect(current()).toMatchObject({ applying: false, applyError: new Error("cancelled") });
    await disposeTool(tab());
    expect(current()).toBeUndefined();
  });
});
