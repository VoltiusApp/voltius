import { dbToolCancel } from "@/services/database";
import type { PickedImportFile } from "@/services/importFile";
import { failed, isBusy, toError, useDatabaseStore, type DbSessionState } from "@/stores/databaseStore";

/** `staging`: a file picked on mobile is being copied where the tool can read it. */
export type ToolPhase = "idle" | "staging" | "inspecting" | "running" | "done" | "failed";

export interface ToolRunState<P, S> {
  phase: ToolPhase;
  progress: P | null;
  summary: S | null;
  error: Error | null;
  runId: string | null;
}

export interface ToolFile { path: string; name: string }

export interface FileToolState { file: ToolFile | null; phase: ToolPhase; error: Error | null }

export const RUN_SETTLED = { phase: "idle" as ToolPhase, summary: null, error: null, progress: null };

export const NO_RUN = { ...RUN_SETTLED, runId: null };

export const readingFile = (phase: ToolPhase) => phase === "staging" || phase === "inspecting";

/** Nothing else may change a tool while it runs or while its file is being staged. */
export const toolLocked = (state: { phase: ToolPhase } | undefined) => state?.phase === "running" || state?.phase === "staging";

/** The connection is held by something other than this tool's own run. */
export const busyElsewhere = (session: DbSessionState, phase: ToolPhase) => isBusy(session) && phase !== "running";

const PROGRESS_EVERY_MS = 100;

/** At most one call per interval; the latest skipped value lands at the interval's end. */
function throttled<P>(show: (progress: P) => void) {
  let last = 0;
  let latest: { progress: P } | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let closed = false;
  const flush = () => {
    timer = null;
    last = Date.now();
    if (latest && !closed) show(latest.progress);
    latest = null;
  };
  return {
    report: (progress: P) => {
      if (closed) return;
      latest = { progress };
      if (timer) return;
      const wait = PROGRESS_EVERY_MS - (Date.now() - last);
      if (wait <= 0) flush();
      else timer = setTimeout(flush, wait);
    },
    stop: () => {
      closed = true;
      if (timer) clearTimeout(timer);
      timer = null;
    },
  };
}

export const stopToolRun = async (state: { phase: ToolPhase; runId: string | null } | undefined) => {
  if (state?.phase !== "running" || !state.runId) return false;
  await dbToolCancel(state.runId).catch(() => {});
  return true;
};

/** Runs `work` for a tab unless one is still going there, e.g. while its save dialog is open. */
export function onePerTab() {
  const busy = new Map<string, Promise<void>>();
  return {
    going: (tabId: string) => busy.has(tabId),
    settled: (tabId: string): Promise<void> => busy.get(tabId) ?? Promise.resolve(),
    run: async (tabId: string, work: () => Promise<unknown>) => {
      if (busy.has(tabId)) return;
      let done = () => {};
      busy.set(tabId, new Promise<void>((resolve) => { done = () => resolve(); }));
      try {
        await work();
      } finally {
        busy.delete(tabId);
        done();
      }
    },
  };
}

export interface TabStates<T> {
  state: (tabId: string) => T | undefined;
  put: (tabId: string, change: Partial<T>) => void;
  /** False while the tool is locked: a change then would not be the one it uses. */
  edit: (tabId: string, change: (current: T) => Partial<T>) => boolean;
  cancel: (tabId: string) => Promise<void>;
  /** Drops the tab's state; true when it was running and its run was asked to stop. */
  dispose: (tabId: string) => Promise<boolean>;
}

export function tabRecords<T>(read: () => Record<string, T>, write: (all: Record<string, T>) => void, empty: T) {
  return {
    state: (tabId: string): T | undefined => read()[tabId],
    put: (tabId: string, change: Partial<T>) => write({ ...read(), [tabId]: { ...(read()[tabId] ?? empty), ...change } }),
    drop: (tabId: string) => {
      const { [tabId]: _, ...rest } = read();
      write(rest);
    },
  };
}

export function tabStates<T extends { phase: ToolPhase; runId: string | null }>(
  read: () => Record<string, T>, write: (all: Record<string, T>) => void, empty: T,
): TabStates<T> {
  const { state, put, drop } = tabRecords(read, write, empty);
  return {
    state,
    put,
    edit: (tabId, change) => {
      const current = state(tabId) ?? empty;
      if (toolLocked(current)) return false;
      put(tabId, { ...(current.phase === "inspecting" ? {} : RUN_SETTLED), ...change(current) });
      return true;
    },
    cancel: async (tabId) => {
      await stopToolRun(state(tabId));
    },
    dispose: async (tabId) => {
      const current = state(tabId);
      drop(tabId);
      return stopToolRun(current);
    },
  };
}

