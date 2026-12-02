import { act, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ query: vi.fn(), transaction: vi.fn(), cancel: vi.fn(), bind: vi.fn() }));
vi.mock("@/lib/database/client", () => ({
  query: h.query,
  transaction: h.transaction,
  cancel: h.cancel,
  DEFAULT_MAX_ROWS: 500,
  MAX_ROWS_LIMIT: 10_000,
}));
vi.mock("@/lib/database/sqlText", () => ({
  analyzeSql: (_engine: string, sql: string) => ({
    readOnly: /^\s*select/i.test(sql),
    dangerous: /^\s*delete/i.test(sql) && !/where/i.test(sql) ? ["delete-without-where"] : [],
    kinds: [sql.trim().split(/\s+/)[0].toUpperCase()],
  }),
  parameterNames: (sql: string) => [...sql.matchAll(/:(\w+)/g)].map((m) => m[1]),
  bindParameters: (sql: string, values: Record<string, unknown>) => {
    h.bind(sql, values);
    return { sql: sql.replace(/:\w+/g, "?"), parameters: Object.values(values) };
  },
  splitStatements: (_engine: string, sql: string) => [{ from: 0, to: sql.length, text: sql }],
  statementAt: (_engine: string, sql: string) => ({ from: 0, to: sql.length, text: sql }),
}));

import { enqueue } from "@/lib/database/sessionQueue";
import { useDatabaseWorkbench, type WorkbenchSession } from "@/stores/databaseWorkbenchStore";
import type { Environment } from "@/lib/database/types";
import { clearUnsaved, setUnsaved } from "../table/unsavedRegistry";
import { coerceParameter, needsConfirmation, planRun, rangesForRun } from "./runPlan";
import { useQueryRunner } from "./useQueryRunner";

const BASE = { id: "s1", name: "shop", engine: "postgresql" as const, writable: true, database: "shop", serverVersion: "16" };

function setup(environment: Environment = "", writable = true) {
  useDatabaseWorkbench.setState({ sessions: [], activeSessionId: "" });
  useDatabaseWorkbench.getState().addSession({ ...BASE, writable }, { environment });
  const session = useDatabaseWorkbench.getState().sessions[0] as WorkbenchSession;
  const onExecuted = vi.fn();
  const hook = renderHook(() => useQueryRunner({ session, tabId: "q1", maxRows: 500, continueOnError: false, onExecuted }));
  return { ...hook, onExecuted };
}

beforeEach(() => {
  h.query.mockReset().mockResolvedValue([{ columns: [], rows: [], affected: 1, truncated: false }]);
  h.cancel.mockReset().mockResolvedValue(undefined);
  h.bind.mockReset();
  clearUnsaved("q1");
});

