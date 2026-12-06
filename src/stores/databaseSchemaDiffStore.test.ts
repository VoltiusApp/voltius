// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { DbDiffEntry, DbSchemaDiff, DbSchemaDiffProgress } from "@/services/database";

const db = vi.hoisted(() => ({
  dbSchemaDiff: vi.fn(),
  dbSchemaDiffScript: vi.fn(async () => "ALTER TABLE orders ADD COLUMN note text;\n"),
  dbToolCancel: vi.fn(async () => {}),
  dbCancel: vi.fn(async () => {}),
  dbClose: vi.fn(async () => {}),
  dbSchema: vi.fn(async () => ({ schemas: [] })),
}));
vi.mock("@/services/database", () => db);
const files = vi.hoisted(() => ({ saveFileVia: vi.fn(), exportTextFile: vi.fn(async () => true) }));
vi.mock("@/services/saveFile", () => files);
const tabs = vi.hoisted(() => ({ revealSession: vi.fn() }));
vi.mock("@/services/tabActivation", () => tabs);

import { pickedOf, useDatabaseSchemaDiffStore } from "./databaseSchemaDiffStore";
import { activeTab, useDatabaseStore } from "./databaseStore";
import { disposeTool } from "./databaseTools";
import { held as heldCall } from "@/test/held";

const SID = "s1";
const OTHER = "s2";
const source = { sessionId: SID, database: null };
const target = { sessionId: OTHER, database: "crm_staging" };
const run = { source, target, sourceSchema: "public", targetSchema: null };

const entry = (kind: DbDiffEntry["kind"], table: string, statements = 1): DbDiffEntry => ({
  kind,
  object: { schema: "public", table, qualify: true },
  view: false,
  changes: [],
  notes: [],
  statements: Array.from({ length: statements }, (_, i) => ({ phase: "columns", rank: i, sql: `-- ${table}`, shared: false })),
});
const diff = (over: Partial<DbSchemaDiff> = {}): DbSchemaDiff => ({
  sourceEngine: "postgres",
  targetEngine: "postgres",
  entries: [entry("create", "invoices"), entry("alter", "orders"), entry("drop", "legacy"), entry("alter", "notes_only", 0)],
  sqlAvailable: true,
  reason: null,
  ...over,
});

let tabId = "";
const store = () => useDatabaseSchemaDiffStore.getState();
const current = () => store().diffs[tabId];
const tab = () => useDatabaseStore.getState().sessions[SID].tabs.find((t) => t.id === tabId)!;
const compare = () => store().compare(SID, tabId, null, run);
const compared = async (result = diff()) => {
  db.dbSchemaDiff.mockResolvedValueOnce(result);
  await compare();
};

beforeEach(() => {
  vi.clearAllMocks();
  db.dbSchemaDiff.mockReset();
  useDatabaseSchemaDiffStore.setState({ diffs: {} });
  useDatabaseStore.setState({ sessions: {} });
  useDatabaseStore.getState().ensure(SID, "postgres");
  useDatabaseStore.getState().ensure(OTHER, "postgres");
  useDatabaseStore.getState().openTool(SID, "schema-diff");
  tabId = activeTab(useDatabaseStore.getState().sessions[SID]).id;
});

