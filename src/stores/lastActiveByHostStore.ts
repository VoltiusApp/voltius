import { create } from "zustand";
import type { TerminalSession } from "@/types";
import { stackGroupKey } from "@/utils/titlebarItems";

interface LastActiveByHostState {
  byHost: Record<string, string>;
}

export const useLastActiveByHostStore = create<LastActiveByHostState>(() => ({ byHost: {} }));

/** Remember the last active session for each host stack and prune hosts that closed. */
export function touchLastActiveByHost(activeSession: TerminalSession | undefined, sessions: TerminalSession[]): void {
  useLastActiveByHostStore.setState((state) => {
    const liveHosts = new Set(sessions.map(stackGroupKey));
    const next: Record<string, string> = {};
    for (const [host, id] of Object.entries(state.byHost)) if (liveHosts.has(host)) next[host] = id;
    if (activeSession) next[stackGroupKey(activeSession)] = activeSession.id;
    const keys = Object.keys(next);
    const unchanged = keys.length === Object.keys(state.byHost).length && keys.every((k) => state.byHost[k] === next[k]);
    return unchanged ? state : { byHost: next };
  });
}

export function lastActiveSessionForHost(groupKey: string): string | undefined {
  return useLastActiveByHostStore.getState().byHost[groupKey];
}
