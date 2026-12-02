// Run orchestration of the query tab: plan → parameters → read-only guard →
// confirmation → (discard pending result edits?) → one tracked queue task →
// results. Prompts are promises the tab view resolves through its modals.
import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { MAX_ROWS_LIMIT } from "@/lib/database/client";
import type { DangerReason } from "@/lib/database/types";
import { invalidateCatalog } from "@/stores/databaseCatalogStore";
import type { WorkbenchSession } from "@/stores/databaseWorkbenchStore";
import { cancelIfRunning } from "../sessionActions";
import type { ExecutedResult } from "../results/executedResult";
import { hasUnsavedResults } from "../table/unsavedRegistry";
import { runExplain, runStatements, type PreparedStatement } from "./queryExecution";
import {
  needsConfirmation,
  planRun,
  prepareStatements,
  type EditorRange,
  type ParameterValue,
  type RunPlan,
} from "./runPlan";

export type RunMode = { kind: "statements" } | { kind: "explain"; analyze: boolean };

export type QueryPrompt =
  | {
      kind: "parameters";
      names: string[];
      initial: Record<string, ParameterValue>;
      resolve: (values: Record<string, ParameterValue> | null) => void;
    }
  | {
      kind: "confirm";
      reasons: DangerReason[];
      production: boolean;
      analyze: boolean;
      statements: string[];
      resolve: (ok: boolean) => void;
    }
  | {
      /** The current results hold row edits that the new run would discard. */
      kind: "discard";
      resolve: (ok: boolean) => void;
    };

export interface Notice {
  tone: "error" | "warning" | "info";
  text: string;
}

interface RunnerOptions {
  session: WorkbenchSession;
  /** Tab whose result grids register their pending edits (unsaved registry). */
  tabId: string;
  maxRows: number;
  continueOnError: boolean;
  /** Called with every finished run (history, error marker). */
  onExecuted: (results: ExecutedResult[]) => void;
}

const PREVIEW_STATEMENTS = 5;

