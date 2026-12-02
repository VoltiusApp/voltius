// Session-level operations shared by the query tab, table tab, tools and MCP
// tools: activity tracking for the status bar, the read-only guard, manual
// transactions and cancellation. All database work goes through the session
// queue (see sessionQueue.ts for the nesting rule).
import i18n from "@/i18n";
import { cancel, query, transaction } from "@/lib/database/client";
import { enqueue } from "@/lib/database/sessionQueue";
import { transactionEffect } from "@/lib/database/sql/transactionControl";
import { analyzeSql } from "@/lib/database/sqlText";
import type { DatabaseEngine } from "@/lib/database/types";
import {
  findSession,
  useDatabaseWorkbench,
  type WorkbenchSession,
} from "@/stores/databaseWorkbenchStore";

type SessionRef = Pick<WorkbenchSession, "id" | "engine" | "writable">;

export class ReadOnlyError extends Error {
  constructor() {
    super(i18n.t("database.shared.readOnlyBlocked"));
    this.name = "ReadOnlyError";
  }
}

/** Throws ReadOnlyError when a read-only session is asked to run writing SQL. */
export function assertWritable(session: SessionRef, sql: string): void {
  if (session.writable) return;
  if (!analyzeSql(session.engine, sql).readOnly) throw new ReadOnlyError();
}

/** A queued task whose run was cancelled before it reached the front of the queue. */
export class TaskCancelledError extends Error {
  constructor() {
    super(i18n.t("database.tools.common.cancelled"));
    this.name = "TaskCancelledError";
  }
}

export interface TrackOptions {
  /**
   * Cancellation of the run this task belongs to. Aborted before the task
   * starts, the task is skipped (TaskCancelledError); while it runs, it marks
   * the session as held by this run for `cancelIfRunning`.
   */
  signal?: AbortSignal;
}

/** The run (by its abort signal) whose task holds each session's queue right now. */
const holders = new Map<string, AbortSignal>();

/**
 * Runs `task` through the session queue, times it and records the outcome
 * for the status bar. `rowsOf` extracts the row/affected count to display.
 */
export async function track<T>(
  session: Pick<WorkbenchSession, "id">,
  label: string,
  task: () => Promise<T>,
  rowsOf?: (value: T) => number | null,
  options: TrackOptions = {},
): Promise<T> {
  const { signal } = options;
  const store = useDatabaseWorkbench.getState();
  const started = performance.now();
  const held = async () => {
    if (signal?.aborted) throw new TaskCancelledError();
    if (signal) holders.set(session.id, signal);
    try {
      return await task();
    } finally {
      if (signal && holders.get(session.id) === signal) holders.delete(session.id);
    }
  };
  try {
    const value = await enqueue(session.id, held);
    store.patchSession(session.id, {
      last: {
        label,
        rows: rowsOf ? rowsOf(value) : null,
        elapsedMs: Math.round(performance.now() - started),
        at: Date.now(),
      },
    });
    return value;
  } catch (error) {
    // A skipped task ran nothing; the last activity stays as it was.
    if (error instanceof TaskCancelledError) throw error;
    store.patchSession(session.id, {
      last: {
        label,
        rows: null,
        elapsedMs: Math.round(performance.now() - started),
        at: Date.now(),
        error: String(error),
      },
    });
    throw error;
  }
}

/**
 * Cancels the statement running on `sessionId`, but only while a task of the
 * run behind `signal` holds the session queue. A run still waiting behind
 * another tab's work is only aborted (`track` skips it); cancelling the
 * connection then would interrupt the other tab's statement.
 */
export async function cancelIfRunning(sessionId: string, signal: AbortSignal): Promise<boolean> {
  if (holders.get(sessionId) !== signal) return false;
  await cancel(sessionId);
  return true;
}

/**
 * Call INSIDE an enqueued task before executing `sql`. In manual-commit mode
 * the first writing statement opens a transaction; every statement inside an
 * open transaction is counted for the status bar. Transaction statements the
 * user typed (BEGIN, COMMIT, …) and MySQL statements that commit implicitly
 * change the state themselves, see `afterExecute`.
 */
