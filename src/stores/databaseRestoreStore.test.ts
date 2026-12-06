// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { DbRestoreOptions, DbRestorePreview, DbRestoreProgress, DbRestoreSummary } from "@/services/database";
import type { DatabaseEngine } from "@/types";

const db = vi.hoisted(() => ({
  dbRestoreInspect: vi.fn(),
  dbRestore: vi.fn(),
  dbToolCancel: vi.fn(async () => {}),
  dbCancel: vi.fn(async () => {}),
  dbClose: vi.fn(async () => {}),
  dbSchema: vi.fn(async () => ({ schemas: [] })),
}));
vi.mock("@/services/database", () => db);
const files = vi.hoisted(() => ({ pickLocalFile: vi.fn(), release: vi.fn(async () => {}) }));
vi.mock("@/services/importFile", () => ({ pickLocalFile: files.pickLocalFile }));

import { useDatabaseRestoreStore } from "./databaseRestoreStore";
import { activeTab, closeGuard, useDatabaseStore } from "./databaseStore";
import { useSessionStore } from "./sessionStore";
import { disposeTool } from "./databaseTools";
import { held as heldCall } from "@/test/held";

interface RestoreArgs {
  sessionId: string; database: string | null; path: string; options: DbRestoreOptions; runId: string; onProgress: (p: DbRestoreProgress) => void;
}

const SID = "s1";
const preview: DbRestorePreview = { statements: 3, first: ["CREATE TABLE a (id int);", "INSERT INTO a VALUES (1);", "INSERT INTO a VALUES (2);"], managesTransactions: null, usesDatabase: null, drops: 0, dumpEngine: null, dumpDatabase: null, encoding: "UTF-8", size: 80 };
const summary: DbRestoreSummary = { done: 3, failed: 0, errors: [], elapsedMs: 20 };

let tabId = "";
const store = () => useDatabaseRestoreStore.getState();
const current = () => store().restores[tabId];
const tab = () => useDatabaseStore.getState().sessions[SID].tabs.find((t) => t.id === tabId)!;
const restoreArgs = (call = 0) => db.dbRestore.mock.calls[call][0] as RestoreArgs;
const picked = () => store().pick(SID, tabId);
const run = () => store().run(SID, tabId, "crm");
const held = () => heldCall<DbRestoreSummary>(db.dbRestore);
const open = (engine: DatabaseEngine) => {
  useDatabaseStore.setState({ sessions: {} });
  useDatabaseStore.getState().ensure(SID, engine);
  useDatabaseStore.getState().openTool(SID, "restore", { database: "crm" });
  tabId = activeTab(useDatabaseStore.getState().sessions[SID]).id;
};

beforeEach(() => {
  vi.clearAllMocks();
  db.dbRestore.mockReset();
  useDatabaseRestoreStore.setState({ restores: {} });
  useSessionStore.setState({ sessions: [{ id: SID, connectionId: "c1", connectionName: "crm", status: "connected", type: "database" }] });
  open("postgres");
  files.pickLocalFile.mockResolvedValue({ path: "/tmp/crm.sql", name: "crm.sql", release: files.release });
  db.dbRestoreInspect.mockResolvedValue(preview);
});

