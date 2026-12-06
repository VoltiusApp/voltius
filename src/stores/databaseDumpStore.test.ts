// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { DbDumpProgress, DbDumpRequest, DbDumpSummary } from "@/services/database";

const db = vi.hoisted(() => ({
  dbDump: vi.fn(),
  dbToolCancel: vi.fn(async () => {}),
  dbCancel: vi.fn(async () => {}),
  dbClose: vi.fn(async () => {}),
  dbSchema: vi.fn(async () => ({ schemas: [] })),
}));
vi.mock("@/services/database", () => db);
const files = vi.hoisted(() => ({
  saveFileVia: vi.fn(async (_name: string, write: (path: string) => Promise<unknown>) => (await write("/tmp/crm.sql")) !== false),
  exportTextFile: vi.fn(),
}));
vi.mock("@/services/saveFile", () => files);

import { useDatabaseDumpStore } from "./databaseDumpStore";
import { activeTab, closeGuard, useDatabaseStore } from "./databaseStore";
import { disposeTool } from "./databaseTools";
import { held as heldCall } from "@/test/held";

interface DumpArgs { sessionId: string; database: string | null; request: DbDumpRequest; path: string; runId: string; onProgress: (p: DbDumpProgress) => void }

const SID = "s1";
const request: DbDumpRequest = {
  objects: [{ table: { schema: "public", table: "orders", qualify: true }, view: false }],
  structure: true,
  data: true,
  dropExisting: false,
};
const summary: DbDumpSummary = { objects: 1, rows: 3, bytes: 120, elapsedMs: 40 };

let tabId = "";
const store = () => useDatabaseDumpStore.getState();
const current = () => store().dumps[tabId];
const tab = () => useDatabaseStore.getState().sessions[SID].tabs.find((t) => t.id === tabId)!;
const dumpArgs = (call = 0) => db.dbDump.mock.calls[call][0] as DumpArgs;
const held = () => heldCall<DbDumpSummary>(db.dbDump);
const save = () => store().save(SID, tabId, "crm", request, "crm-2026-12-04.sql");

beforeEach(() => {
  vi.clearAllMocks();
  db.dbDump.mockReset();
  useDatabaseDumpStore.setState({ dumps: {} });
  useDatabaseStore.setState({ sessions: {} });
  useDatabaseStore.getState().ensure(SID, "postgres");
  useDatabaseStore.getState().openTool(SID, "dump");
  tabId = activeTab(useDatabaseStore.getState().sessions[SID]).id;
});