export async function beforeExecute(sessionId: string, sql: string): Promise<void> {
  const session = findSession(sessionId);
  if (!session) throw Error(i18n.t("database.shared.sessionClosed"));
  assertWritable(session, sql);
  if (transactionEffect(session.engine, sql) !== null) return;
  const { mode, open } = session.transaction;
  const writes = !analyzeSql(session.engine, sql).readOnly;
  if (mode === "manual" && !open && writes) {
    await transaction(sessionId, "begin");
    useDatabaseWorkbench.getState().setTransaction(sessionId, { open: true, statements: 0, viaSql: false });
  }
  const current = findSession(sessionId)?.transaction;
  if (current?.open)
    useDatabaseWorkbench
      .getState()
      .setTransaction(sessionId, { statements: current.statements + 1 });
}

/**
 * Engines whose app-side transaction is a driver mode (JDBC auto-commit off):
 * a COMMIT or ROLLBACK the user runs as SQL, or MySQL's implicit commit, ends
 * the work so far, but the driver starts the next transaction right away and
 * stays in that mode until the app commits or rolls back.
 */
const DRIVER_TRANSACTIONS = new Set<DatabaseEngine>(["postgresql", "mysql", "mariadb", "sqlserver"]);

/**
 * Call INSIDE an enqueued task after `sql` (a statement the user wrote) ran
 * successfully, to keep the transaction state in step with transaction
 * statements in it: BEGIN / START TRANSACTION opens a transaction; COMMIT,
 * ROLLBACK and, on MySQL/MariaDB, implicitly committing statements end it.
 * A transaction the app opened through the driver stays open with a fresh
 * counter (see DRIVER_TRANSACTIONS); one opened by SQL closes.
 */
export function afterExecute(sessionId: string, sql: string): void {
  const session = findSession(sessionId);
  if (!session) return;
  const effect = transactionEffect(session.engine, sql);
  if (effect === null) return;
  const { open, viaSql } = session.transaction;
  const { setTransaction } = useDatabaseWorkbench.getState();
  if (effect === "begin") {
    if (!open) setTransaction(sessionId, { open: true, statements: 0, viaSql: true });
    return;
  }
  if (!open) return;
  if (!viaSql && DRIVER_TRANSACTIONS.has(session.engine)) setTransaction(sessionId, { statements: 0 });
  else setTransaction(sessionId, { open: false, statements: 0, viaSql: false });
}

/** Ends the open transaction the way it was opened: through the driver, or as SQL. */
async function finishTransaction(sessionId: string, op: "commit" | "rollback"): Promise<void> {
  if (findSession(sessionId)?.transaction.viaSql)
    await query(sessionId, { sql: op === "commit" ? "COMMIT" : "ROLLBACK", parameters: [] });
  else await transaction(sessionId, op);
  useDatabaseWorkbench.getState().setTransaction(sessionId, { open: false, statements: 0, viaSql: false });
}

export function commitTransaction(session: Pick<WorkbenchSession, "id">): Promise<void> {
  return track(session, i18n.t("database.shared.commit"), () => finishTransaction(session.id, "commit"));
}

export function rollbackTransaction(session: Pick<WorkbenchSession, "id">): Promise<void> {
  return track(session, i18n.t("database.shared.rollback"), () => finishTransaction(session.id, "rollback"));
}

/** Switching back to auto-commit requires the open transaction to be finished first. */
export function setAutoCommit(session: Pick<WorkbenchSession, "id">, auto: boolean): void {
  const current = findSession(session.id);
  if (!current) return;
  if (auto && current.transaction.open)
    throw Error(i18n.t("database.shared.finishTransactionFirst"));
  useDatabaseWorkbench
    .getState()
    .setTransaction(session.id, { mode: auto ? "auto" : "manual" });
}

/** Begins an explicit transaction now (manual mode, nothing open yet). */
export function beginTransaction(session: Pick<WorkbenchSession, "id">): Promise<void> {
  return track(session, i18n.t("database.shared.begin"), async () => {
    await transaction(session.id, "begin");
    useDatabaseWorkbench
      .getState()
      .setTransaction(session.id, { mode: "manual", open: true, statements: 0, viaSql: false });

  });
}

