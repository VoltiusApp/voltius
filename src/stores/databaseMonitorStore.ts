import { useEffect, useMemo } from "react";
import { create } from "zustand";
import {
  dbEndSession, dbMonitorClose, dbServerActivity, endTarget, type DbEndMode, type DbEndOutcome, type DbServerActivity, type DbServerSession,
} from "@/services/database";
import { endBlocked, monitorPrefs, type MonitorContext, type MonitorPrefs } from "@/lib/database/monitorModel";
import { registerToolDisposer } from "@/stores/databaseTools";
import { tabRecords } from "@/stores/databaseToolRun";
import { toError, transactionLost, useDatabaseStore, type DbSessionState } from "@/stores/databaseStore";
import { useSessionStore } from "@/stores/sessionStore";

export interface MonitorState {
  activity: DbServerActivity | null;
  updatedAt: number | null;
  loading: boolean;
  error: Error | null;
}

export const NO_MONITOR: MonitorState = Object.freeze<MonitorState>({ activity: null, updatedAt: null, loading: false, error: null });

interface DatabaseMonitorStore {
  monitors: Record<string, MonitorState>;
  watch: (sessionId: string, tabId: string) => void;
  refresh: (tabId: string) => Promise<void>;
  setPrefs: (sessionId: string, tabId: string, change: Partial<MonitorPrefs>) => void;
  end: (tabId: string, row: DbServerSession, mode: DbEndMode, ctx: MonitorContext) => Promise<DbEndOutcome | null>;
  dispose: (tabId: string) => Promise<void>;
}

interface Poller {
  sessionId: string;
  timer: ReturnType<typeof setTimeout> | null;
  loading: Promise<void> | null;
  again: boolean;
  live: boolean;
  disposed: boolean;
}

const pollers = new Map<string, Poller>();
const closing = new Map<string, Promise<void>>();

const monitorTabIn = (sessions: Record<string, DbSessionState>, sessionId: string, tabId: string) => {
  const tab = sessions[sessionId]?.tabs.find((t) => t.id === tabId);
  return tab?.tool?.kind === "monitor" ? tab : undefined;
};

const monitorTab = (sessionId: string, tabId: string) => monitorTabIn(useDatabaseStore.getState().sessions, sessionId, tabId);

const prefsOf = (sessionId: string, tabId: string) => monitorPrefs(monitorTab(sessionId, tabId)?.tool?.monitor);

const onScreen = (sessionId: string, tabId: string) => {
  const { activeSessionId, sessions } = useSessionStore.getState();
  return useDatabaseStore.getState().sessions[sessionId]?.activeTabId === tabId
    && activeSessionId === sessionId
    && sessions.some((s) => s.id === sessionId && s.status === "connected")
    && document.visibilityState === "visible";
};

const stopTimer = (p: Poller) => {
  if (p.timer) clearTimeout(p.timer);
  p.timer = null;
};

export const useDatabaseMonitorStore = create<DatabaseMonitorStore>()((set, get) => {
  const { state, put, drop } = tabRecords<MonitorState>(() => get().monitors, (monitors) => set({ monitors }), NO_MONITOR);

  const arm = (tabId: string, p: Poller) => {
    stopTimer(p);
    if (p.disposed || !p.live || p.loading) return;
    const seconds = prefsOf(p.sessionId, tabId).interval;
    if (seconds) p.timer = setTimeout(() => void load(tabId, p), seconds * 1000);
  };

  const fetchActivity = async (tabId: string, p: Poller) => {
    await closing.get(p.sessionId);
    if (p.disposed) return;
    put(tabId, { loading: true });
    try {
      const activity = await dbServerActivity(p.sessionId);
      if (!p.disposed) put(tabId, { activity, updatedAt: Date.now(), loading: false, error: null });
    } catch (e) {
      if (!p.disposed) put(tabId, { loading: false, error: toError(e) });
    }
  };

  const load = (tabId: string, p: Poller): Promise<void> => {
    if (p.disposed) return Promise.resolve();
    if (p.loading) {
      p.again = true;
      return p.loading;
    }
    stopTimer(p);
    p.loading = fetchActivity(tabId, p).finally(() => {
      p.loading = null;
      if (p.again && !p.disposed) {
        p.again = false;
        void load(tabId, p);
      } else {
        arm(tabId, p);
      }
    });
    return p.loading;
  };

  const sync = () => {
    for (const [tabId, p] of pollers) {
      const live = onScreen(p.sessionId, tabId);
      if (live === p.live) continue;
      p.live = live;
      if (!live) stopTimer(p);
      else if (prefsOf(p.sessionId, tabId).interval || !state(tabId)?.activity) void load(tabId, p);
    }
  };

  useDatabaseStore.subscribe(sync);
  useSessionStore.subscribe(sync);
  if (typeof document !== "undefined") document.addEventListener("visibilitychange", sync);

  return {
    monitors: {},

    watch: (sessionId, tabId) => {
      if (!pollers.has(tabId) && monitorTab(sessionId, tabId)) {
        pollers.set(tabId, { sessionId, timer: null, loading: null, again: false, live: false, disposed: false });
      }
      sync();
    },

    refresh: async (tabId) => {
      const p = pollers.get(tabId);
      if (p) await load(tabId, p);
    },

    setPrefs: (sessionId, tabId, change) => {
      if (!monitorTab(sessionId, tabId)) return;
      useDatabaseStore.getState().setToolOptions(sessionId, tabId, { monitor: { ...prefsOf(sessionId, tabId), ...change } });
      const p = pollers.get(tabId);
      if (p && change.interval !== undefined) arm(tabId, p);
    },

    end: async (tabId, row, mode, ctx) => {
      const p = pollers.get(tabId);
      if (!p || endBlocked(row, mode, ctx)) return null;
      const { outcome, workspace } = await dbEndSession(p.sessionId, endTarget(row), mode).catch((e: unknown) => {
        throw toError(e);
      });
      if (workspace) transactionLost(p.sessionId, workspace.database);
      if (outcome !== "notSupported") void load(tabId, p);
      return outcome;
    },

    dispose: async (tabId) => {
      const p = pollers.get(tabId);
      drop(tabId);
      if (!p) return;
      p.disposed = true;
      stopTimer(p);
      pollers.delete(tabId);
      // The Rust side reopens the monitor connection for a refresh still running, so it closes after that one.
      await p.loading;
      if ([...pollers.values()].some((other) => other.sessionId === p.sessionId)) return;
      const closed = dbMonitorClose(p.sessionId).catch(() => {});
      closing.set(p.sessionId, closed);
      await closed;
      if (closing.get(p.sessionId) === closed) closing.delete(p.sessionId);
    },
  };
});

export const useMonitorState = (tabId: string): MonitorState => useDatabaseMonitorStore((s) => s.monitors[tabId] ?? NO_MONITOR);

export function useMonitorPrefs(sessionId: string, tabId: string): MonitorPrefs {
  const saved = useDatabaseStore((s) => monitorTabIn(s.sessions, sessionId, tabId)?.tool?.monitor);
  return useMemo(() => monitorPrefs(saved), [saved]);
}

export function useMonitor(sessionId: string, tabId: string) {
  const watch = useDatabaseMonitorStore((s) => s.watch);
  useEffect(() => watch(sessionId, tabId), [watch, sessionId, tabId]);
  return { state: useMonitorState(tabId), prefs: useMonitorPrefs(sessionId, tabId) };
}

registerToolDisposer("monitor", (tabId) => useDatabaseMonitorStore.getState().dispose(tabId));
