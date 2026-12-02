// Executes editor statements through the session queue. A run (one statement,
// a script, an EXPLAIN sequence) is ONE `track` task that calls `query`
// directly and runs `beforeExecute` / `afterExecute` around every user
// statement; never nest `enqueue` inside it.
import { query } from "@/lib/database/client";
import { explainStatements } from "@/lib/database/sqlText";
import type { DatabaseEngine, ResultSet, Statement } from "@/lib/database/types";
import { afterExecute, beforeExecute, TaskCancelledError, track } from "../sessionActions";
import { newResultId, rowsOfResult, type ExecutedResult } from "../results/executedResult";

export interface PreparedStatement {
  /** Text as written in the editor. */
  text: string;
  /** Offset of `text` inside the editor document. */
  from?: number;
  /** Bound statement (named parameters replaced). */
  statement: Statement;
  readOnly: boolean;
}

export interface RunOptions {
  maxRows: number;
  /** Keep going after a failed statement (scripts). */
  continueOnError: boolean;
  /** Status-bar label. */
  label: string;
  /**
   * Cancels the run: a run still queued is skipped, a running script stops
   * between statements (see `cancelIfRunning` for the running statement).
   */
  signal?: AbortSignal;
  /** Called after every statement so the UI can show progress. */
  onProgress?: (results: ExecutedResult[]) => void;
}

/** Marks a run that finished with failures so `track` records the error. */
class RunFailed extends Error {}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function resultOf(
  prepared: PreparedStatement,
  started: number,
  maxRows: number,
  outcome: { sets: ResultSet[] } | { error: unknown },
  kind: ExecutedResult["kind"] = "query",
): ExecutedResult {
  return {
    id: newResultId(),
    statement: prepared.text,
    bound: prepared.statement,
    from: prepared.from,
    sets: "sets" in outcome ? outcome.sets : [],
    error: "error" in outcome ? errorText(outcome.error) : undefined,
    elapsedMs: Math.round(performance.now() - started),
    maxRows,
    readOnly: prepared.readOnly,
    kind,
    at: Date.now(),
  };
}

const lastRows = (results: ExecutedResult[]) => {
  const last = results[results.length - 1];
  return last ? rowsOfResult(last) : null;
};

/**
 * Runs `task` as one tracked queue task; failures end up as error results. A
 * run cancelled while it waited in the queue returns no results.
 */
async function settle(
  session: { id: string },
  label: string,
  results: ExecutedResult[],
  fallback: PreparedStatement,
  task: () => Promise<void>,
  signal?: AbortSignal,
): Promise<ExecutedResult[]> {
  const started = performance.now();
  try {
    await track(
      session,
      label,
      async () => {
        await task();
        const failed = results.find((r) => r.error);
        if (failed) throw new RunFailed(failed.error);
        return results;
      },
      lastRows,
      { signal },
    );
  } catch (error) {
    if (error instanceof TaskCancelledError) return [];
    if (!(error instanceof RunFailed) && !results.some((r) => r.error))
      results.push(resultOf(fallback, started, 0, { error }));
  }
  return [...results];
}

/** Runs statements in order inside one queued task. */
export function runStatements(
  session: { id: string },
  statements: PreparedStatement[],
  options: RunOptions,
): Promise<ExecutedResult[]> {
  const results: ExecutedResult[] = [];
  const cancelled = () => options.signal?.aborted ?? false;
  return settle(
    session,
    options.label,
    results,
    statements[0],
    async () => {
      for (const prepared of statements) {
        if (cancelled()) break;
        const started = performance.now();
        try {
          await beforeExecute(session.id, prepared.text);
          const sets = await query(session.id, prepared.statement, { maxRows: options.maxRows });
          afterExecute(session.id, prepared.text);
          results.push(resultOf(prepared, started, options.maxRows, { sets }));
        } catch (error) {
          results.push(resultOf(prepared, started, options.maxRows, { error }));
          if (!options.continueOnError || cancelled()) break;
        } finally {
          options.onProgress?.([...results]);
        }
      }
    },
    options.signal,
  );
}

/**
 * EXPLAIN (or EXPLAIN ANALYZE) of one statement: `before`, `plan`, then
 * `after` even when the plan fails, all in one queued task.
 */
export function runExplain(
  session: { id: string; engine: DatabaseEngine },
  prepared: PreparedStatement,
  analyze: boolean,
  options: Pick<RunOptions, "maxRows" | "label" | "signal">,
): Promise<ExecutedResult[]> {
  const results: ExecutedResult[] = [];
  return settle(session, options.label, results, prepared, async () => {
    const started = performance.now();
    try {
      const plan = explainStatements(session.engine, prepared.statement.sql, analyze);
      const planStatement: Statement = plan.plan.parameters.length
        ? plan.plan
        : { sql: plan.plan.sql, parameters: prepared.statement.parameters };
      // ANALYZE executes the statement itself; a plain plan request only runs the
      // EXPLAIN (or SQL Server's SHOWPLAN setting), which is read-only.
      await beforeExecute(session.id, analyze ? prepared.text : (plan.before[0]?.sql ?? plan.plan.sql));
      for (const statement of plan.before) await query(session.id, statement);
      try {
        const sets = await query(session.id, planStatement, { maxRows: options.maxRows });
        results.push(resultOf(prepared, started, options.maxRows, { sets }, "explain"));
      } finally {
        for (const statement of plan.after) await query(session.id, statement);
      }
    } catch (error) {
      if (!results.length) results.push(resultOf(prepared, started, options.maxRows, { error }, "explain"));
      else results[0] = { ...results[0], error: errorText(error) };
    }
  }, options.signal);
}
