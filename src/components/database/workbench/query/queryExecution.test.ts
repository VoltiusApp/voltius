// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ query: vi.fn(), transaction: vi.fn(), cancel: vi.fn() }));
vi.mock("@/lib/database/client", () => ({
  query: h.query,
  transaction: h.transaction,
  cancel: h.cancel,
  DEFAULT_MAX_ROWS: 500,
  MAX_ROWS_LIMIT: 10_000,
}));
vi.mock("@/lib/database/sqlText", () => ({
  analyzeSql: (_engine: string, sql: string) => ({
    readOnly: /^\s*(select|explain|set)/i.test(sql),
    dangerous: [],
    kinds: [sql.trim().split(/\s+/)[0].toUpperCase()],
  }),
  explainStatements: (_engine: string, sql: string) => ({
    before: [{ sql: "SET A", parameters: [] }],
    plan: { sql: "EXPLAIN " + sql, parameters: [] },
    after: [{ sql: "SET B", parameters: [] }],
  }),
}));

import { enqueue } from "@/lib/database/sessionQueue";
import { useDatabaseWorkbench } from "@/stores/databaseWorkbenchStore";
import { cancelIfRunning } from "../sessionActions";
import { runExplain, runStatements, type PreparedStatement } from "./queryExecution";

const SESSION = { id: "s1", name: "shop", engine: "postgresql" as const, writable: true, database: "shop", serverVersion: "16" };
const ok = (rows: unknown[][] = [[1]]) => [{ columns: ["x"], rows, affected: null, truncated: false }];
const prep = (text: string, from = 0): PreparedStatement => ({
  text,
  from,
  statement: { sql: text, parameters: [] },
  readOnly: /^select/i.test(text),
});
const options = { maxRows: 500, continueOnError: false, label: "Query" };
const sqlCalls = () => h.query.mock.calls.map((call) => (call[1] as { sql: string }).sql);

beforeEach(() => {
  h.query.mockReset();
  h.cancel.mockReset().mockResolvedValue(undefined);
  h.transaction.mockReset().mockResolvedValue(undefined);
  useDatabaseWorkbench.setState({ sessions: [], activeSessionId: "" });
  useDatabaseWorkbench.getState().addSession(SESSION, { environment: "" });
});

