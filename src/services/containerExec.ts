import { invoke } from "@/lib/invoke";
import type { ContainerExec, ContainerTarget, TerminalSession } from "@/types";

export function containerExecOpen(sessionId: string, viaSessionId: string, target: ContainerTarget): Promise<void> {
  return invoke<void>("container_exec_open", { sessionId, viaSessionId, target });
}

export function containerTargetOf(exec: ContainerExec): ContainerTarget {
  return exec.kind === "lxc"
    ? { kind: "lxc", vmid: exec.vmid }
    : { kind: "docker", containerId: exec.containerId, lxcVmid: exec.lxcVmid };
}

/** A docker exec opened from a container tab reaches the daemon that tab's LXC runs. */
export function dockerTargetFrom(
  via: TerminalSession | undefined,
  containerId: string,
): Extract<ContainerTarget, { kind: "docker" }> {
  const exec = via?.containerExec;
  return { kind: "docker", containerId, lxcVmid: exec?.kind === "lxc" ? exec.vmid : exec?.lxcVmid };
}

/** Tabs on `session`'s host whose connection may carry its container shell, parent first. A tab
 *  still marked dropped may already be back on a new connection, and a dead one fails fast. */
export function carriersOf(session: TerminalSession, sessions: TerminalSession[]): string[] {
  const parentId = session.containerExec?.parentSessionId;
  const rank = (s: TerminalSession) => (s.id === parentId ? 2 : 0) + (s.status === "connected" ? 1 : 0);
  return sessions
    .filter((s) => s.id !== session.id && s.type === "ssh" && s.connectionId === session.connectionId)
    .sort((a, b) => rank(b) - rank(a))
    .map((s) => s.id);
}

export function dockerExecLabel(containerId: string, containerName?: string): string {
  return `exec: ${containerName || containerId.slice(0, 12)}`;
}
