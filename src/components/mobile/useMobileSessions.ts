import { useMemo } from "react";
import { useLayoutStore } from "@/stores/layoutStore";
import { useSessionStore } from "@/stores/sessionStore";
import { sessionsPinnedFirst } from "@/services/tabLock";
import type { TerminalSession } from "@/types";

const inTerminalTab = (s: TerminalSession) => s.type !== "database";

export function mobileSessions(sessions: TerminalSession[]): TerminalSession[] {
  return sessionsPinnedFirst(sessions.filter(inTerminalTab));
}

export function useMobileSessionCount(): number {
  return useSessionStore((s) => s.sessions.filter(inTerminalTab).length);
}

export function useMobileSessions(): TerminalSession[] {
  const sessions = useSessionStore((s) => s.sessions);
  const pinnedKeys = useLayoutStore((s) => s.pinnedKeys);
  return useMemo(() => mobileSessions(sessions), [sessions, pinnedKeys]);
}
