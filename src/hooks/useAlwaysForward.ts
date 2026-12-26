import { useCallback } from "react";
import { usePermissions } from "@/hooks/usePermission";
import { notifyFailure } from "@/services/detectedPorts";
import { forwardAllPorts } from "@/services/portForwardingTunnels";
import { isTeamConnection } from "@/services/teamConnectionIds";
import { findAnyConnection, patchConnection } from "@/stores/connectionStore";
import { resolveHostDetectedPorts } from "@/stores/connectivitySettingsStore";
import { useSessionStore } from "@/stores/sessionStore";

export type AlwaysForward = (() => Promise<void>) | undefined;

/** For a session: makes its host forward detected ports from now on. Undefined where the host can't be changed, or is shared with a team. */
export function useAlwaysForward(): (sessionId: string) => AlwaysForward {
  const can = usePermissions();
  return useCallback((sessionId) => {
    const session = useSessionStore.getState().sessions.find((s) => s.id === sessionId);
    const connection = session && findAnyConnection(session.connectionId);
    if (!connection || !can("EDIT_CONNECTIONS", connection.vault_id ?? "personal", connection.id)) return undefined;
    if (isTeamConnection(connection.id)) return undefined;
    if (resolveHostDetectedPorts("auto") !== "auto") return undefined;
    return () => notifyFailure(async () => {
      await patchConnection(findAnyConnection(connection.id) ?? connection, { detected_ports: "auto" });
      await forwardAllPorts(sessionId);
    });
  }, [can]);
}
