// Database and app plumbing shared by the tools. Every write goes through
// `track` (session queue + status bar) and calls `beforeExecute` per statement
// (read-only guard, manual-commit BEGIN, transaction counter) and
// `afterExecute` after it (transaction statements in user scripts).
import i18n from "@/i18n";
import { query, type DatabaseSession } from "@/lib/database/client";
import type { MetadataContext } from "@/lib/database/types";
import { fsWriteFile } from "@/services/sftp";
import { saveSystemDialog } from "@/services/systemDialog";
import {
  findSession,
  nextQueryTitle,
  useDatabaseWorkbench,
} from "@/stores/databaseWorkbenchStore";
import { afterExecute, beforeExecute, TaskCancelledError, track } from "../sessionActions";

type SessionLike = Pick<DatabaseSession, "id" | "engine" | "database">;

/**
 * Context whose statements run directly on the connection. Use it ONLY inside
 * a task that already holds the session queue (`track`), never outside: the
 * backend rejects overlapping requests on one connection.
 */
export function directContext(session: SessionLike): MetadataContext {
  return {
    engine: session.engine,
    database: session.database,
    run: (statement, options) => query(session.id, statement, options),
  };
}

/**
 * Runs `work` as one queued, tracked task with a direct context. With the
 * tool task's `signal`, Cancel skips the task while it is still queued and
 * may interrupt its statement once it runs (see useToolTask).
 */
export function trackedRead<T>(
  session: SessionLike,
  label: string,
  work: (ctx: MetadataContext) => Promise<T>,
  signal?: AbortSignal,
): Promise<T> {
  return track(session, label, () => work(directContext(session)), undefined, { signal });
}

export interface StatementFailure {
  index: number;
  statement: string;
  error: string;
}

export interface ExecutionSummary {
  total: number;
  executed: number;
  failures: StatementFailure[];
  cancelled: boolean;
  elapsedMs: number;
}

export interface ExecuteOptions {
  continueOnError?: boolean;
  signal?: AbortSignal;
  onProgress?: (done: number, total: number) => void;
}

/** Failures kept in a summary; the count stays exact. */
export const MAX_REPORTED_FAILURES = 200;

/**
 * Executes `statements` in order inside ONE queued task. Stops at the first
 * failure unless `continueOnError`; stops between statements when `signal`
 * aborts. A ReadOnlyError always stops the run.
 */
export async function executeStatements(
  session: SessionLike,
  label: string,
  statements: readonly string[],
  options: ExecuteOptions = {},
): Promise<ExecutionSummary> {
  const started = performance.now();
  const summary: ExecutionSummary = {
    total: statements.length, executed: 0, failures: [], cancelled: false, elapsedMs: 0,
  };
  let failed = 0;
  try {
    await track(session, label, async () => {
      for (const [index, sql] of statements.entries()) {
        if (options.signal?.aborted) {
          summary.cancelled = true;
          break;
        }
        await beforeExecute(session.id, sql);
        try {
          await query(session.id, { sql, parameters: [] });
          afterExecute(session.id, sql);
          summary.executed += 1;
        } catch (error) {
          failed += 1;
          if (summary.failures.length < MAX_REPORTED_FAILURES)
            summary.failures.push({ index, statement: sql, error: errorMessage(error) });
          if (!options.continueOnError) break;
        }
        options.onProgress?.(index + 1, statements.length);
      }
      return summary.executed;
    }, (executed) => executed, { signal: options.signal });
  } catch (error) {
    // Cancelled while still queued behind other work: nothing ran.
    if (!(error instanceof TaskCancelledError)) throw error;
    summary.cancelled = true;
  }

  summary.elapsedMs = Math.round(performance.now() - started);
  if (failed > summary.failures.length)
    summary.failures.push({
      index: -1,
      statement: "",
      error: i18n.t("database.tools.common.moreFailures", { count: failed - summary.failures.length }),
    });
  return summary;
}

/** Opens a new query tab with `sql` on `sessionId` and focuses that session. */
export function openQueryTab(sessionId: string, sql: string, title?: string): void {
  const store = useDatabaseWorkbench.getState();
  const session = findSession(sessionId);
  if (!session) return;
  store.openTab(sessionId, {
    kind: "query",
    title: title ?? nextQueryTitle(session),
    sql,
    dirty: true,
  });
  if (store.activeSessionId !== sessionId) store.setActiveSession(sessionId);
}

export function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (typeof error === "string") return error;
  if (error && typeof error === "object" && "message" in error)
    return String((error as { message: unknown }).message);
  return String(error);
}

export async function notify(message: string, severity: "info" | "error" = "info"): Promise<void> {
  const { APP_SOURCE, useNotificationStore } = await import("@/stores/notificationStore");
  useNotificationStore.getState().addToast({
    source: APP_SOURCE,
    type: "toast",
    message,
    severity,
    duration: severity === "error" ? 6000 : 3000,
  });
}

/** Save dialog + write. Resolves with the chosen path, or null when cancelled. */
export async function saveTextFile(
  content: string,
  defaultPath: string,
  filter: { name: string; extensions: string[] },
): Promise<string | null> {
  const path = await saveSystemDialog({ defaultPath, filters: [filter] });
  if (!path) return null;
  await fsWriteFile(path, content);
  return path;
}

/** File-name friendly timestamp, e.g. 2026-12-01_1530. */
export function fileStamp(date = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}_${pad(date.getHours())}${pad(date.getMinutes())}`;
}

/** Keeps characters that are safe in file names on every platform. */
export function safeFileName(name: string): string {
  return name.replace(/[^\w.-]+/g, "_").replace(/^_+|_+$/g, "") || "database";
}