interface RunTabs<P, S> {
  state(tabId: string): { runId: string | null } | undefined;
  put(tabId: string, change: Partial<ToolRunState<P, S>>): void;
}

/**
 * Progress and outcome land only while the run id is still the tab's; null when the connection was busy.
 * `failure` turns an error into the one shown; by default it is the tab's own connection's.
 */
export async function runTool<P, S>(
  sessionId: string, tabId: string, database: string | null, tabs: RunTabs<P, S>,
  work: (runId: string, onProgress: (progress: P) => void) => Promise<S>,
  failure: (e: unknown) => Error = (e) => failed(sessionId, database, e),
): Promise<"done" | "failed" | null> {
  const session = useDatabaseStore.getState().sessions[sessionId];
  if (!session || isBusy(session)) return null;
  const runId = crypto.randomUUID();
  const live = () => tabs.state(tabId)?.runId === runId;
  tabs.put(tabId, { ...RUN_SETTLED, phase: "running", runId });
  useDatabaseStore.getState().setToolRunning(sessionId, tabId, true);
  const progress = throttled<P>((value) => { if (live()) tabs.put(tabId, { progress: value }); });
  try {
    const summary = await work(runId, progress.report);
    if (live()) tabs.put(tabId, { phase: "done", summary });
    return "done";
  } catch (e) {
    const error = failure(e);
    if (live()) tabs.put(tabId, { phase: "failed", error });
    return "failed";
  } finally {
    progress.stop();
    useDatabaseStore.getState().setToolRunning(sessionId, tabId, false);
  }
}

interface FileTabs<T extends FileToolState> {
  state(tabId: string): T | undefined;
  put(tabId: string, change: Partial<FileToolState>): void;
}

/** `settle` gets the outcome only while the tab still holds that file and the same `input`. */
export async function readPicked<T extends FileToolState, R>(
  tabs: FileTabs<T>, tabId: string, error: Error | null, input: (state: T) => unknown,
  read: (path: string, state: T) => Promise<R>, settle: (outcome: R | Error) => void,
) {
  const current = tabs.state(tabId);
  if (!current?.file) return;
  const { file } = current;
  const key = input(current);
  tabs.put(tabId, { phase: "inspecting", error });
  let outcome: R | Error;
  try {
    outcome = await read(file.path, current);
  } catch (e) {
    outcome = toError(e);
  }
  const now = tabs.state(tabId);
  if (now?.phase === "inspecting" && now.file === file && input(now) === key) settle(outcome);
}

interface PickHooks {
  choose: (onStaging: () => void) => Promise<PickedImportFile | null>;
  fresh: (file: ToolFile) => void;
  inspect: (error?: Error | null) => Promise<void>;
}

/** Files picked into tool tabs; a mobile pick is a staged copy, released when it is replaced or its tab goes. */
export function pickedFiles() {
  const held = new Map<string, PickedImportFile>();

  const release = async (tabId: string) => {
    const file = held.get(tabId);
    held.delete(tabId);
    await file?.release().catch(() => {});
  };

  const pick = async <T extends FileToolState>(tabs: FileTabs<T>, tabId: string, { choose, fresh, inspect }: PickHooks) => {
    if (toolLocked(tabs.state(tabId))) return;
    tabs.put(tabId, {});
    let staging = false;
    const staged = () => {
      if (!tabs.state(tabId) || toolLocked(tabs.state(tabId))) return;
      staging = true;
      tabs.put(tabId, { phase: "staging", error: null });
    };
    /** A staging dropped any read in flight, so the file kept is read again. */
    const unstaged = async (error: Error | null) => {
      const current = tabs.state(tabId);
      if (!current) return;
      if (!staging) {
        if (error) tabs.put(tabId, { error });
      } else if (current.file) {
        await inspect(error);
      } else {
        tabs.put(tabId, { phase: "idle", error });
      }
    };
    let file: PickedImportFile | null;
    try {
      file = await choose(staged);
    } catch (e) {
      await unstaged(toError(e));
      return;
    }
    if (!file) {
      await unstaged(null);
      return;
    }
    if (!tabs.state(tabId) || tabs.state(tabId)?.phase === "running") {
      await file.release().catch(() => {});
      return;
    }
    await release(tabId);
    held.set(tabId, file);
    fresh({ path: file.path, name: file.name });
    await inspect();
  };

  /** A file its run still reads is released once that run ends, through `ran`. */
  const dispose = async (tabs: { dispose: (tabId: string) => Promise<boolean> }, tabId: string) => {
    if (!(await tabs.dispose(tabId))) await release(tabId);
  };

  const ran = async (tabs: { state: (tabId: string) => unknown }, tabId: string) => {
    if (!tabs.state(tabId)) await release(tabId);
  };

  return { pick, dispose, ran };
}