/** Engines whose DDL can roll back; MySQL/MariaDB commit DDL implicitly. */
const TRANSACTIONAL_DDL = new Set<DatabaseEngine>(["postgresql", "sqlite", "sqlserver"]);
/** SQLite ignores `PRAGMA foreign_keys` inside a transaction, so it runs around it. */
const OUTSIDE_TRANSACTION = /^\s*PRAGMA\s+foreign_keys\s*=/i;

/**
 * Splits a DDL batch into statements that must run before BEGIN, inside the
 * transaction, and after COMMIT (leading/trailing SQLite foreign-key pragmas).
 */
export function transactionPlan(statements: readonly string[]): {
  before: string[];
  inside: string[];
  after: string[];
} {
  let start = 0;
  while (start < statements.length && OUTSIDE_TRANSACTION.test(statements[start])) start++;
  let end = statements.length;
  while (end > start && OUTSIDE_TRANSACTION.test(statements[end - 1])) end--;
  return {
    before: statements.slice(0, start),
    inside: statements.slice(start, end),
    after: statements.slice(end),
  };
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Runs generated DDL (designer, rename, drop, …) as ONE queued task with the
 * read-only guard and manual-commit handling per statement. Batches of several
 * statements on engines with transactional DDL run atomically, unless the user
 * already has a transaction open — then they join it and the user commits.
 */
export function runDdl(
  session: Pick<WorkbenchSession, "id" | "engine">,
  label: string,
  statements: readonly string[],
): Promise<void> {
  return track(session, label, () => executeDdl(session, statements), () => statements.length);
}

async function executeDdl(
  session: Pick<WorkbenchSession, "id" | "engine">,
  statements: readonly string[],
): Promise<void> {
  const state = findSession(session.id)?.transaction;
  const atomic =
    statements.length > 1 &&
    TRANSACTIONAL_DDL.has(session.engine) &&
    state?.mode === "auto" &&
    !state.open;
  const run = async (sql: string, index: number) => {
    try {
      await beforeExecute(session.id, sql);
      await query(session.id, { sql, parameters: [] });
      afterExecute(session.id, sql);
    } catch (error) {
      if (statements.length === 1) throw error;
      const key = atomic ? "database.shared.ddlFailedRolledBack" : "database.shared.ddlFailed";
      throw new Error(
        i18n.t(key, { index: index + 1, total: statements.length, error: errorMessage(error) }),
      );
    }
  };
  if (!atomic) {
    for (const [index, sql] of statements.entries()) await run(sql, index);
    return;
  }
  const plan = transactionPlan(statements);
  const offset = plan.before.length;
  for (const [index, sql] of plan.before.entries()) await run(sql, index);
  let failure: unknown = null;
  try {
    await transaction(session.id, "begin");
    try {
      for (const [index, sql] of plan.inside.entries()) await run(sql, offset + index);
      await transaction(session.id, "commit");
    } catch (error) {
      await rollbackAfter(session.id, error);
    }
  } catch (error) {
    failure = error;
  }
  // Restores settings such as SQLite foreign keys even when the change failed;
  // the first error wins so the user sees why the change did not apply.
  const tail = offset + plan.inside.length;
  for (const [index, sql] of plan.after.entries()) {
    try {
      await run(sql, tail + index);
    } catch (error) {
      failure ??= error;
    }
  }
  if (failure !== null) throw failure;
}

/** Rolls back after `error`; an unknown outcome is reported instead of hidden. */
async function rollbackAfter(sessionId: string, error: unknown): Promise<never> {
  try {
    await transaction(sessionId, "rollback");
  } catch {
    throw new Error(i18n.t("database.shared.transactionOutcomeUnknown", { error: errorMessage(error) }));
  }
  throw error;
}

/**
 * Cancels whatever runs on the connection right now. Bypasses the queue on
 * purpose, so it may hit another tab's statement; runs that may still be
 * queued use `cancelIfRunning` instead.
 */
export function cancelRunning(session: Pick<WorkbenchSession, "id">): Promise<void> {
  return cancel(session.id);
}
