// @vitest-environment jsdom
// sessionActions translates its errors through @/i18n, which needs a DOM.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const calls: string[] = [];
const failOn = new Set<string>();

vi.mock("@/lib/database/client", () => ({
  query: vi.fn(async (_id: string, statement: { sql: string }) => {
    calls.push(statement.sql);
    if (failOn.has(statement.sql)) throw new Error("boom: " + statement.sql);
    return [{ columns: [], rows: [], affected: 0, truncated: false }];
  }),
  transaction: vi.fn(async (_id: string, op: string) => {
    calls.push(op.toUpperCase());
    if (failOn.has(op.toUpperCase())) throw new Error("tx failed");
  }),
  cancel: vi.fn(),
}));

vi.mock("@/lib/database/sqlText", () => ({
  analyzeSql: (_engine: string, sql: string) => ({
    readOnly: /^\s*select/i.test(sql),
    dangerous: [],
    kinds: [],
  }),
}));

import { afterExecute, beforeExecute, commitTransaction, rollbackTransaction, runDdl, transactionPlan } from "./sessionActions";
import { useDatabaseWorkbench } from "@/stores/databaseWorkbenchStore";
import type { DatabaseEngine } from "@/lib/database/types";
import { query, transaction } from "@/lib/database/client";

function openSession(engine: DatabaseEngine, transaction?: { mode: "auto" | "manual"; open: boolean }) {
  useDatabaseWorkbench.getState().addSession(
    {
      id: "s1",
      name: "test",
      engine,
      writable: true,
      database: "db",
      serverVersion: "1",
    },
    {},
  );
  if (transaction) useDatabaseWorkbench.getState().setTransaction("s1", transaction);
  return { id: "s1", engine };
}

beforeEach(() => {
  calls.length = 0;
  failOn.clear();
});

afterEach(() => {
  useDatabaseWorkbench.getState().removeSession("s1");
});

describe("transactionPlan", () => {
  it("moves leading and trailing SQLite foreign-key pragmas outside the transaction", () => {
    const plan = transactionPlan([
      "PRAGMA foreign_keys = OFF",
      "CREATE TABLE a (x)",
      "PRAGMA defer_foreign_keys = ON",
      "DROP TABLE b",
      "PRAGMA foreign_keys = ON",
    ]);
    expect(plan.before).toEqual(["PRAGMA foreign_keys = OFF"]);
    expect(plan.inside).toEqual(["CREATE TABLE a (x)", "PRAGMA defer_foreign_keys = ON", "DROP TABLE b"]);
    expect(plan.after).toEqual(["PRAGMA foreign_keys = ON"]);
  });

  it("keeps everything inside when there are no foreign-key pragmas", () => {
    expect(transactionPlan(["A", "B"])).toEqual({ before: [], inside: ["A", "B"], after: [] });
  });
});

describe("runDdl", () => {
  it("wraps a multi-statement batch in a transaction on PostgreSQL", async () => {
    const session = openSession("postgresql");
    await runDdl(session, "design", ["ALTER TABLE a ADD b int", "CREATE INDEX i ON a (b)"]);
    expect(calls).toEqual(["BEGIN", "ALTER TABLE a ADD b int", "CREATE INDEX i ON a (b)", "COMMIT"]);
  });

  it("rolls back and reports that nothing changed when a statement fails", async () => {
    const session = openSession("sqlserver");
    failOn.add("CREATE INDEX i ON a (b)");
    await expect(
      runDdl(session, "design", ["ALTER TABLE a ADD b int", "CREATE INDEX i ON a (b)"]),
    ).rejects.toThrow(/2 of 2/);
    expect(calls).toEqual(["BEGIN", "ALTER TABLE a ADD b int", "CREATE INDEX i ON a (b)", "ROLLBACK"]);
  });

  it("runs SQLite foreign-key pragmas outside and restores them after a failure", async () => {
    const session = openSession("sqlite");
    failOn.add("DROP TABLE a");
    await expect(
      runDdl(session, "rebuild", [
        "PRAGMA foreign_keys = OFF",
        "CREATE TABLE copy (x)",
        "DROP TABLE a",
        "PRAGMA foreign_keys = ON",
      ]),
    ).rejects.toThrow(/boom/);
    expect(calls).toEqual([
      "PRAGMA foreign_keys = OFF",
      "BEGIN",
      "CREATE TABLE copy (x)",
      "DROP TABLE a",
      "ROLLBACK",
      "PRAGMA foreign_keys = ON",
    ]);
  });

  it("joins an open user transaction instead of starting its own", async () => {
    const session = openSession("postgresql", { mode: "manual", open: true });
    await runDdl(session, "design", ["ALTER TABLE a ADD b int", "ALTER TABLE a ADD c int"]);
    expect(calls).toEqual(["ALTER TABLE a ADD b int", "ALTER TABLE a ADD c int"]);
  });

  it("does not wrap MySQL DDL, which commits implicitly", async () => {
    const session = openSession("mysql");
    await runDdl(session, "design", ["ALTER TABLE a ADD b int", "ALTER TABLE a ADD c int"]);
    expect(calls).toEqual(["ALTER TABLE a ADD b int", "ALTER TABLE a ADD c int"]);
  });

  it("reports an unknown outcome when the rollback itself fails", async () => {
    const session = openSession("postgresql");
    failOn.add("ALTER TABLE a ADD c int");
    failOn.add("ROLLBACK");
    await expect(
      runDdl(session, "design", ["ALTER TABLE a ADD b int", "ALTER TABLE a ADD c int"]),
    ).rejects.toThrow(/rollback did not complete/i);
  });

  it("resets the counter of the app's MySQL transaction after implicitly committing DDL", async () => {
    const session = openSession("mysql", { mode: "manual", open: true });
    useDatabaseWorkbench.getState().setTransaction("s1", { statements: 4 });
    await runDdl(session, "rename", ["RENAME TABLE a TO b"]);
    // The driver keeps auto-commit off, so the app's transaction mode stays on.
    expect(transactionState()).toMatchObject({ open: true, statements: 0 });
  });
});