describe("databaseRestoreStore", () => {
  it("picks a .sql file and reads its statements", async () => {
    await picked();
    expect(files.pickLocalFile).toHaveBeenCalledWith({ extensions: ["sql"] }, expect.any(Function));
    expect(db.dbRestoreInspect).toHaveBeenCalledWith(SID, "/tmp/crm.sql");
    expect(current()).toMatchObject({ file: { path: "/tmp/crm.sql", name: "crm.sql" }, preview, phase: "idle" });
  });

  it("a file it can't read leaves the error and no preview", async () => {
    db.dbRestoreInspect.mockRejectedValueOnce(new Error("The file is larger than 200 MB"));
    await picked();
    expect(current()).toMatchObject({ preview: null, phase: "idle" });
    expect(current().error?.message).toBe("The file is larger than 200 MB");
  });

  it("runs with the chosen options, marks the tab running, and reloads the schema once done", async () => {
    await picked();
    store().setSettings(tabId, { stopOnError: false });
    const settle = held();
    const running = run();
    expect(restoreArgs()).toMatchObject({ sessionId: SID, database: "crm", path: "/tmp/crm.sql", options: { transaction: true, stopOnError: false } });
    expect(restoreArgs().runId).toBe(current().runId);
    expect(closeGuard(tab())).toBe("running");
    restoreArgs().onProgress({ done: 1, total: 3, errors: 0, bytes: 30, size: 80 });
    expect(current().progress?.done).toBe(1);
    settle.finish(summary);
    await running;
    expect(current()).toMatchObject({ phase: "done", summary });
    expect(closeGuard(tab())).toBeNull();
    expect(db.dbSchema).toHaveBeenCalledWith(SID, "crm");
  });

  it("a script that manages its own transactions runs outside one", async () => {
    db.dbRestoreInspect.mockResolvedValueOnce({ ...preview, managesTransactions: 2 });
    await picked();
    db.dbRestore.mockResolvedValueOnce(summary);
    await run();
    expect(restoreArgs().options.transaction).toBe(false);
  });

  it("an empty script doesn't run", async () => {
    db.dbRestoreInspect.mockResolvedValueOnce({ ...preview, statements: 0, first: [] });
    await picked();
    await run();
    expect(db.dbRestore).not.toHaveBeenCalled();
  });

  it("a failure rolled back on PostgreSQL leaves the schema alone", async () => {
    await picked();
    db.dbRestore.mockRejectedValueOnce(new Error("Statement 2 failed"));
    await run();
    expect(current().phase).toBe("failed");
    expect(db.dbSchema).not.toHaveBeenCalled();
  });

  it("a failure that kept earlier statements reloads the schema", async () => {
    await picked();
    store().setSettings(tabId, { transaction: false });
    db.dbRestore.mockRejectedValueOnce(new Error("Statement 2 failed"));
    await run();
    expect(db.dbSchema).toHaveBeenCalledWith(SID, "crm");
  });

  it("on MySQL a failure inside the transaction still reloads the schema: its structure changes committed", async () => {
    open("mysql");
    await picked();
    db.dbRestore.mockRejectedValueOnce(new Error("Statement 2 failed"));
    await run();
    expect(db.dbSchema).toHaveBeenCalledWith(SID, "crm");
  });

  it("cancel stops the restore by its run id, never the session's query", async () => {
    await picked();
    const settle = held();
    const running = run();
    await store().cancel(tabId);
    expect(db.dbToolCancel).toHaveBeenCalledWith(restoreArgs().runId);
    expect(db.dbCancel).not.toHaveBeenCalled();
    settle.fail(new Error("Restore cancelled; the transaction was rolled back"));
    await running;
    expect(current().phase).toBe("failed");
  });

  it("closing the tab goes through the restore's registered disposer", async () => {
    await picked();
    const settle = held();
    const running = run();
    const runId = current().runId;
    await disposeTool(tab());
    expect(db.dbToolCancel).toHaveBeenCalledWith(runId);
    expect(current()).toBeUndefined();
    settle.fail(new Error("cancelled"));
    await running;
    expect(files.release).toHaveBeenCalledTimes(1);
  });

  it("dispose cancels a running restore and releases its file once it ends", async () => {
    await picked();
    const settle = held();
    const running = run();
    await store().dispose(tabId);
    expect(db.dbToolCancel).toHaveBeenCalledTimes(1);
    expect(files.release).not.toHaveBeenCalled();
    settle.fail(new Error("cancelled"));
    await running;
    expect(files.release).toHaveBeenCalledTimes(1);
    expect(current()).toBeUndefined();
  });
});