describe("databaseSchemaDiffStore", () => {
  it("compares the two ends and schemas by its own run id, marking the tab running until it ends", async () => {
    const settle = heldCall<DbSchemaDiff>(db.dbSchemaDiff);
    const comparing = compare();
    await vi.waitFor(() => expect(db.dbSchemaDiff).toHaveBeenCalled());
    const args = db.dbSchemaDiff.mock.calls[0][0] as { runId: string; onProgress: (p: DbSchemaDiffProgress) => void };
    expect(args).toMatchObject({ source, target, sourceSchema: "public", targetSchema: null, runId: current().runId });
    expect(current().phase).toBe("running");
    settle.finish(diff());
    await comparing;
    expect(current()).toMatchObject({ phase: "done", summary: diff() });
  });

  it("ticks every difference with SQL but the drops", async () => {
    await compared();
    expect(pickedOf(current())).toEqual([0, 1]);
  });

  it("ticks a drop on request, never an entry without SQL", async () => {
    await compared();
    store().pick(tabId, [2, 3], true);
    expect(pickedOf(current())).toEqual([0, 1, 2]);
    store().pick(tabId, [0], false);
    expect(pickedOf(current())).toEqual([1, 2]);
  });

  it("ticks nothing when the engines differ", async () => {
    await compared(diff({ sqlAvailable: false, reason: { kind: "differentEngines", source: "mysql", target: "postgres" }, targetEngine: "postgres", sourceEngine: "mysql" }));
    expect(pickedOf(current())).toEqual([]);
    store().pick(tabId, [0, 1], true);
    expect(pickedOf(current())).toEqual([]);
    await store().saveSql(tabId, "crm.sql");
    expect(db.dbSchemaDiffScript).not.toHaveBeenCalled();
  });

  it("saves the script of the ticked entries, built by the backend", async () => {
    await compared();
    await store().saveSql(tabId, "crm-schema-diff.sql");
    expect(db.dbSchemaDiffScript).toHaveBeenCalledWith(diff(), [0, 1]);
    expect(files.exportTextFile).toHaveBeenCalledWith("crm-schema-diff.sql", "ALTER TABLE orders ADD COLUMN note text;\n");
  });

  it("opens the script in a new query tab on the target's session and database, and brings that session forward", async () => {
    await compared();
    await store().openSql(SID, tabId, target, "Align crm_staging");
    const other = useDatabaseStore.getState().sessions[OTHER];
    const opened = activeTab(other);
    expect(opened).toMatchObject({ name: "Align crm_staging", database: "crm_staging", tool: null });
    expect(opened.pendingDraft ?? opened.text).toBe("ALTER TABLE orders ADD COLUMN note text;\n");
    expect(tabs.revealSession).toHaveBeenCalledWith(OTHER);
    expect(activeTab(useDatabaseStore.getState().sessions[SID]).id).toBe(tabId);
  });

  it("a script on this server opens beside the tool without moving to another session", async () => {
    await compared();
    await store().openSql(SID, tabId, { sessionId: SID, database: "archive" }, "Align archive");
    expect(activeTab(useDatabaseStore.getState().sessions[SID])).toMatchObject({ name: "Align archive", database: "archive" });
    expect(tabs.revealSession).not.toHaveBeenCalled();
  });

  it("a second Open while the first builds the script opens one tab", async () => {
    await compared();
    const before = useDatabaseStore.getState().sessions[OTHER].tabs.length;
    await Promise.all([store().openSql(SID, tabId, target, "Align"), store().openSql(SID, tabId, target, "Align")]);
    expect(db.dbSchemaDiffScript).toHaveBeenCalledTimes(1);
    expect(useDatabaseStore.getState().sessions[OTHER].tabs).toHaveLength(before + 1);
  });

  it("a target whose tab was closed leaves the reason on the tool", async () => {
    await compared();
    useDatabaseStore.setState((s) => {
      const { [OTHER]: _, ...rest } = s.sessions;
      return { sessions: rest };
    });
    await store().openSql(SID, tabId, target, "Align");
    expect(current().actionError?.message).toBe("The target database's tab is closed: open it again, then retry");
  });

  it("a failed script stays on the tab as its error", async () => {
    await compared();
    db.dbSchemaDiffScript.mockRejectedValueOnce(new Error("bad diff"));
    await store().openSql(SID, tabId, target, "Align");
    expect(current().actionError?.message).toBe("bad diff");
  });

  it("changing a side drops the comparison and its ticks", async () => {
    await compared();
    store().pick(tabId, [2], true);
    store().swap(tabId);
    expect(current()).toMatchObject({ swapped: true, phase: "idle", summary: null, picked: null });
    store().setOther(tabId, { sessionId: SID, database: "archive" });
    expect(current()).toMatchObject({ other: { sessionId: SID, database: "archive" }, otherSchema: null });
  });

  it("waits while the other session runs a query of its own", async () => {
    useDatabaseStore.getState().setToolRunning(OTHER, activeTab(useDatabaseStore.getState().sessions[OTHER]).id, true);
    await compare();
    expect(db.dbSchemaDiff).not.toHaveBeenCalled();
  });

  it("closing the tab cancels a running comparison by its run id and forgets it", async () => {
    const settle = heldCall<DbSchemaDiff>(db.dbSchemaDiff);
    const comparing = compare();
    await vi.waitFor(() => expect(db.dbSchemaDiff).toHaveBeenCalled());
    const runId = current().runId;
    await disposeTool(tab());
    expect(db.dbToolCancel).toHaveBeenCalledWith(runId);
    expect(db.dbCancel).not.toHaveBeenCalled();
    settle.fail(new Error("cancelled"));
    await comparing;
    expect(current()).toBeUndefined();
  });
});
