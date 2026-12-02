// State machine for one long-running tool operation: progress, cancellation
// and error capture. Cancel aborts the signal (checked between steps, and a
// queued task that has not started yet is skipped) and interrupts the
// statement on the connection, but only while this task holds the session.
import { useCallback, useEffect, useRef, useState } from "react";
import { cancelIfRunning } from "../sessionActions";
import { errorMessage } from "./toolActions";

export interface TaskProgress {
  /** 0..1, or null when the total is unknown. */
  value: number | null;
  label?: string;
  detail?: string;
}

export type TaskStatus = "idle" | "running" | "done" | "error" | "cancelled";

export interface TaskContext {
  /** Pass it to `track` / `trackedRead` / `executeStatements` so Cancel can reach the work. */
  signal: AbortSignal;
  report: (progress: TaskProgress) => void;
}

/**
 * `interruptIds` lists the sessions whose running statement Cancel (or
 * closing the tool) may interrupt. The statement is cancelled only while this
 * task's own queued work (tracked with the task's signal) runs there; work of
 * other tabs is never interrupted.
 */
export function useToolTask<T>(interruptIds: readonly string[] = []) {
  const [status, setStatus] = useState<TaskStatus>("idle");
  const [progress, setProgress] = useState<TaskProgress>({ value: null });
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<T | null>(null);
  const [cancelling, setCancelling] = useState(false);
  const controller = useRef<AbortController | null>(null);
  const mounted = useRef(true);
  const interruptRef = useRef(interruptIds);

  useEffect(() => {
    interruptRef.current = interruptIds;
  }, [interruptIds]);

  /** Aborts the current run and interrupts its statement where it holds a session. */
  const abort = useCallback((): boolean => {
    const own = controller.current;
    if (!own || own.signal.aborted) return false;
    own.abort();
    // Best effort: the statement may have finished in the meantime, and the
    // abort signal already stops the task at its next step.
    for (const id of interruptRef.current) void cancelIfRunning(id, own.signal).catch(() => undefined);
    return true;
  }, []);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      abort();
    };
  }, [abort]);

  const run = useCallback(async (work: (ctx: TaskContext) => Promise<T>): Promise<T | null> => {
    controller.current?.abort();
    const own = new AbortController();
    controller.current = own;
    setStatus("running");
    setError(null);
    setCancelling(false);
    setProgress({ value: null });
    const report = (next: TaskProgress) => {
      if (mounted.current && controller.current === own) setProgress(next);
    };
    try {
      const value = await work({ signal: own.signal, report });
      if (!mounted.current || controller.current !== own) return value;
      setResult(value);
      setStatus(own.signal.aborted ? "cancelled" : "done");
      return value;
    } catch (e) {
      if (mounted.current && controller.current === own) {
        setStatus(own.signal.aborted ? "cancelled" : "error");
        if (!own.signal.aborted) setError(errorMessage(e));
      }
      return null;
    } finally {
      if (mounted.current && controller.current === own) setCancelling(false);
    }
  }, []);

  const cancel = useCallback(() => {
    if (abort()) setCancelling(true);
  }, [abort]);

  const reset = useCallback(() => {
    controller.current?.abort();
    controller.current = null;
    setStatus("idle");
    setError(null);
    setResult(null);
    setProgress({ value: null });
  }, []);

  return {
    status,
    running: status === "running",
    progress,
    error,
    setError,
    result,
    cancelling,
    run,
    cancel,
    reset,
  };
}

export type ToolTask<T> = ReturnType<typeof useToolTask<T>>;
