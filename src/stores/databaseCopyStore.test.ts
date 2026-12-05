// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { DbCopyPlan, DbCopyProgress, DbCopyRequest, DbCopySummary } from "@/services/database";

const db = vi.hoisted(() => ({
  dbCopyPlan: vi.fn(),
  dbCopyTable: vi.fn(),
  dbToolCancel: vi.fn(async () => {}),
  dbCancel: vi.fn(async () => {}),
  dbClose: vi.fn(async () => {}),
  dbSchema: vi.fn(async () => ({ schemas: [] })),
  dbTableRows: vi.fn(async () => ({ columns: [], rows: [], more: false, after: null })),
  dbTableCount: vi.fn(async () => 3),
  dbDescribeTable: vi.fn(async () => { throw new Error("not described here"); }),
}));
vi.mock("@/services/database", () => db);
const tabs = vi.hoisted(() => ({ revealSession: vi.fn() }));
vi.mock("@/services/tabActivation", () => tabs);

import { useDatabaseCopyStore, type CopyRun } from "./databaseCopyStore";
import { activeTab, useDatabaseStore } from "./databaseStore";
import { disposeTool } from "./databaseTools";
import { useSessionStore } from "./sessionStore";
import { held } from "@/test/held";

interface CopyArgs { runId: string; request: DbCopyRequest; onProgress: (progress: DbCopyProgress) => void }

const SID = "s1";
const OTHER = "s2";
const run = (mode: DbCopyRequest["mode"] = "create"): CopyRun => ({
  source: { sessionId: SID, database: null },
  target: { sessionId: OTHER, database: "crm_staging" },
  request: { source: { schema: "public", table: "orders", qualify: true }, target: { schema: "public", table: "orders", qualify: true }, mode },
});
const plan: DbCopyPlan = { mode: "create", targetExists: false, create: "CREATE TABLE orders ()", columns: [], skipped: [], notes: [], refused: null };
const summary: DbCopySummary = { rows: 3, mode: "create", replaced: null, elapsedMs: 2 };

let tabId = "";
const store = () => useDatabaseCopyStore.getState();
const current = () => store().copies[tabId];
const tab = () => useDatabaseStore.getState().sessions[SID].tabs.find((t) => t.id === tabId)!;
const copyArgs = (call = 0) => db.dbCopyTable.mock.calls[call][0] as CopyArgs;

beforeEach(() => {
  vi.clearAllMocks();
  db.dbCopyPlan.mockReset();
  db.dbCopyTable.mockReset();
  useDatabaseCopyStore.setState({ copies: {} });
  useSessionStore.setState({
    sessions: [SID, OTHER].map((id) => ({ id, connectionId: `c-${id}`, connectionName: id, status: "connected" as const, type: "database" as const })),
    activeSessionId: SID,
  });
  useDatabaseStore.setState({ sessions: {} });
  useDatabaseStore.getState().ensure(SID, "postgres");
  useDatabaseStore.getState().ensure(OTHER, "postgres");
  useDatabaseStore.getState().openTool(SID, "copy-table", { table: { schema: "public", table: "orders" } });
  tabId = activeTab(useDatabaseStore.getState().sessions[SID]).id;
});

describe("databaseCopyStore", () => {
  it("keeps only the plan of the latest inputs", async () => {
    const first = held<DbCopyPlan>(db.dbCopyPlan);
    const asking = store().preview(tabId, run(null));
    db.dbCopyPlan.mockResolvedValueOnce({ ...plan, mode: "append", targetExists: true });
    await store().preview(tabId, run("append"));
    first.finish(plan);
    await asking;
    expect(current().preview).toMatchObject({ key: JSON.stringify(run("append")), plan: { mode: "append" }, error: null });
  });

  it("a changed target, table or name lets the plan pick the mode again", () => {
    store().setMode(tabId, "replace");
    expect(current().mode).toBe("replace");
    store().setOther(tabId, { sessionId: OTHER, database: null });
    expect(current().mode).toBeNull();
    store().setMode(tabId, "append");
    store().setTargetName(tabId, "orders_copy");
    expect(current()).toMatchObject({ mode: null, targetName: "orders_copy" });
    store().setMode(tabId, "append");
    store().pickTable(SID, tabId, { schema: "public", table: "invoices" });
    expect(current().mode).toBeNull();
    expect(tab().tool?.table).toEqual({ schema: "public", table: "invoices" });
  });

  it("shows the read at once, the write against what was read once the throttle lets it through, and plans again once done", async () => {
    vi.useFakeTimers();
    try {
      let report: (progress: DbCopyProgress) => void = () => {};
      let finish: (value: DbCopySummary) => void = () => {};
      db.dbCopyTable.mockImplementationOnce((args: CopyArgs) => {
        report = args.onProgress;
        return new Promise<DbCopySummary>((resolve) => { finish = resolve; });
      });
      const copying = store().copy(SID, tabId, null, run());
      expect(copyArgs()).toMatchObject({ source: run().source, target: run().target, request: run().request });
      report({ side: "source", waiting: false, phase: "read", rows: 3, bytes: 300 });
      expect(current().progress).toMatchObject({ phase: "read", rows: 3 });
      report({ side: "target", waiting: false, phase: "write", rows: 1, bytes: 100 });
      expect(current().progress).toMatchObject({ phase: "read" });
      await vi.advanceTimersByTimeAsync(100);
      expect(current().progress).toMatchObject({ phase: "write", rows: 1, read: { rows: 3, bytes: 300 } });
      finish(summary);
      await copying;
      expect(current()).toMatchObject({ phase: "done", summary, preview: null, mode: null });
      expect(db.dbSchema).toHaveBeenCalledWith(OTHER, "crm_staging");
    } finally {
      vi.useRealTimers();
    }
  });

  it("Plan again drops a failed plan, so the view asks once more", async () => {
    db.dbCopyPlan.mockRejectedValueOnce(new Error("permission denied"));
    await store().preview(tabId, run(null));
    expect(current().preview?.error?.message).toBe("permission denied");
    store().planAgain(tabId);
    expect(current().preview).toBeNull();
  });

  it("closing the tab cancels a running copy by its run id", async () => {
    const settle = held<DbCopySummary>(db.dbCopyTable);
    const copying = store().copy(SID, tabId, null, run());
    await vi.waitFor(() => expect(db.dbCopyTable).toHaveBeenCalled());
    const runId = current().runId;
    await disposeTool(tab());
    expect(db.dbToolCancel).toHaveBeenCalledWith(runId);
    expect(db.dbCancel).not.toHaveBeenCalled();
    expect(store().copies[tabId]).toBeUndefined();
    settle.fail(new Error("cancelled"));
    await copying;
    expect(store().copies[tabId]).toBeUndefined();
  });

  it("opens the copied table on the target's session and database", async () => {
    db.dbCopyTable.mockResolvedValueOnce(summary);
    await store().copy(SID, tabId, null, run());
    await store().openTarget(SID, tabId);
    const opened = activeTab(useDatabaseStore.getState().sessions[OTHER]);
    expect(opened).toMatchObject({ table: { schema: "public", table: "orders" }, database: "crm_staging" });
    expect(tabs.revealSession).toHaveBeenCalledWith(OTHER);
  });
});
