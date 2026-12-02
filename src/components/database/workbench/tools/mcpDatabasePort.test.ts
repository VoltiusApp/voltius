// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/database/sqlText", () => ({
  splitStatements: (_engine: string, sql: string) =>
    sql.split(";").map((text, i) => ({ from: i, to: i, text })),
  analyzeSql: (_engine: string, sql: string) => ({
    readOnly: /^\s*select/i.test(sql),
    dangerous: /^\s*delete\b(?![^;]*\bwhere\b)/i.test(sql) ? ["delete-without-where"] : [],
    kinds: [],
  }),
}));
vi.mock("@/lib/database/client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/database/client")>()),
  query: vi.fn(async () => [
    { columns: ["id", "blob", "note"], rows: [[7n, Uint8Array.from([10, 255]), null]], truncated: true, affected: null },
  ]),
}));

import { query } from "@/lib/database/client";
import { useDatabaseWorkbench } from "@/stores/databaseWorkbenchStore";
import { cellText, MAX_CELL_CHARS, toQueryResults, workbenchDatabasePort } from "./mcpDatabasePort";

function open(writable: boolean) {
  useDatabaseWorkbench.getState().addSession(
    { id: "db1", name: "shop", engine: "postgresql", writable, database: "shop", serverVersion: "PostgreSQL 16" },
    { environment: "production" },
  );
}

afterEach(() => {
  vi.clearAllMocks();
  useDatabaseWorkbench.setState({ sessions: [], activeSessionId: "" });
});

describe("workbench database port", () => {
  it("stringifies cells and keeps NULL", () => {
    expect(cellText(null)).toBeNull();
    expect(cellText(12n)).toBe("12");
    expect(cellText(true)).toBe("true");
    expect(cellText(Uint8Array.from([10, 255]))).toBe("0x0aff");
  });

  it("cuts long cells and stops rows when the response budget is spent", () => {
    const long = "x".repeat(MAX_CELL_CHARS + 10);
    const [first, second] = toQueryResults(
      [
        { columns: ["a"], rows: [[long], ["short"]], truncated: false, affected: null },
        { columns: ["b"], rows: [["never"]], truncated: false, affected: null },
      ],
      MAX_CELL_CHARS + 3,
    );
    expect(first.rows[0][0]).toHaveLength(MAX_CELL_CHARS + 1);
    expect(first.rows[0][0]?.endsWith("…")).toBe(true);
    expect(first.clipped).toBe(true);
    expect(second.rows).toEqual([]);
    expect(second.clipped).toBe(true);
  });

  it("lists open sessions with read-only flag, environment and transaction", () => {
    open(false);
    expect(workbenchDatabasePort.sessions()).toEqual([
      {
        id: "db1", name: "shop", engine: "postgresql", database: "shop", serverVersion: "PostgreSQL 16",
        readOnly: true, environment: "production", transaction: { mode: "auto", open: false },
      },
    ]);
  });

  it("counts non-empty statements and classifies them", () => {
    expect(workbenchDatabasePort.check("postgresql", "SELECT 1;")).toEqual({ statements: 1, readOnly: true, dangerous: [] });
    expect(workbenchDatabasePort.check("postgresql", "DELETE FROM t; SELECT 1")).toEqual({
      statements: 2,
      readOnly: false,
      dangerous: ["delete-without-where"],
    });
  });

  it("runs a read through the queue and returns text rows", async () => {
    open(true);
    const results = await workbenchDatabasePort.query("db1", "SELECT * FROM t", 50);
    expect(query).toHaveBeenCalledWith("db1", { sql: "SELECT * FROM t", parameters: [] }, { maxRows: 50 });
    expect(results).toEqual([{ columns: ["id", "blob", "note"], rows: [["7", "0x0aff", null]], truncated: true, clipped: false, affected: null }]);
    expect(useDatabaseWorkbench.getState().sessions[0].last?.label).toBeTruthy();
  });

  it("lets the read-only guard refuse writes", async () => {
    open(false);
    await expect(workbenchDatabasePort.query("db1", "DELETE FROM t", 50)).rejects.toThrow();
    expect(query).not.toHaveBeenCalled();
  });

  it("fails clearly for a closed session", async () => {
    await expect(workbenchDatabasePort.query("gone", "SELECT 1", 5)).rejects.toThrow();
  });
});
