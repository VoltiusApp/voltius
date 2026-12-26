import { create } from "zustand";
import type { TerminalSession } from "@/types";
import type { WindowScope } from "@/stores/workspaceWindowScope";
import { stackGroupKey } from "@/utils/titlebarItems";

interface LastActiveByHostState {
  byWindow: Record<string, Record<string, string>>;
}

const MAIN_WINDOW_KEY = "main";

export const windowStateKey = (scope: WindowScope | null | undefined): string => scope?.id ?? MAIN_WINDOW_KEY;

export const useLastActiveByHostStore = create<LastActiveByHostState>(() => ({ byWindow: {} }));

/** Remember the last active session for each host stack in this window and prune closed hosts. */
export function touchLastActiveByHost(
  scope: WindowScope | null | undefined,
  activeSession: TerminalSession | undefined,
  sessions: TerminalSession[],
): void {
  const key = windowStateKey(scope);
  useLastActiveByHostStore.setState((state) => {
    const current = state.byWindow[key] ?? {};
    const liveHosts = new Set(sessions.map(stackGroupKey));
    const next: Record<string, string> = {};
    for (const [host, id] of Object.entries(current)) if (liveHosts.has(host)) next[host] = id;
    if (activeSession) next[stackGroupKey(activeSession)] = activeSession.id;
    const keys = Object.keys(next);
    const unchanged = keys.length === Object.keys(current).length && keys.every((k) => current[k] === next[k]);
    return unchanged ? state : { byWindow: { ...state.byWindow, [key]: next } };
  });
}

export function lastActiveSessionForHost(
  groupKey: string,
  scope: WindowScope | null | undefined,
): string | undefined {
  return useLastActiveByHostStore.getState().byWindow[windowStateKey(scope)]?.[groupKey];
}
