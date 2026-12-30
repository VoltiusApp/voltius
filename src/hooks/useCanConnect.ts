import { useCallback, useMemo } from "react";
import type { Connection } from "@/types";
import { useAllConnections } from "@/hooks/useAllConnections";
import { usePermissions } from "@/hooks/usePermission";
import { useTeamStore } from "@/stores/teamStore";
import { useVaultStore } from "@/stores/vaultStore";
import { resolveTeamIdFromCollections } from "@/services/resolveTeamId";

type Target = Pick<Connection, "id" | "vault_id">;

export function useConnectCheck(): (connection: Target) => boolean {
  const can = usePermissions();
  const teams = useTeamStore((s) => s.teams);
  const vaults = useVaultStore((s) => s.vaults);
  return useCallback((connection) => {
    const teamId = resolveTeamIdFromCollections(connection.vault_id, teams, vaults);
    return !teamId || can("CONNECT", teamId, connection.id);
  }, [can, teams, vaults]);
}

export function useCanConnect(connection: Target): boolean {
  return useConnectCheck()(connection);
}

/** Every host the user may open, across all vaults. */
export function useConnectableHosts(): Connection[] {
  const connections = useAllConnections();
  const mayConnect = useConnectCheck();
  return useMemo(() => connections.filter(mayConnect), [connections, mayConnect]);
}
