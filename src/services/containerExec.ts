import { invoke } from "@/lib/invoke";
import { dockerEngineFor } from "@/services/dockerEngine";
import type { ContainerExec, ContainerTarget, KubernetesPodRef, TerminalSession } from "@/types";

type DockerContainerTarget = Extract<ContainerTarget, { kind: "docker" }>;

function dockerTarget(containerId: string, lxcVmid: number | undefined, connectionId: string | undefined): DockerContainerTarget {
  const engine = dockerEngineFor(connectionId);
  return { kind: "docker", containerId, lxcVmid, ...(engine && { engine }) };
}

export function containerExecOpen(sessionId: string, viaSessionId: string, target: ContainerTarget): Promise<void> {
  return invoke<void>("container_exec_open", { sessionId, viaSessionId, target });
}

export function containerTargetOf(exec: ContainerExec, connectionId?: string): ContainerTarget {
  switch (exec.kind) {
    case "lxc":
      return { kind: "lxc", vmid: exec.vmid };
    case "docker":
      return dockerTarget(exec.containerId, exec.lxcVmid, connectionId);
    case "kubernetes":
      return { kind: "kubernetes", namespace: exec.namespace, pod: exec.pod, container: exec.container, lxcVmid: exec.lxcVmid };
  }
}

/** A docker or kubectl exec opened from a container tab runs in the LXC that tab is in. */
function lxcOf(via: TerminalSession | undefined): number | undefined {
  const exec = via?.containerExec;
  return exec?.kind === "lxc" ? exec.vmid : exec?.lxcVmid;
}

export function dockerTargetFrom(
  via: TerminalSession | undefined,
  containerId: string,
): DockerContainerTarget {
  return dockerTarget(containerId, lxcOf(via), via?.connectionId);
}

export function kubernetesTargetFrom(
  via: TerminalSession | undefined,
  pod: KubernetesPodRef,
): Extract<ContainerTarget, { kind: "kubernetes" }> {
  return { kind: "kubernetes", ...pod, lxcVmid: lxcOf(via) };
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

export function kubernetesExecLabel(pod: KubernetesPodRef): string {
  return `exec: ${pod.pod}/${pod.container}`;
}
