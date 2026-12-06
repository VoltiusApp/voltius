// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { DbDataDiffRequest, DbDataDiffSummary } from "@/services/database";

const db = vi.hoisted(() => ({
  dbDataDiff: vi.fn(),
  dbToolCancel: vi.fn(async () => {}),
  dbCancel: vi.fn(async () => {}),
  dbClose: vi.fn(async () => {}),
  dbSchema: vi.fn(async () => ({ schemas: [] })),
  dbDiffScriptPath: vi.fn(async (runId: string) => `/cache/voltius-diff/${runId}/data-diff.sql`),
  dbDiffScriptClear: vi.fn(async (_runId: string) => {}),
}));
vi.mock("@/services/database", () => db);
const fs = vi.hoisted(() => ({
  fsCopy: vi.fn(async () => {}),
  fsReadFile: vi.fn(async () => ({ content: "DELETE FROM orders WHERE id = 3;\n", size: 33 })),
}));
vi.mock("@/services/sftp", async (original) => ({ ...(await original<typeof import("@/services/sftp")>()), ...fs }));
const files = vi.hoisted(() => ({
  saveFileVia: vi.fn(async (_name: string, write: (path: string) => Promise<unknown>) => (await write("/home/me/align.sql")) !== false),
  exportTextFile: vi.fn(),
}));
vi.mock("@/services/saveFile", () => files);
const tabs = vi.hoisted(() => ({ revealSession: vi.fn() }));
vi.mock("@/services/tabActivation", () => tabs);

import { useDatabaseDataDiffStore } from "./databaseDataDiffStore";
import { activeTab, useDatabaseStore } from "./databaseStore";
import { disposeTool } from "./databaseTools";
import { useSessionStore } from "./sessionStore";
import { BackendError } from "@/services/backendErrors";
import { held as heldCall } from "@/test/held";

interface DiffArgs { path: string | null; runId: string; request: DbDataDiffRequest }

const SID = "s1";
const OTHER = "s2";
const source = { sessionId: SID, database: null };
const target = { sessionId: OTHER, database: "crm_staging" };
const request: DbDataDiffRequest = {
  source: { schema: "public", table: "orders", qualify: true },
  target: { schema: "public", table: "orders", qualify: true },
  columns: null,
  skipDeletes: false,
};
const summary = (over: Partial<DbDataDiffSummary> = {}): DbDataDiffSummary => ({
  key: ["id"], columns: ["id", "total"], skippedColumns: [], generatedColumns: [], notUpdatableColumns: [], unmatchedColumns: [],
  compared: 10, inserts: 1, updates: 1, deletes: 1, sample: [],
  sqlAvailable: true, reason: null, scriptBytes: 33, scriptTooLarge: false, cascades: [], deletesSkipped: false, elapsedMs: 5,
  ...over,
});

let tabId = "";
const store = () => useDatabaseDataDiffStore.getState();
const current = () => store().diffs[tabId];
const tab = () => useDatabaseStore.getState().sessions[SID].tabs.find((t) => t.id === tabId)!;
const diffArgs = (call = 0) => db.dbDataDiff.mock.calls[call][0] as DiffArgs;
const compare = () => store().compare(SID, tabId, null, { source, target, request });
const compared = async (result = summary()) => {
  db.dbDataDiff.mockResolvedValueOnce(result);
  await compare();
};

beforeEach(() => {
  vi.clearAllMocks();
  db.dbDataDiff.mockReset();
  useDatabaseDataDiffStore.setState({ diffs: {} });
  useDatabaseStore.setState({ sessions: {} });
  useDatabaseStore.getState().ensure(SID, "postgres");
  useDatabaseStore.getState().ensure(OTHER, "postgres");
  useDatabaseStore.getState().openTool(SID, "data-diff", { table: { schema: "public", table: "orders" } });
  tabId = activeTab(useDatabaseStore.getState().sessions[SID]).id;
});

const cleared = () => db.dbDiffScriptClear.mock.calls.map(([runId]) => runId);