export function useQueryRunner({ session, tabId, maxRows, continueOnError, onExecuted }: RunnerOptions) {
  const { t } = useTranslation();
  const [results, setResults] = useState<ExecutedResult[]>([]);
  const [running, setRunning] = useState(false);
  const [startedAt, setStartedAt] = useState<number | null>(null);
  const [prompt, setPrompt] = useState<QueryPrompt | null>(null);
  const [notice, setNotice] = useState<Notice | null>(null);
  const runningRef = useRef(false);
  /** Cancellation of the current run, see `cancel`. */
  const controllerRef = useRef<AbortController | null>(null);
  const lastParameters = useRef<Record<string, ParameterValue>>({});
  const latest = useRef({ session, tabId, maxRows, continueOnError, onExecuted });
  latest.current = { session, tabId, maxRows, continueOnError, onExecuted };

  function askParameters(names: string[]): Promise<Record<string, ParameterValue> | null> {
    return new Promise((resolve) =>
      setPrompt({
        kind: "parameters",
        names,
        initial: lastParameters.current,
        resolve: (values) => {
          setPrompt(null);
          if (values) lastParameters.current = { ...lastParameters.current, ...values };
          resolve(values);
        },
      }),
    );
  }

  function confirmRisk(plan: RunPlan, mode: RunMode): Promise<boolean> {
    const analyze = mode.kind === "explain" && mode.analyze;
    const environment = latest.current.session.environment;
    if (!needsConfirmation(plan, environment) && !(analyze && plan.writes)) return Promise.resolve(true);
    return new Promise((resolve) =>
      setPrompt({
        kind: "confirm",
        reasons: plan.dangerous,
        production: environment === "production" && plan.writes,
        analyze,
        statements: plan.ranges.slice(0, PREVIEW_STATEMENTS).map((r) => r.text.trim()),
        resolve: (ok) => {
          setPrompt(null);
          resolve(ok);
        },
      }),
    );
  }

  /** A new run replaces the results; asks first when they hold unapplied row edits. */
  function confirmDiscard(): Promise<boolean> {
    if (!hasUnsavedResults(latest.current.tabId)) return Promise.resolve(true);
    return new Promise((resolve) =>
      setPrompt({
        kind: "discard",
        resolve: (ok) => {
          setPrompt(null);
          resolve(ok);
        },
      }),
    );
  }

  function labelFor(mode: RunMode, count: number): string {
    if (mode.kind === "explain") return t("database.query.label.explain");
    return count > 1 ? t("database.query.label.script", { count }) : t("database.query.label.run");
  }

  /** Marks the hook as running and returns the cancellation signal of the new run. */
  function startRun(): AbortSignal {
    const controller = new AbortController();
    controllerRef.current = controller;
    runningRef.current = true;
    setRunning(true);
    setStartedAt(Date.now());
    return controller.signal;
  }

  function endRun() {
    runningRef.current = false;
    setRunning(false);
    setStartedAt(null);
  }

  async function perform(prepared: PreparedStatement[], mode: RunMode, ddl: boolean) {
    const { session: current, maxRows: rows, continueOnError: keepGoing } = latest.current;
    const signal = startRun();
    setResults([]);
    try {
      const label = labelFor(mode, prepared.length);
      const out =
        mode.kind === "explain"
          ? await runExplain(current, prepared[0], mode.analyze, { maxRows: rows, label, signal })
          : await runStatements(current, prepared, {
              maxRows: rows,
              continueOnError: keepGoing && prepared.length > 1,
              label,
              signal,
              onProgress: setResults,
            });
      setResults(out);
      if (!out.length && signal.aborted) setNotice({ tone: "info", text: t("database.query.notice.cancelledQueued") });
      latest.current.onExecuted(out);
      if (ddl) invalidateCatalog(current.id);
    } finally {
      endRun();
    }
  }

  async function execute(ranges: EditorRange[], mode: RunMode = { kind: "statements" }) {
    if (runningRef.current) return;
    const current = latest.current.session;
    setNotice(null);
    if (!ranges.length) return setNotice({ tone: "info", text: t("database.query.notice.noStatement") });
    try {
      const plan = planRun(current.engine, mode.kind === "explain" ? ranges.slice(0, 1) : ranges);
      const explainOnly = mode.kind === "explain" && !mode.analyze;
      if (!explainOnly && plan.writes && !current.writable)
        return setNotice({ tone: "error", text: t("database.shared.readOnlyBlocked") });
      const values = plan.parameters.length ? await askParameters(plan.parameters) : {};
      if (!values) return;
      if (!explainOnly && !(await confirmRisk(plan, mode))) return;
      if (!(await confirmDiscard())) return;
      await perform(prepareStatements(plan, values), mode, plan.ddl && !explainOnly);
    } catch (error) {
      setNotice({ tone: "error", text: error instanceof Error ? error.message : String(error) });
    }
  }

  /** Re-runs a read-only result in place, e.g. "load all" or reload after edits. */
  async function rerun(result: ExecutedResult, rows: number = result.maxRows) {
    if (runningRef.current || !result.readOnly) return;
    const prepared: PreparedStatement = {
      text: result.statement,
      from: result.from,
      statement: result.bound,
      readOnly: true,
    };
    const signal = startRun();
    try {
      const [fresh] = await runStatements(latest.current.session, [prepared], {
        maxRows: Math.min(rows, MAX_ROWS_LIMIT),
        continueOnError: false,
        label: t("database.query.label.run"),
        signal,
      });
      if (fresh) setResults((prev) => prev.map((r) => (r.id === result.id ? { ...fresh, id: result.id } : r)));
    } finally {
      endRun();
    }
  }

  /**
   * Aborts the current run. Its statement is cancelled on the connection only
   * while its task holds the session queue; a run still waiting behind another
   * tab's work is just skipped, so that tab's statement keeps running.
   */
  function cancel() {
    const controller = controllerRef.current;
    if (!runningRef.current || !controller || controller.signal.aborted) return;
    controller.abort();
    cancelIfRunning(latest.current.session.id, controller.signal).catch((error: unknown) =>
      setNotice({ tone: "error", text: t("database.query.notice.cancelFailed", { error: String(error) }) }),
    );
  }

  return {
    results,
    running,
    startedAt,
    prompt,
    notice,
    setNotice,
    execute,
    rerun,
    cancel,
    isRunning: () => runningRef.current,
  };
}

export type QueryRunner = ReturnType<typeof useQueryRunner>;
