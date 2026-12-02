// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { DbEvent } from "@/services/database";
import type { TerminalSession } from "@/types";

const db = vi.hoisted(() => ({
  dbExecute: vi.fn(),
  dbSplit: vi.fn(),
  dbSchema: vi.fn(),
  dbCancel: vi.fn(async () => {}),
  dbClose: vi.fn(async () => {}),
}));
vi.mock("@/services/database", () => db);

import { useDatabaseStore } from "./databaseStore";
import { useSessionStore } from "./sessionStore";

const ID = "s1";
const store = () => useDatabaseStore.getState();
const state = () => store().sessions[ID];
const tab = (status: TerminalSession["status"]) =>
  useSessionStore.setState({ sessions: [{ id: ID, connectionId: "c1", connectionName: "db", status, type: "database" }] });

const selectOne = (value: number): DbEvent[] => [
  { kind: "begin_result", columns: [{ name: "n", type_name: "int4" }] },
  { kind: "rows", rows: [[{ t: "int", v: value }]] },
  { kind: "done", summary: { rows_affected: null, truncated: false, elapsed_ms: 3 } },
];
const updated = { rows_affected: 2, truncated: false, elapsed_ms: 1 };
const update: DbEvent[] = [{ kind: "done", summary: updated }];

function scripted(outcomes: Record<string, DbEvent[] | Error>) {
  db.dbExecute.mockImplementation(async (_id: string, sql: string, _limit: number, onEvent: (e: DbEvent) => void) => {
    const outcome = outcomes[sql];
    if (outcome instanceof Error) throw outcome;
    outcome.forEach(onEvent);
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  useDatabaseStore.setState({ sessions: {} });
  tab("connected");
  store().ensure(ID, "postgres");
});

describe("databaseStore", () => {
  it("collects one result set from the event channel", async () => {
    scripted({ "SELECT 1": selectOne(1) });
    await store().run(ID, "SELECT 1");
    expect(state().result).toEqual({
      columns: [{ name: "n", type_name: "int4" }],
      rows: [[{ t: "int", v: 1 }]],
      summary: { rows_affected: null, truncated: false, elapsed_ms: 3 },
    });
    expect(state().runStartedAt).toBeNull();
    expect(db.dbExecute).toHaveBeenCalledWith(ID, "SELECT 1", 1000, expect.any(Function));
  });

  it("runs every statement in order and keeps the last result set over a later write", async () => {
    const sql = "SELECT 1; SELECT 2; UPDATE t SET a = 1";
    db.dbSplit.mockResolvedValue([[0, 8], [10, 18], [20, 38]]);
    scripted({ "SELECT 1": selectOne(1), "SELECT 2": selectOne(2), "UPDATE t SET a = 1": update });
    await store().runAll(ID, sql);
    expect(db.dbExecute.mock.calls.map((c) => c[1])).toEqual(["SELECT 1", "SELECT 2", "UPDATE t SET a = 1"]);
    expect(state().result?.rows).toEqual([[{ t: "int", v: 2 }]]);
  });

  it("shows a write's outcome when no statement returned rows", async () => {
    scripted({ "UPDATE t SET a = 1": update });
    await store().run(ID, "UPDATE t SET a = 1");
    expect(state().result).toEqual({ columns: null, rows: [], summary: updated });
  });

  it("stops at the first failing statement", async () => {
    const sql = "SELECT 1; BAD; SELECT 2";
    db.dbSplit.mockResolvedValue([[0, 8], [10, 13], [15, 23]]);
    scripted({ "SELECT 1": selectOne(1), BAD: new Error("syntax error"), "SELECT 2": selectOne(2) });
    await store().runAll(ID, sql);
    expect(db.dbExecute).toHaveBeenCalledTimes(2);
    expect(state().runError?.message).toBe("syntax error");
    expect(state().runStartedAt).toBeNull();
  });

  it("runs the statement under the cursor, or the selection as a script", async () => {
    const text = "SELECT 1;\nSELECT 2;";
    store().setText(ID, text);
    db.dbSplit.mockResolvedValue([[0, 8], [10, 18]]);
    scripted({ "SELECT 1": selectOne(1), "SELECT 2": selectOne(2) });
    await store().runAtCursor(ID, 12);
    expect(db.dbExecute.mock.calls.map((c) => c[1])).toEqual(["SELECT 2"]);

    db.dbExecute.mockClear();
    db.dbSplit.mockResolvedValue([[0, 8]]);
    await store().runAtCursor(ID, 0, 8);
    expect(db.dbSplit).toHaveBeenLastCalledWith("postgres", "SELECT 1");
    expect(db.dbExecute.mock.calls.map((c) => c[1])).toEqual(["SELECT 1"]);
  });

  it("writes a table preview into the editor and runs it", async () => {
    scripted({ 'SELECT * FROM "orders" LIMIT 100;': selectOne(7) });
    store().setRowLimit(ID, 100);
    await store().openTable(ID, { schema: "public", table: "orders" });
    expect(state().text).toBe('SELECT * FROM "orders" LIMIT 100;');
    expect(state().result?.rows).toEqual([[{ t: "int", v: 7 }]]);
  });

  it("loads the schema once unless forced", async () => {
    db.dbSchema.mockResolvedValue({ schemas: [] });
    await store().loadSchema(ID);
    await store().loadSchema(ID);
    expect(db.dbSchema).toHaveBeenCalledTimes(1);
    await store().loadSchema(ID, true);
    expect(db.dbSchema).toHaveBeenCalledTimes(2);
  });

  it("ignores a run and a schema load while the tab is not connected", async () => {
    tab("connecting");
    await store().run(ID, "SELECT 1");
    await store().loadSchema(ID);
    expect(db.dbExecute).not.toHaveBeenCalled();
    expect(db.dbSchema).not.toHaveBeenCalled();
  });
});
