// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { DbColumnNode, DbCsvPreview, DbImportProgress, DbImportSummary } from "@/services/database";

const db = vi.hoisted(() => ({
  dbImportInspect: vi.fn(),
  dbImportTable: vi.fn(),
  dbToolCancel: vi.fn(async () => {}),
  dbCancel: vi.fn(async () => {}),
  dbClose: vi.fn(async () => {}),
  dbSchema: vi.fn(async () => ({ schemas: [] })),
  dbWriteEffects: vi.fn(),
}));
vi.mock("@/services/database", () => db);
const files = vi.hoisted(() => ({ pickImportFile: vi.fn(), release: vi.fn(async () => {}) }));
vi.mock("@/services/importFile", () => ({ pickImportFile: files.pickImportFile }));

import { BackendError } from "@/services/backendErrors";
import { effectsKey, useDatabaseImportStore } from "./databaseImportStore";
import { activeTab, isRunning, useDatabaseStore } from "./databaseStore";
import { useSessionStore } from "./sessionStore";
import { held as heldCall } from "@/test/held";

interface ImportArgs {
  sessionId: string;
  database: string | null;
  request: unknown;
  path: string;
  runId: string;
  onProgress: (progress: DbImportProgress) => void;
}

const SID = "s1";
const ORDERS = { schema: "public", table: "orders" };
const ORDERS_KEY = "public.orders";
const column = (name: string, type_name: string): DbColumnNode =>
  ({ name, type_name, nullable: true, primary_key: false, generated: false, comparable: true });
const targets = [column("id", "int4"), column("name", "text")];
const preview: DbCsvPreview = { columns: ["id", "name"], rows: [["1", "a"]], delimiter: "comma", encoding: "UTF-8", size: 10 };
const summary: DbImportSummary = { rows: 1, replaced: null, elapsedMs: 12 };

let tabId = "";
const store = () => useDatabaseImportStore.getState();
const current = () => store().imports[tabId];
const tab = () => activeTab(useDatabaseStore.getState().sessions[SID]);
const importArgs = (call = 0) => db.dbImportTable.mock.calls[call][0] as ImportArgs;

const held = () => heldCall<DbImportSummary>(db.dbImportTable);

beforeEach(async () => {
  vi.clearAllMocks();
  db.dbImportTable.mockReset();
  useDatabaseImportStore.setState({ imports: {} });
  useSessionStore.setState({ sessions: [] });
  useDatabaseStore.setState({ sessions: {} });
  useDatabaseStore.getState().ensure(SID, "postgres");
  tabId = tab().id;
  store().setTargets(tabId, ORDERS_KEY, targets);
  files.pickImportFile.mockResolvedValue({ path: "/tmp/orders.csv", name: "orders.csv", release: files.release });
  db.dbImportInspect.mockResolvedValue(preview);
});

const picked = () => store().pick(tabId);
const both = [{ source: 0, target: "id" }, { source: 1, target: "name" }];

