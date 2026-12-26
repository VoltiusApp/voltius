import type { TerminalSession, TerminalTransport } from "@/types";

const NOT_TERMINALS: ReadonlySet<TerminalSession["type"]> = new Set(["web", "database", "desktop", "editor"]);

export function isTerminalSession(session: Pick<TerminalSession, "type">): boolean {
  return !NOT_TERMINALS.has(session.type);
}

export function acceptsTerminalInput(session: Pick<TerminalSession, "type">): boolean {
  return session.type !== "multiplayer" && isTerminalSession(session);
}

export function isRunnableSession(s: Pick<TerminalSession, "status" | "type">): boolean {
  return s.status === "connected" && acceptsTerminalInput(s);
}

const TRANSPORTS: ReadonlySet<TerminalSession["type"]> = new Set<TerminalTransport>(["ssh", "local", "serial", "telnet"]);

/** A terminal with a transport of its own, as opposed to a guest's view or a pane. */
export function isTerminalTransport(type: TerminalSession["type"]): type is TerminalTransport {
  return TRANSPORTS.has(type);
}
