import { sessionWindowScope } from "@/stores/terminalWindowStore";
import { interactionWindow } from "@/stores/workspaceWindowScope";
import { addSession, mainSessionStore } from "@/stores/sessionStore";
import { containerExecOpen, dockerTargetFrom } from "@/services/containerExec";
import type { ContainerExec, ContainerTarget } from "@/types";

/** Registers an opened container exec session (docker exec, `pct exec`) as a
 * connected terminal tab, the bookkeeping `useSessionStore`'s connect flows do. */
export async function registerExecSession(
  execSessionId: string,
  connectionName: string,
  containerExec: ContainerExec,
  scope = interactionWindow() ?? sessionWindowScope(containerExec.parentSessionId),
): Promise<void> {
  const parent = mainSessionStore.getState().sessions.find((s) => s.id === containerExec.parentSessionId);
  addSession(mainSessionStore.setState, {
    id: execSessionId,
    connectionId: parent?.connectionId ?? "",
    connectionName,
    status: "connecting",
    type: "ssh",
    containerExec,
    connectedUsername: parent?.connectedUsername,
  }, {}, scope);
  await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
  mainSessionStore.setState((s) => ({
    sessions: s.sessions.map((sess) =>
      sess.id === execSessionId ? { ...sess, status: "connected" as const } : sess,
    ),
  }));
}

export async function openContainerExec(viaSessionId: string, target: ContainerTarget, label: string): Promise<string> {
  const scope = interactionWindow() ?? sessionWindowScope(viaSessionId);
  const id = crypto.randomUUID();
  await containerExecOpen(id, viaSessionId, target);
  await registerExecSession(id, label, { ...target, parentSessionId: viaSessionId }, scope);
  return id;
}

export function connectionIdOf(sessionId: string): string | undefined {
  return mainSessionStore.getState().sessions.find((s) => s.id === sessionId)?.connectionId || undefined;
}

export function openDockerExec(viaSessionId: string, containerId: string, label: string): Promise<string> {
  const via = mainSessionStore.getState().sessions.find((s) => s.id === viaSessionId);
  return openContainerExec(viaSessionId, dockerTargetFrom(via, containerId), label);
}
