import type { TerminalSession } from "@/types";

export function isTerminalSession(session: Pick<TerminalSession, "type">): boolean {
  return session.type !== "web" && session.type !== "database" && session.type !== "desktop";
}

export function acceptsTerminalInput(session: Pick<TerminalSession, "type">): boolean {
  return session.type !== "multiplayer" && isTerminalSession(session);
}

export function isRunnableSession(s: Pick<TerminalSession, "status" | "type">): boolean {
  return s.status === "connected" && acceptsTerminalInput(s);
}