describe("runStatements", () => {
  it("runs one statement with the row limit and records the activity", async () => {
    h.query.mockResolvedValue(ok([[1], [2]]));
    const results = await runStatements(SESSION, [prep("SELECT 1", 4)], options);
    expect(h.query).toHaveBeenCalledWith("s1", { sql: "SELECT 1", parameters: [] }, { maxRows: 500 });
    expect(results).toHaveLength(1);
    expect(results[0]).toMatchObject({ statement: "SELECT 1", from: 4, readOnly: true, kind: "query", error: undefined });
    expect(results[0].sets[0].rows).toHaveLength(2);
    const last = useDatabaseWorkbench.getState().sessions[0].last;
    expect(last).toMatchObject({ label: "Query", rows: 2 });
    expect(last?.error).toBeUndefined();
  });

  it("stops a script at the first error", async () => {
    h.query.mockResolvedValueOnce(ok()).mockRejectedValueOnce(new Error("syntax error")).mockResolvedValue(ok());
    const results = await runStatements(SESSION, [prep("SELECT 1"), prep("SELEC 2"), prep("SELECT 3")], options);
    expect(results.map((r) => r.error)).toEqual([undefined, "syntax error"]);
    expect(h.query).toHaveBeenCalledTimes(2);
    expect(useDatabaseWorkbench.getState().sessions[0].last?.error).toContain("syntax error");
  });

  it("continues after errors when asked to", async () => {
    h.query.mockResolvedValueOnce(ok()).mockRejectedValueOnce(new Error("boom")).mockResolvedValue(ok());
    const results = await runStatements(SESSION, [prep("SELECT 1"), prep("SELECT 2"), prep("SELECT 3")], {
      ...options,
      continueOnError: true,
    });
    expect(results.map((r) => !!r.error)).toEqual([false, true, false]);
    expect(h.query).toHaveBeenCalledTimes(3);
  });

  it("blocks writes on a read-only session before they reach the server", async () => {
    useDatabaseWorkbench.setState({ sessions: [] });
    useDatabaseWorkbench.getState().addSession({ ...SESSION, writable: false }, { environment: "" });
    const results = await runStatements(SESSION, [prep("DELETE FROM t WHERE id = 1")], options);
    expect(h.query).not.toHaveBeenCalled();
    expect(results[0].error).toMatch(/read-only/i);
  });

  it("opens a transaction before the first write in manual-commit mode", async () => {
    useDatabaseWorkbench.getState().setTransaction("s1", { mode: "manual" });
    h.query.mockResolvedValue([{ columns: [], rows: [], affected: 3, truncated: false }]);
    await runStatements(SESSION, [prep("UPDATE t SET a = 1 WHERE id = 2")], options);
    expect(h.transaction).toHaveBeenCalledWith("s1", "begin");
    expect(h.transaction.mock.invocationCallOrder[0]).toBeLessThan(h.query.mock.invocationCallOrder[0]);
    expect(useDatabaseWorkbench.getState().sessions[0].transaction).toMatchObject({ open: true, statements: 1 });
  });

  it("stops between statements once cancelled", async () => {
    const controller = new AbortController();
    h.query.mockImplementation(async () => {
      controller.abort();
      return ok();
    });
    const results = await runStatements(SESSION, [prep("SELECT 1"), prep("SELECT 2")], {
      ...options,
      continueOnError: true,
      signal: controller.signal,
    });
    expect(results).toHaveLength(1);
  });

  it("skips a run cancelled while it waited in the queue and cancels nothing", async () => {
    let release = () => {};
    const blocker = enqueue("s1", () => new Promise<void>((resolve) => (release = resolve)));
    const controller = new AbortController();
    const run = runStatements(SESSION, [prep("SELECT 1")], { ...options, signal: controller.signal });
    controller.abort();
    expect(await cancelIfRunning("s1", controller.signal)).toBe(false);
    release();
    await blocker;
    expect(await run).toEqual([]);
    expect(h.query).not.toHaveBeenCalled();
    expect(h.cancel).not.toHaveBeenCalled();
    expect(useDatabaseWorkbench.getState().sessions[0].last).toBeUndefined();
  });

  it("cancels the connection only while its own task runs", async () => {
    const controller = new AbortController();
    let cancelled: boolean | null = null;
    h.query.mockImplementation(async () => {
      cancelled = await cancelIfRunning("s1", controller.signal);
      return ok();
    });
    await runStatements(SESSION, [prep("SELECT 1")], { ...options, signal: controller.signal });
    expect(cancelled).toBe(true);
    expect(h.cancel).toHaveBeenCalledWith("s1");
    expect(await cancelIfRunning("s1", controller.signal)).toBe(false);
  });

  it("follows BEGIN and COMMIT typed by the user instead of opening its own transaction", async () => {
    h.query.mockResolvedValue(ok());
    useDatabaseWorkbench.getState().setTransaction("s1", { mode: "manual" });
    await runStatements(SESSION, [prep("BEGIN")], options);
    expect(h.transaction).not.toHaveBeenCalled();
    expect(useDatabaseWorkbench.getState().sessions[0].transaction).toMatchObject({ open: true, statements: 0 });
    await runStatements(SESSION, [prep("UPDATE t SET a = 1")], options);
    expect(useDatabaseWorkbench.getState().sessions[0].transaction).toMatchObject({ open: true, statements: 1 });
    await runStatements(SESSION, [prep("COMMIT")], options);
    expect(h.transaction).not.toHaveBeenCalled();
    expect(useDatabaseWorkbench.getState().sessions[0].transaction).toMatchObject({ open: false, statements: 0 });
  });
});

describe("runExplain", () => {
  it("runs before, plan and after statements in one task", async () => {
    h.query.mockResolvedValue(ok([["Seq Scan"]]));
    const results = await runExplain(SESSION, prep("SELECT * FROM t"), false, { maxRows: 500, label: "Explain" });
    expect(sqlCalls()).toEqual(["SET A", "EXPLAIN SELECT * FROM t", "SET B"]);
    expect(results[0]).toMatchObject({ kind: "explain", error: undefined });
  });

  it("still runs the after statements when the plan fails", async () => {
    h.query.mockImplementation(async (_id: string, statement: { sql: string }) => {
      if (statement.sql.startsWith("EXPLAIN")) throw new Error("bad plan");
      return [];
    });
    const results = await runExplain(SESSION, prep("SELECT * FROM t"), false, { maxRows: 500, label: "Explain" });
    expect(sqlCalls()).toEqual(["SET A", "EXPLAIN SELECT * FROM t", "SET B"]);
    expect(results[0].error).toBe("bad plan");
  });
});
