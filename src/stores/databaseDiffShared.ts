import type { DatabaseEngine } from "@/types";
import type { DbEndpoint } from "@/services/database";
import { backendErrorParams } from "@/services/backendErrors";
import { revealSession } from "@/services/tabActivation";
import type { DiffSides } from "@/lib/database/diffModel";
import { isMobileShell } from "@/utils/platform";
import i18n from "@/i18n";
import { failed, isBusy, toError, useDatabaseStore } from "@/stores/databaseStore";
import { revealMobileDatabase } from "@/stores/sessionStore";
import { onePerTab, toolLocked, type TabStates, type ToolPhase } from "@/stores/databaseToolRun";

type DiffTabState = DiffSides & { phase: ToolPhase; runId: string | null; actionError: Error | null };

export interface DiffEnds { source: DbEndpoint; target: DbEndpoint }

export interface DiffSideActions {
  setOther: (tabId: string, other: DbEndpoint | null) => void;
  swap: (tabId: string) => void;
  setSchema: (tabId: string, side: "tab" | "other", schema: string | null) => void;
}

export interface DiffToolActions<R> extends DiffSideActions {
  compare: (sessionId: string, tabId: string, database: string | null, run: R) => Promise<void>;
  saveSql: (tabId: string, fileName: string) => Promise<void>;
  openSql: (sessionId: string, tabId: string, target: DbEndpoint, tabName: string) => Promise<void>;
  cancel: (tabId: string) => Promise<void>;
  dispose: (tabId: string) => Promise<void>;
}

export function sideActions<T extends DiffTabState>(tabs: TabStates<T>, reset: (tabId: string) => Partial<T>): DiffSideActions {
  const change = (tabId: string, patch: (current: T) => Partial<DiffSides>) => {
    tabs.edit(tabId, (current) => ({ ...patch(current), actionError: null, ...reset(tabId) }) as Partial<T>);
  };
  return {
    setOther: (tabId: string, other: DbEndpoint | null) => change(tabId, () => ({ other, otherSchema: null })),
    swap: (tabId: string) => change(tabId, (current) => ({ swapped: !current.swapped })),
    setSchema: (tabId: string, side: "tab" | "other", schema: string | null) =>
      change(tabId, () => (side === "tab" ? { tabSchema: schema } : { otherSchema: schema })),
  };
}

/** Another session's connection, busy with a query of its own; the tab's own is checked by the run. */
function busyElsewhereThan(sessionId: string, ends: DiffEnds) {
  const { sessions } = useDatabaseStore.getState();
  return [ends.source, ends.target].some((end) => end.sessionId !== sessionId && !!sessions[end.sessionId] && isBusy(sessions[end.sessionId]));
}

/** A failure lands on the tab's connection only when the side it names is on the tab's session. */
export function diffFailed(sessionId: string, ends: DiffEnds, e: unknown): Error {
  const side = backendErrorParams(e)?.side;
  const end = side === "source" ? ends.source : side === "target" ? ends.target : null;
  return end?.sessionId === sessionId ? failed(sessionId, end.database, e) : toError(e);
}

export function onTarget(from: string, target: DbEndpoint, open: (engine: DatabaseEngine) => void) {
  const engine = useDatabaseStore.getState().sessions[target.sessionId]?.engine;
  if (!engine) throw new Error(i18n.t("database.diff.targetGone"));
  open(engine);
  if (target.sessionId === from) return;
  if (isMobileShell()) revealMobileDatabase(target.sessionId);
  else revealSession(target.sessionId);
}

export const openScript = (from: string, target: DbEndpoint, sql: string, tabName: string) => onTarget(from, target, (engine) => {
  useDatabaseStore.getState().draft(target.sessionId, engine, sql, "replace", { newTab: true, tabName, database: target.database ?? undefined });
});

interface ScriptTabs {
  state: (tabId: string) => { phase: ToolPhase } | undefined;
  put: (tabId: string, change: { actionError: Error | null }) => void;
}

/** Saving or opening a script holds the tab: a second one, or a new comparison, waits for it to end. */
export function diffActions(tabs: ScriptTabs) {
  const scripting = onePerTab();
  const script = (tabId: string, work: () => Promise<unknown>) => scripting.run(tabId, async () => {
    if (toolLocked(tabs.state(tabId))) return;
    tabs.put(tabId, { actionError: null });
    try {
      await work();
    } catch (e) {
      if (tabs.state(tabId)) tabs.put(tabId, { actionError: toError(e) });
    }
  });
  return {
    script,
    settled: scripting.settled,
    canCompare: (sessionId: string, tabId: string, ends: DiffEnds) =>
      !toolLocked(tabs.state(tabId)) && !scripting.going(tabId) && !busyElsewhereThan(sessionId, ends),
  };
}