describe("databaseDataDiffStore", () => {
  it("writes the alignment SQL into its run's directory of the swept scratch area while comparing", async () => {
    await compared();
    expect(db.dbDiffScriptPath).toHaveBeenCalledWith(diffArgs().runId);
    expect(diffArgs()).toMatchObject({ source, target, request, path: `/cache/voltius-diff/${diffArgs().runId}/data-diff.sql` });
    expect(current()).toMatchObject({ phase: "done", summary: summary() });
  });

  it("always asks for the SQL and saves nothing when the comparison wrote none", async () => {
    db.dbDataDiff.mockResolvedValueOnce(summary({ sqlAvailable: false, scriptBytes: null }));
    await compare();
    expect(diffArgs().path).toBe(`/cache/voltius-diff/${diffArgs().runId}/data-diff.sql`);
    await store().saveSql(tabId, "orders.sql");
    await store().openSql(SID, tabId, target, "Align");
    expect(files.saveFileVia).not.toHaveBeenCalled();
    expect(fs.fsReadFile).not.toHaveBeenCalled();
  });

  it("a closed connection marks the tab's session only when the failing side is on it", async () => {
    const original = useSessionStore.getState().markError;
    const markError = vi.fn();
    useSessionStore.setState({ markError });
    try {
      db.dbDataDiff.mockRejectedValueOnce(new BackendError("db-closed", "closed", { side: "target" }));
      await compare();
      expect(current()).toMatchObject({ phase: "failed", error: { message: "closed" } });
      expect(markError).not.toHaveBeenCalled();
      db.dbDataDiff.mockRejectedValueOnce(new BackendError("db-closed", "closed", { side: "source" }));
      await compare();
      expect(markError).toHaveBeenCalledWith(SID, expect.any(String), "db-closed");
    } finally {
      useSessionStore.setState({ markError: original });
    }
  });

  it("skipping deletes is asked of the comparison, and changing it drops the last result", async () => {
    await compared();
    store().setSkipDeletes(tabId, true);
    expect(current()).toMatchObject({ skipDeletes: true, summary: null });
    await vi.waitFor(() => expect(cleared()).toEqual([diffArgs().runId]));
  });

  it("saves a copy of the written SQL where the user picks", async () => {
    await compared();
    await store().saveSql(tabId, "crm_staging-orders-data-diff.sql");
    expect(files.saveFileVia).toHaveBeenCalledWith("crm_staging-orders-data-diff.sql", expect.any(Function));
    expect(fs.fsCopy).toHaveBeenCalledWith(diffArgs().path, "/home/me/align.sql", expect.any(String));
  });

  it("opens the SQL as a query on the target's session and database", async () => {
    await compared();
    await store().openSql(SID, tabId, target, "Align crm_staging");
    expect(fs.fsReadFile).toHaveBeenCalledWith(diffArgs().path, 1024 * 1024);
    const opened = activeTab(useDatabaseStore.getState().sessions[OTHER]);
    expect(opened).toMatchObject({ name: "Align crm_staging", database: "crm_staging" });
    expect(opened.pendingDraft ?? opened.text).toBe("DELETE FROM orders WHERE id = 3;\n");
    expect(tabs.revealSession).toHaveBeenCalledWith(OTHER);
  });

  it("a second Open while the first reads the file opens one tab", async () => {
    await compared();
    const before = useDatabaseStore.getState().sessions[OTHER].tabs.length;
    await Promise.all([store().openSql(SID, tabId, target, "Align"), store().openSql(SID, tabId, target, "Align")]);
    expect(fs.fsReadFile).toHaveBeenCalledTimes(1);
    expect(useDatabaseStore.getState().sessions[OTHER].tabs).toHaveLength(before + 1);
  });

  it("a target whose tab was closed leaves the reason on the tool", async () => {
    await compared();
    await store().openSql(SID, tabId, { sessionId: "gone", database: null }, "Align");
    expect(current().actionError?.message).toBe("The target database's tab is closed: open it again, then retry");
  });

  it("never opens SQL over 1 MB as a query", async () => {
    await compared(summary({ scriptBytes: 2 * 1024 * 1024 }));
    await store().openSql(SID, tabId, target, "Align");
    expect(fs.fsReadFile).not.toHaveBeenCalled();
  });

  it("a comparison that fails leaves no SQL behind", async () => {
    db.dbDataDiff.mockRejectedValueOnce(new Error("permission denied"));
    await compare();
    expect(current().phase).toBe("failed");
    await vi.waitFor(() => expect(cleared()).toEqual([diffArgs().runId]));
  });

  it("a new comparison, a side change or a table change removes the last run's SQL", async () => {
    await compared();
    await compared();
    await vi.waitFor(() => expect(cleared()).toEqual([diffArgs(0).runId]));
    store().swap(tabId);
    expect(current()).toMatchObject({ swapped: true, summary: null });
    await vi.waitFor(() => expect(cleared()).toContain(diffArgs(1).runId));
    await compared();
    store().pickTable(SID, tabId, { schema: "public", table: "invoices" });
    await vi.waitFor(() => expect(cleared()).toContain(diffArgs(2).runId));
    expect(tab().tool?.table).toEqual({ schema: "public", table: "invoices" });
  });

  it("a Compare while the SQL is being saved waits, and a side change removes the file only once the copy ends", async () => {
    await compared();
    let copied = () => {};
    fs.fsCopy.mockImplementationOnce(() => new Promise<void>((resolve) => { copied = resolve; }));
    const saving = store().saveSql(tabId, "orders.sql");
    await vi.waitFor(() => expect(fs.fsCopy).toHaveBeenCalled());
    await compare();
    expect(db.dbDataDiff).toHaveBeenCalledTimes(1);
    store().swap(tabId);
    await Promise.resolve();
    expect(db.dbDiffScriptClear).not.toHaveBeenCalled();
    copied();
    await saving;
    await vi.waitFor(() => expect(cleared()).toEqual([diffArgs().runId]));
  });

  it("closing the tab cancels a running comparison by its run id, then removes its SQL", async () => {
    const settle = heldCall<DbDataDiffSummary>(db.dbDataDiff);
    const comparing = compare();
    await vi.waitFor(() => expect(db.dbDataDiff).toHaveBeenCalled());
    const runId = current().runId;
    await disposeTool(tab());
    expect(db.dbToolCancel).toHaveBeenCalledWith(runId);
    expect(db.dbCancel).not.toHaveBeenCalled();
    settle.finish(summary());
    await comparing;
    expect(current()).toBeUndefined();
    await vi.waitFor(() => expect(cleared()).toEqual([runId]));
  });
});
