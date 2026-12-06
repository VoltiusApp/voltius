// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { DbSchemaSnapshot, DbSnapshotProgress } from "@/services/database";

const db = vi.hoisted(() => ({
  dbSchemaSnapshot: vi.fn(),
  dbToolCancel: vi.fn(async () => {}),
  dbCancel: vi.fn(async () => {}),
  dbClose: vi.fn(async () => {}),
  dbSchema: vi.fn(async () => ({ schemas: [] })),
}));
vi.mock("@/services/database", () => db);

import { erId } from "@/lib/database/erLayout";
import { shopSnapshot as snapshot } from "@/lib/database/erTestFixtures";
import { held } from "@/test/held";
import { useDatabaseErStore } from "./databaseErStore";
import { activeTab, useDatabaseStore } from "./databaseStore";
import { disposeTool } from "./databaseTools";

const SID = "s1";

const id = (name: string) => erId("public", name);

let tabId = "";
const store = () => useDatabaseErStore.getState();
const current = () => store().diagrams[tabId];
const open = (focus: string | null = null) => {
  useDatabaseStore.getState().openTool(SID, "er-diagram", { table: focus ? { schema: "public", table: focus } : null });
  tabId = activeTab(useDatabaseStore.getState().sessions[SID]).id;
};
const loaded = async () => {
  db.dbSchemaSnapshot.mockResolvedValueOnce(snapshot());
  await store().load(SID, tabId, null, "public");
};

beforeEach(() => {
  vi.clearAllMocks();
  db.dbSchemaSnapshot.mockReset();
  useDatabaseErStore.setState({ diagrams: {} });
  useDatabaseStore.setState({ sessions: {} });
  useDatabaseStore.getState().ensure(SID, "postgres");
});

describe("databaseErStore", () => {
  it("reads the schema once by its own run id and picks every table, views left out", async () => {
    open();
    const settle = held<DbSchemaSnapshot>(db.dbSchemaSnapshot);
    const loading = store().load(SID, tabId, null, "public");
    await vi.waitFor(() => expect(db.dbSchemaSnapshot).toHaveBeenCalledTimes(1));
    const args = db.dbSchemaSnapshot.mock.calls[0][0] as { runId: string; onProgress: (p: DbSnapshotProgress) => void };
    expect(args).toMatchObject({ sessionId: SID, database: null, schema: "public", runId: current().runId });
    expect(current()).toMatchObject({ phase: "running", schema: "public", selected: null });
    args.onProgress({ objectsDone: 2, objects: 5, current: "orders" });
    expect(current().progress).toEqual({ objectsDone: 2, objects: 5, current: "orders" });
    settle.finish(snapshot());
    await loading;
    expect(db.dbSchemaSnapshot).toHaveBeenCalledTimes(1);
    expect(current()).toMatchObject({ phase: "done", summary: snapshot(), hidden: 0 });
    expect(current().selected).toEqual([id("customers"), id("orders"), id("invoices"), id("notes")]);
  });

  it("opened from a table, picks that table and its direct neighbours", async () => {
    open("orders");
    await loaded();
    expect(current().selected).toEqual([id("customers"), id("orders"), id("invoices")]);
    expect(current().hidden).toBe(1);
  });

  it("falls back to the default picks when the focus table is not in the schema read", async () => {
    open("ghost");
    await loaded();
    expect(current().selected).toHaveLength(4);
  });

  it("asks the backend to stop its run on cancel", async () => {
    open();
    held<DbSchemaSnapshot>(db.dbSchemaSnapshot);
    void store().load(SID, tabId, null, "public");
    await vi.waitFor(() => expect(current().phase).toBe("running"));
    const { runId } = current();
    await store().cancel(tabId);
    expect(db.dbToolCancel).toHaveBeenCalledWith(runId);
  });

  it("picks by hand, all, none or the tables with relations, counting the hidden ones", async () => {
    open();
    await loaded();
    store().selectNone(tabId);
    expect(current()).toMatchObject({ selected: [], hidden: 4 });
    store().select(tabId, [id("notes"), id("orders")], true);
    expect(current()).toMatchObject({ selected: [id("orders"), id("notes")], hidden: 2 });
    store().select(tabId, [id("notes")], false);
    expect(current().selected).toEqual([id("orders")]);
    store().selectRelated(tabId);
    expect(current().selected).toEqual([id("customers"), id("orders"), id("invoices")]);
    store().selectAll(tabId);
    expect(current().hidden).toBe(0);
  });

  it("narrows to some tables and widens back to the earlier picks", async () => {
    open("orders");
    await loaded();
    const before = current().selected;
    store().narrow(tabId, [id("notes")]);
    expect(current()).toMatchObject({ selected: [id("notes")], hidden: 3, narrowed: before });
    store().widen(tabId);
    expect(current()).toMatchObject({ selected: before, narrowed: null });
  });

  it("keeps the earlier picks across a refresh of the same schema", async () => {
    open("orders");
    await loaded();
    const before = current().selected;
    store().narrow(tabId, [id("notes")]);
    await loaded();
    expect(current()).toMatchObject({ selected: [id("notes")], narrowed: before });
  });

  it("forgets the earlier picks once the picks change by hand", async () => {
    open("orders");
    await loaded();
    store().narrow(tabId, [id("notes")]);
    store().select(tabId, [id("orders")], true);
    expect(current()).toMatchObject({ selected: [id("orders"), id("notes")], narrowed: null });
    store().narrow(tabId, [id("notes")]);
    store().selectAll(tabId);
    expect(current().narrowed).toBeNull();
  });

  it("keeps the picks on a refresh of the same schema, starts over on another", async () => {
    open();
    await loaded();
    store().selectNone(tabId);
    store().select(tabId, [id("notes")], true);
    await loaded();
    expect(current().selected).toEqual([id("notes")]);
    db.dbSchemaSnapshot.mockResolvedValueOnce(snapshot());
    await store().setSchema(SID, tabId, null, "audit");
    expect(db.dbSchemaSnapshot).toHaveBeenLastCalledWith(expect.objectContaining({ schema: "audit" }));
    expect(current().selected).toHaveLength(4);
  });

  it("drops the old schema's picks when a switch fails, so a retry starts from the defaults", async () => {
    open();
    await loaded();
    store().selectNone(tabId);
    db.dbSchemaSnapshot.mockRejectedValueOnce(new Error("permission denied"));
    await store().setSchema(SID, tabId, null, "audit");
    expect(current()).toMatchObject({ phase: "failed", schema: "audit", selected: null });
    db.dbSchemaSnapshot.mockResolvedValueOnce(snapshot());
    await store().load(SID, tabId, null, "audit");
    expect(current().selected).toHaveLength(4);
  });

  it("keeps Keys only across loads and drops its state with the tab", async () => {
    open();
    store().setKeysOnly(tabId, true);
    await loaded();
    expect(current().keysOnly).toBe(true);
    await disposeTool({ id: tabId, tool: { kind: "er-diagram", table: null, schema: null } });
    expect(current()).toBeUndefined();
  });
});
