import type { Connection, TerminalSession } from "@/types";
import type { CredentialPlan } from "@/services/credentialPlan";
import { effectiveUsername } from "@/services/credentialScope";
import { trustProxyCommandAndRetry } from "@/services/proxyCommandTrust";

export function needsConnectionOverlay(session: TerminalSession): boolean {
  if (session.type === "multiplayer") return false;
  return session.status === "connecting" || session.status === "error";
}

export function sshOverlaySubtitle(conn: Pick<Connection, "username" | "host" | "port">, plan: CredentialPlan, skipPick = false): string {
  return `${effectiveUsername(conn, skipPick ? { kind: "host" } : plan)}@${conn.host}:${conn.port}`;
}

export function sessionUserAtHost(session: Pick<TerminalSession, "connectedUsername"> | undefined, conn: Pick<Connection, "username" | "host">): string {
  return `${session?.connectedUsername ?? conn.username}@${conn.host}`;
}

/**
 * The overlay's offer to allow the proxy command this session was refused: the
 * command comes from the refusal itself, so the button allows exactly what the
 * overlay shows.
 */
export function proxyCommandPromptOf(
  session: Pick<TerminalSession, "type" | "errorCode" | "errorParams">,
  retry: () => unknown,
): { command: string; allow: () => void } | undefined {
  const command = session.errorParams?.command;
  if (session.type !== "ssh" || session.errorCode !== "proxy-command-not-trusted" || !command) return undefined;
  return { command, allow: () => void trustProxyCommandAndRetry(command, retry) };
}