describe("databaseImportStore", () => {
  it("pick stores the file, its preview and an automatic mapping", async () => {
    await picked();
    expect(db.dbImportInspect).toHaveBeenCalledWith("/tmp/orders.csv", { delimiter: "auto", header: true, null: "empty" });
    expect(current()).toMatchObject({
      file: { path: "/tmp/orders.csv", name: "orders.csv" },
      preview,
      mapping: [{ source: 0, target: "id" }, { source: 1, target: "name" }],
      phase: "idle",
    });
  });

  it("a cancelled pick changes nothing", async () => {
    files.pickImportFile.mockResolvedValueOnce(null);
    await picked();
    expect(current().file).toBeNull();
    expect(db.dbImportInspect).not.toHaveBeenCalled();
  });

  it("shows the file being staged, holds changes meanwhile, and reads it once staged", async () => {
    await picked();
    let staged: (file: unknown) => void = () => {};
    files.pickImportFile.mockImplementationOnce((onStaging: () => void) => new Promise((resolve) => {
      onStaging();
      staged = resolve;
    }));
    const picking = picked();
    expect(current().phase).toBe("staging");
    store().setReplace(tabId, true);
    await picked();
    expect(current().replace).toBe(false);
    expect(files.pickImportFile).toHaveBeenCalledTimes(2);
    staged({ path: "/tmp/people.csv", name: "people.csv", release: files.release });
    await picking;
    expect(current()).toMatchObject({ phase: "idle", file: { path: "/tmp/people.csv", name: "people.csv" } });
    expect(db.dbImportInspect).toHaveBeenLastCalledWith("/tmp/people.csv", expect.anything());
  });

  it("a staging that fails leaves the import idle with its error", async () => {
    files.pickImportFile.mockImplementationOnce(async (onStaging: () => void) => {
      onStaging();
      throw new Error("copy failed");
    });
    await picked();
    expect(current()).toMatchObject({ phase: "idle", file: null });
    expect(current().error?.message).toBe("copy failed");
  });

  it("a failed staging reads the kept file again with the format changed while its read was in flight", async () => {
    await picked();
    let stale: (p: DbCsvPreview) => void = () => {};
    db.dbImportInspect.mockImplementationOnce(() => new Promise((resolve) => { stale = resolve; }));
    const changing = store().setFormat(tabId, { delimiter: "semicolon" });
    db.dbImportInspect.mockResolvedValueOnce({ ...preview, columns: ["a"], delimiter: "semicolon" });
    files.pickImportFile.mockImplementationOnce(async (onStaging: () => void) => {
      onStaging();
      throw new Error("copy failed");
    });
    await picked();
    expect(db.dbImportInspect).toHaveBeenLastCalledWith("/tmp/orders.csv", { delimiter: "semicolon", header: true, null: "empty" });
    expect(current()).toMatchObject({ phase: "idle", file: { path: "/tmp/orders.csv" }, preview: { columns: ["a"] }, mapping: [] });
    expect(current().error?.message).toBe("copy failed");
    stale(preview);
    await changing;
    expect(current().preview?.columns).toEqual(["a"]);
  });

  it("picking another file releases the one before", async () => {
    await picked();
    await picked();
    expect(files.release).toHaveBeenCalledTimes(1);
  });

  it("setFormat reads the file again and keeps a manual mapping while its columns stay the same", async () => {
    await picked();
    store().setTarget(tabId, 1, null);
    await store().setFormat(tabId, { null: "null_word" });
    expect(db.dbImportInspect).toHaveBeenLastCalledWith("/tmp/orders.csv", { delimiter: "auto", header: true, null: "null_word" });
    expect(current().mapping).toEqual([{ source: 0, target: "id" }]);
  });

  it("setFormat maps afresh when the file's columns change", async () => {
    await picked();
    store().setTarget(tabId, 1, null);
    db.dbImportInspect.mockResolvedValueOnce({ ...preview, columns: ["Column 1", "Column 2"] });
    await store().setFormat(tabId, { header: false });
    expect(db.dbImportInspect).toHaveBeenLastCalledWith("/tmp/orders.csv", { delimiter: "auto", header: false, null: "empty" });
    expect(current().mapping).toEqual(both);
  });

  it("maps against the target columns known once the file is read, not when it was picked", async () => {
    store().setTargets(tabId, null, []);
    let choose: (file: unknown) => void = () => {};
    files.pickImportFile.mockImplementationOnce(() => new Promise((resolve) => { choose = resolve; }));
    const picking = picked();
    store().setTargets(tabId, ORDERS_KEY, targets);
    choose({ path: "/tmp/orders.csv", name: "orders.csv", release: files.release });
    await picking;
    expect(current()).toMatchObject({ mapping: both, mappedFor: ORDERS_KEY });
  });

  it("keeps a manual mapping for the same table and maps afresh for another one", async () => {
    await picked();
    store().setTarget(tabId, 1, null);
    store().setTargets(tabId, ORDERS_KEY, [...targets]);
    expect(current().mapping).toEqual([{ source: 0, target: "id" }]);
    store().setTargets(tabId, "public.people", [column("name", "text")]);
    expect(current()).toMatchObject({ mapping: [{ source: 1, target: "name" }], mappedFor: "public.people" });
  });

  it("run sends the mapping, marks the tab running meanwhile and ends done", async () => {
    await picked();
    store().setTarget(tabId, 1, null);
    store().setReplace(tabId, true);
    const settle = held();
    const running = store().run(SID, tabId, ORDERS, null);
    const args = importArgs();
    expect(args).toMatchObject({
      sessionId: SID,
      database: null,
      path: "/tmp/orders.csv",
      request: { table: { ...ORDERS, qualify: true }, columns: [{ source: 0, target: "id" }], replace: true },
    });
    expect(args.runId).toBe(current().runId);
    expect(current().phase).toBe("running");
    expect(isRunning(tab())).toBe(true);
    args.onProgress({ rows: 5, bytes: 4, size: 10 });
    expect(current().progress).toEqual({ rows: 5, bytes: 4, size: 10 });
    settle.finish(summary);
    await running;
    expect(current()).toMatchObject({ phase: "done", summary, error: null });
    expect(isRunning(tab())).toBe(false);
  });

  it("a failed import ends failed with its error and the tab no longer running", async () => {
    await picked();
    db.dbImportTable.mockRejectedValueOnce(new Error("lines 1–500: bad value"));
    await store().run(SID, tabId, ORDERS, null);
    expect(current().phase).toBe("failed");
    expect(current().error?.message).toBe("lines 1–500: bad value");
    expect(isRunning(tab())).toBe(false);
  });

  it("an import whose connection closed moves the host to its reconnect overlay", async () => {
    useSessionStore.setState({ sessions: [{ id: SID, connectionId: "c1", connectionName: "db", status: "connected", type: "database" }] });
    await picked();
    db.dbImportTable.mockRejectedValueOnce(new BackendError("db-closed", "session closed"));
    await store().run(SID, tabId, ORDERS, null);
    expect(current().phase).toBe("failed");
    expect(useSessionStore.getState().sessions[0]).toMatchObject({ status: "error", errorCode: "db-closed" });
    // Removing a database session closes its workspace on a later tick; let it land here, not in the next test.
    useSessionStore.setState({ sessions: [] });
    await vi.waitFor(() => expect(useDatabaseStore.getState().sessions[SID]).toBeUndefined());
  });

  it("every run has its own import id", async () => {
    await picked();
    db.dbImportTable.mockResolvedValue(summary);
    await store().run(SID, tabId, ORDERS, null);
    await store().run(SID, tabId, ORDERS, null);
    expect(importArgs(0).runId).not.toBe(importArgs(1).runId);
  });

  it("cancel stops the import by its id, never the session's query", async () => {
    await picked();
    const settle = held();
    const running = store().run(SID, tabId, ORDERS, null);
    const id = current().runId;
    await store().cancel(tabId);
    expect(db.dbToolCancel).toHaveBeenCalledWith(id);
    expect(db.dbCancel).not.toHaveBeenCalled();
    settle.fail(new Error("cancelled"));
    await running;
    expect(current().phase).toBe("failed");
  });

  it("changes wait while the import runs", async () => {
    await picked();
    const settle = held();
    const running = store().run(SID, tabId, ORDERS, null);
    store().setReplace(tabId, true);
    store().setTarget(tabId, 0, null);
    expect(current()).toMatchObject({ replace: false, mapping: [{ source: 0, target: "id" }, { source: 1, target: "name" }] });
    settle.finish(summary);
    await running;
  });

  it("dispose releases the picked file once and forgets the import", async () => {
    await picked();
    await store().dispose(tabId);
    await store().dispose(tabId);
    expect(files.release).toHaveBeenCalledTimes(1);
    expect(current()).toBeUndefined();
  });

  it("dispose cancels a running import and releases the file once it ends", async () => {
    await picked();
    const settle = held();
    const running = store().run(SID, tabId, ORDERS, null);
    await store().dispose(tabId);
    expect(db.dbToolCancel).toHaveBeenCalledTimes(1);
    expect(files.release).not.toHaveBeenCalled();
    settle.fail(new Error("cancelled"));
    await running;
    expect(files.release).toHaveBeenCalledTimes(1);
    expect(current()).toBeUndefined();
  });

  it("looks up once per table what writing to it reaches, and takes nothing when it can't", async () => {
    const effects = { cascades: ["public.lines"], noRollback: null };
    db.dbWriteEffects.mockResolvedValueOnce(effects);
    await store().loadEffects(SID, tabId, null, ORDERS);
    await store().loadEffects(SID, tabId, null, ORDERS);
    expect(db.dbWriteEffects).toHaveBeenCalledTimes(1);
    expect(db.dbWriteEffects).toHaveBeenCalledWith(SID, null, { ...ORDERS, qualify: true });
    expect(current().effects).toEqual({ key: effectsKey(null, ORDERS), effects });
    db.dbWriteEffects.mockRejectedValueOnce(new Error("connection lost"));
    await store().loadEffects(SID, tabId, "crm", ORDERS);
    expect(current().effects).toEqual({ key: effectsKey("crm", ORDERS), effects: { cascades: [], noRollback: null } });
  });
});