describe("useQueryRunner", () => {
  it("asks before dangerous statements and skips them when declined", async () => {
    const { result } = setup();
    act(() => void result.current.execute([{ text: "DELETE FROM orders", from: 0 }]));
    await waitFor(() => expect(result.current.prompt?.kind).toBe("confirm"));
    const prompt = result.current.prompt;
    if (prompt?.kind !== "confirm") throw Error("expected confirm");
    expect(prompt.reasons).toEqual(["delete-without-where"]);
    await act(async () => prompt.resolve(false));
    expect(h.query).not.toHaveBeenCalled();
    expect(result.current.prompt).toBeNull();
  });

  it("runs dangerous statements once confirmed", async () => {
    const { result, onExecuted } = setup();
    act(() => void result.current.execute([{ text: "DELETE FROM orders", from: 0 }]));
    await waitFor(() => expect(result.current.prompt?.kind).toBe("confirm"));
    const prompt = result.current.prompt;
    if (prompt?.kind !== "confirm") throw Error("expected confirm");
    await act(async () => prompt.resolve(true));
    await waitFor(() => expect(result.current.results).toHaveLength(1));
    expect(h.query).toHaveBeenCalledTimes(1);
    expect(onExecuted).toHaveBeenCalledWith(result.current.results);
  });

  it("confirms every write on production connections", async () => {
    const { result } = setup("production");
    act(() => void result.current.execute([{ text: "UPDATE t SET a = 1 WHERE id = 2" }]));
    await waitFor(() => expect(result.current.prompt?.kind).toBe("confirm"));
    expect(result.current.prompt).toMatchObject({ production: true, reasons: [] });
  });

  it("blocks writes on read-only sessions with an inline notice", async () => {
    const { result } = setup("", false);
    await act(() => result.current.execute([{ text: "UPDATE t SET a = 1 WHERE id = 2" }]));
    expect(result.current.notice?.tone).toBe("error");
    expect(result.current.prompt).toBeNull();
    expect(h.query).not.toHaveBeenCalled();
  });

  it("prompts for named parameters and binds typed values", async () => {
    const { result } = setup();
    act(() => void result.current.execute([{ text: "SELECT * FROM t WHERE id = :id" }]));
    await waitFor(() => expect(result.current.prompt?.kind).toBe("parameters"));
    const prompt = result.current.prompt;
    if (prompt?.kind !== "parameters") throw Error("expected parameters");
    expect(prompt.names).toEqual(["id"]);
    await act(async () => prompt.resolve({ id: { value: "42", type: "auto" } }));
    await waitFor(() => expect(h.query).toHaveBeenCalled());
    expect(h.bind).toHaveBeenCalledWith("SELECT * FROM t WHERE id = :id", { id: 42n });
  });

  it("tells the user when there is nothing to run", async () => {
    const { result } = setup();
    await act(() => result.current.execute([]));
    expect(result.current.notice?.tone).toBe("info");
  });

  it("asks before a run replaces results with pending row edits, and keeps them when declined", async () => {
    const { result } = setup();
    setUnsaved("q1", true, "result:r1:0");
    act(() => void result.current.execute([{ text: "SELECT 1" }]));
    await waitFor(() => expect(result.current.prompt?.kind).toBe("discard"));
    const prompt = result.current.prompt;
    if (prompt?.kind !== "discard") throw Error("expected discard");
    await act(async () => prompt.resolve(false));
    expect(h.query).not.toHaveBeenCalled();
    act(() => void result.current.execute([{ text: "SELECT 1" }]));
    await waitFor(() => expect(result.current.prompt?.kind).toBe("discard"));
    const again = result.current.prompt;
    if (again?.kind !== "discard") throw Error("expected discard");
    await act(async () => again.resolve(true));
    await waitFor(() => expect(h.query).toHaveBeenCalledTimes(1));
  });

  it("cancel while queued behind another tab skips the run without cancelling that tab's statement", async () => {
    const { result } = setup();
    let release = () => {};
    const otherTab = enqueue("s1", () => new Promise<void>((resolve) => (release = resolve)));
    act(() => void result.current.execute([{ text: "SELECT 1" }]));
    await waitFor(() => expect(result.current.running).toBe(true));
    act(() => result.current.cancel());
    expect(h.cancel).not.toHaveBeenCalled();
    await act(async () => {
      release();
      await otherTab;
    });
    await waitFor(() => expect(result.current.running).toBe(false));
    expect(h.query).not.toHaveBeenCalled();
    expect(result.current.notice).toMatchObject({ tone: "info", text: "Cancelled before the statement started." });
  });

  it("cancel while its own statement runs cancels it on the connection", async () => {
    const { result } = setup();
    let finish = () => {};
    h.query.mockImplementation(
      () => new Promise((resolve) => (finish = () => resolve([{ columns: [], rows: [], affected: 0, truncated: false }]))),
    );
    act(() => void result.current.execute([{ text: "SELECT pg_sleep(60)" }]));
    await waitFor(() => expect(h.query).toHaveBeenCalled());
    act(() => result.current.cancel());
    await waitFor(() => expect(h.cancel).toHaveBeenCalledWith("s1"));
    await act(async () => finish());
    await waitFor(() => expect(result.current.running).toBe(false));
  });
});


describe("runPlan", () => {
  it("collects parameters, writes and DDL", () => {
    const plan = planRun("postgresql", [{ text: "SELECT :a, :b" }, { text: "DROP TABLE x" }, { text: "SELECT :a" }]);
    expect(plan.parameters).toEqual(["a", "b"]);
    expect(plan.readOnly).toEqual([true, false, true]);
    expect(plan.writes).toBe(true);
    expect(plan.ddl).toBe(true);
    expect(needsConfirmation(plan, "production")).toBe(true);
    expect(needsConfirmation(plan, "development")).toBe(false);
  });

  it("uses the selection when there is one", () => {
    expect(rangesForRun("postgresql", "SELECT 1; SELECT 2", { from: 10, to: 18 }, "statement")).toEqual([
      { text: "SELECT 2", from: 10 },
    ]);
    expect(rangesForRun("postgresql", "SELECT 1", { from: 3, to: 3 }, "statement")).toEqual([{ text: "SELECT 1", from: 0 }]);
  });

  it("coerces parameter values by type", () => {
    expect(coerceParameter({ value: "7", type: "auto" })).toBe(7n);
    expect(coerceParameter({ value: "1.5", type: "auto" })).toBe(1.5);
    expect(coerceParameter({ value: "007a", type: "auto" })).toBe("007a");
    expect(coerceParameter({ value: "7", type: "text" })).toBe("7");
    expect(coerceParameter({ value: "x", type: "null" })).toBeNull();
    expect(() => coerceParameter({ value: "abc", type: "number" })).toThrow();
  });
});