describe("databaseDumpStore", () => {
  it("dumps to the path the save asks for, marking the tab running until it ends done", async () => {
    const settle = held();
    const saving = save();
    await vi.waitFor(() => expect(db.dbDump).toHaveBeenCalled());
    expect(files.saveFileVia).toHaveBeenCalledWith("crm-2026-12-04.sql", expect.any(Function));
    expect(dumpArgs()).toMatchObject({ sessionId: SID, database: "crm", request, path: "/tmp/crm.sql", runId: current().runId });
    expect(current().phase).toBe("running");
    expect(closeGuard(tab())).toBe("running");
    dumpArgs().onProgress({ objectsDone: 0, objects: 1, rows: 2, current: "public.orders" });
    expect(current().progress?.rows).toBe(2);
    settle.finish(summary);
    await saving;
    expect(current()).toMatchObject({ phase: "done", summary, error: null });
    expect(closeGuard(tab())).toBeNull();
  });

  it("a second Save while the save dialog is open opens no other dialog", async () => {
    let choose: (path: string | null) => void = () => {};
    files.saveFileVia.mockImplementationOnce(async (_name: string, write: (path: string) => Promise<unknown>) => {
      const path = await new Promise<string | null>((resolve) => { choose = resolve; });
      return path !== null && (await write(path)) !== false;
    });
    const first = save();
    await save();
    expect(files.saveFileVia).toHaveBeenCalledTimes(1);
    choose(null);
    await first;
    expect(db.dbDump).not.toHaveBeenCalled();
    db.dbDump.mockResolvedValue(summary);
    await save();
    expect(files.saveFileVia).toHaveBeenCalledTimes(2);
  });

  it("progress reported after the run ends never lands", async () => {
    const settle = held();
    const saving = save();
    await vi.waitFor(() => expect(db.dbDump).toHaveBeenCalled());
    dumpArgs().onProgress({ objectsDone: 0, objects: 1, rows: 1, current: "public.orders" });
    dumpArgs().onProgress({ objectsDone: 0, objects: 1, rows: 2, current: "public.orders" });
    settle.finish(summary);
    await saving;
    dumpArgs().onProgress({ objectsDone: 1, objects: 1, rows: 9, current: null });
    await new Promise((resolve) => setTimeout(resolve, 150));
    expect(current().progress?.rows).toBe(1);
  });

  it("progress lands at most every 100 ms, the latest one last", async () => {
    const settle = held();
    const saving = save();
    await vi.waitFor(() => expect(db.dbDump).toHaveBeenCalled());
    const progress = (rows: number) => dumpArgs().onProgress({ objectsDone: 0, objects: 1, rows, current: "public.orders" });
    progress(1);
    progress(2);
    progress(3);
    expect(current().progress?.rows).toBe(1);
    await vi.waitFor(() => expect(current().progress?.rows).toBe(3));
    settle.finish(summary);
    await saving;
  });

  it("a tab closed while the save dialog is open dumps nothing", async () => {
    let choose: () => void = () => {};
    files.saveFileVia.mockImplementationOnce((_name: string, write: (path: string) => Promise<unknown>) => new Promise<boolean>((resolve) => {
      choose = () => void write("/tmp/crm.sql").then((ok) => resolve(ok !== false));
    }));
    const saving = save();
    await disposeTool(tab());
    choose();
    await saving;
    expect(db.dbDump).not.toHaveBeenCalled();
    expect(current()).toBeUndefined();
  });

  it("a failed dump ends failed and tells the save nothing was written", async () => {
    db.dbDump.mockRejectedValueOnce(new Error("permission denied for table orders"));
    await save();
    expect(current().phase).toBe("failed");
    expect(current().error?.message).toBe("permission denied for table orders");
    expect(await files.saveFileVia.mock.results[0].value).toBe(false);
  });

  it("every dump has its own run id", async () => {
    db.dbDump.mockResolvedValue(summary);
    await save();
    await save();
    expect(dumpArgs(0).runId).not.toBe(dumpArgs(1).runId);
  });

  it("cancel stops the dump by its run id, never the session's query", async () => {
    const settle = held();
    const saving = save();
    await vi.waitFor(() => expect(db.dbDump).toHaveBeenCalled());
    await store().cancel(tabId);
    expect(db.dbToolCancel).toHaveBeenCalledWith(dumpArgs().runId);
    expect(db.dbCancel).not.toHaveBeenCalled();
    settle.fail(new Error("Dump cancelled"));
    await saving;
    expect(current().phase).toBe("failed");
  });

  it("changes wait while the dump runs", async () => {
    const settle = held();
    const saving = save();
    await vi.waitFor(() => expect(db.dbDump).toHaveBeenCalled());
    store().setOptions(tabId, { data: false });
    store().choose(tabId, []);
    expect(current()).toMatchObject({ data: true, choice: null });
    settle.finish(summary);
    await saving;
  });

  it("closing the tab cancels a running dump through its disposer and forgets it", async () => {
    const settle = held();
    const saving = save();
    await vi.waitFor(() => expect(db.dbDump).toHaveBeenCalled());
    const runId = current().runId;
    await disposeTool(tab());
    expect(db.dbToolCancel).toHaveBeenCalledWith(runId);
    expect(current()).toBeUndefined();
    settle.fail(new Error("Dump cancelled"));
    await saving;
    expect(current()).toBeUndefined();
  });
});
