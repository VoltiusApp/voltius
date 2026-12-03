import { interactionWindow } from "@/stores/workspaceWindowScope";
import { useTeamSessionStore } from "@/stores/teamSessionStore";
import { addSession, mainSessionStore } from "@/stores/sessionStore";
import { showTerminalNav } from "@/services/terminalNav";
import i18n from "@/i18n";
import { resolveJoinInput } from "@/services/resolveJoinInput";
import { refuseOrThrow } from "@/services/previewGuard";

export interface JoinTeamSessionParams {
  sessionId: string;
  connectionName: string;
  inviteToken?: string;
}

/**
 * Joins a shared multiplayer session, gives it a terminal tab (so
 * MultiplayerBar, keyed off a sessionStore id, has something to key off of),
 * and switches to the terminal nav. Shared by every join-then-open-tab call
 * site: TeamSessions, OmniSearch's team-session and join-code items, and the
 * notification inbox's session-shared action.
 */
export async function joinTeamSessionAndOpenTab(params: JoinTeamSessionParams, scope = interactionWindow()): Promise<string> {
  const localSessionId = await useTeamSessionStore
    .getState()
    .joinSession(
      params.sessionId,
      () => {}, // onControlUpdate — handled by MultiplayerBar
      params.inviteToken,
    );

  addSession(mainSessionStore.setState, {
    id: localSessionId,
    connectionId: params.sessionId,
    connectionName: params.connectionName,
    status: "connected",
    type: "multiplayer",
  }, {}, scope);
  showTerminalNav(scope);

  return localSessionId;
}

export async function joinSessionByCode(code: string): Promise<string> {
  const scope = interactionWindow();
  refuseOrThrow();
  const { sessionId, inviteToken } = await resolveJoinInput(code);
  return joinTeamSessionAndOpenTab({ sessionId, inviteToken, connectionName: i18n.t("hosts.teamSessions.sharedTerminalFallback") }, scope);
}