const transactionState = () => useDatabaseWorkbench.getState().sessions.find((s) => s.id === "s1")?.transaction;

/** What a runner does around one user statement. */
async function runUserStatement(sql: string) {
  await beforeExecute("s1", sql);
  calls.push(sql);
  afterExecute("s1", sql);
}

describe("transaction statements typed by the user", () => {
  it("manual mode: BEGIN opens without an automatic BEGIN, COMMIT closes and resets the counter", async () => {
    openSession("postgresql", { mode: "manual", open: false });
    await runUserStatement("BEGIN");
    expect(calls).toEqual(["BEGIN"]);
    expect(transactionState()).toMatchObject({ open: true, statements: 0 });
    await runUserStatement("UPDATE t SET a = 1");
    expect(transactionState()).toMatchObject({ open: true, statements: 1 });
    await runUserStatement("COMMIT");
    expect(calls).toEqual(["BEGIN", "UPDATE t SET a = 1", "COMMIT"]);
    expect(transactionState()).toMatchObject({ mode: "manual", open: false, statements: 0 });
  });

  it("manual mode: a user COMMIT with nothing open does not start a transaction first", async () => {
    openSession("postgresql", { mode: "manual", open: false });
    await runUserStatement("COMMIT");
    expect(calls).toEqual(["COMMIT"]);
    expect(transactionState()).toMatchObject({ open: false });
  });

  it("auto mode: BEGIN shows the transaction as open until ROLLBACK", async () => {
    openSession("sqlserver");
    await runUserStatement("BEGIN TRAN");
    expect(transactionState()).toMatchObject({ mode: "auto", open: true, statements: 0 });
    await runUserStatement("UPDATE t SET a = 1");
    expect(transactionState()).toMatchObject({ open: true, statements: 1 });
    await runUserStatement("ROLLBACK");
    expect(transactionState()).toMatchObject({ open: false, statements: 0 });
  });

  it("keeps the transaction open after ROLLBACK TO SAVEPOINT", async () => {
    openSession("postgresql", { mode: "manual", open: true });
    await runUserStatement("SAVEPOINT s1");
    await runUserStatement("ROLLBACK TO SAVEPOINT s1");
    expect(transactionState()).toMatchObject({ open: true });
  });

  it("MySQL DDL closes a transaction opened by BEGIN and does not open one in manual mode", async () => {
    openSession("mysql", { mode: "manual", open: false });
    await runUserStatement("CREATE TABLE t (a int)");
    expect(calls).toEqual(["CREATE TABLE t (a int)"]);
    expect(transactionState()).toMatchObject({ open: false });
    await runUserStatement("START TRANSACTION");
    await runUserStatement("INSERT INTO t VALUES (1)");
    expect(transactionState()).toMatchObject({ open: true, statements: 1, viaSql: true });
    await runUserStatement("ALTER TABLE t ADD b int");
    expect(transactionState()).toMatchObject({ open: false, statements: 0 });
  });

  it("a COMMIT typed inside the app's driver transaction keeps that transaction mode", async () => {
    openSession("postgresql", { mode: "manual", open: false });
    await runUserStatement("UPDATE t SET a = 1");
    expect(calls).toEqual(["BEGIN", "UPDATE t SET a = 1"]);
    await runUserStatement("COMMIT");
    expect(transactionState()).toMatchObject({ open: true, statements: 0, viaSql: false });
    await commitTransaction({ id: "s1" });
    expect(vi.mocked(transaction)).toHaveBeenLastCalledWith("s1", "commit");
    expect(transactionState()).toMatchObject({ open: false });
  });

  it("SQLite: a typed COMMIT ends the app's transaction too", async () => {
    openSession("sqlite", { mode: "manual", open: false });
    await runUserStatement("UPDATE t SET a = 1");
    await runUserStatement("COMMIT");
    expect(transactionState()).toMatchObject({ open: false, statements: 0 });
  });

  it("commit and rollback buttons end a BEGIN-opened transaction as SQL, not through the driver", async () => {
    openSession("postgresql");
    vi.mocked(transaction).mockClear();
    vi.mocked(query).mockClear();
    await runUserStatement("BEGIN");
    await commitTransaction({ id: "s1" });
    await runUserStatement("BEGIN");
    await rollbackTransaction({ id: "s1" });
    expect(vi.mocked(transaction)).not.toHaveBeenCalled();
    expect(vi.mocked(query).mock.calls.map((call) => call[1].sql)).toEqual(["COMMIT", "ROLLBACK"]);
    expect(transactionState()).toMatchObject({ open: false, viaSql: false });
  });


  it("PostgreSQL DDL stays inside the open transaction", async () => {
    openSession("postgresql", { mode: "manual", open: true });
    await runUserStatement("CREATE TABLE t (a int)");
    expect(transactionState()).toMatchObject({ open: true, statements: 1 });
  });

  it("ignores sessions that are gone", () => {
    expect(() => afterExecute("missing", "COMMIT")).not.toThrow();
  });
});

