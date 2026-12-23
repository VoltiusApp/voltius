import type { Connection, TerminalSession } from "@/types";
import type { CredentialPlan } from "@/services/credentialPlan";
import { effectiveUsername } from "@/services/credentialScope";

export function needsConnectionOverlay(session: TerminalSession): boolean {
  if (session.type === "multiplayer") return false;
  return session.status === "connecting" || session.status === "error";
}

function formatUserAtHost(username: string, conn: Pick<Connection, "host" | "port">): string {
  return `${username}@${conn.host}:${conn.port}`;
}

export function sshOverlaySubtitle(conn: Pick<Connection, "username" | "host" | "port">, plan: CredentialPlan, skipPick = false): string {
  return formatUserAtHost(effectiveUsername(conn, skipPick ? { kind: "host" } : plan), conn);
}

export function sessionUserAtHost(session: Pick<TerminalSession, "connectedUsername"> | undefined, conn: Pick<Connection, "username" | "host" | "port">): string {
  return formatUserAtHost(session?.connectedUsername ?? conn.username, conn);
}
