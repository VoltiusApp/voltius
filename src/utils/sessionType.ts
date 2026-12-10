import type { TerminalSession } from "@/types";

/** False for a web page, a database workspace or a remote desktop: those tabs show their own pane. */
export function isTerminalSession(session: Pick<TerminalSession, "type">): boolean {
  return session.type !== "web" && session.type !== "database" && session.type !== "desktop";
}

/** Whether typed input can be sent to this session: a multiplayer view takes none, nor does a tab without a terminal. */
export function acceptsTerminalInput(session: Pick<TerminalSession, "type">): boolean {
  return session.type !== "multiplayer" && isTerminalSession(session);
}

export function isRunnableSession(s: Pick<TerminalSession, "status" | "type">): boolean {
  return s.status === "connected" && acceptsTerminalInput(s);
}
