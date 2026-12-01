import { useEffect } from "react";
import { usePermissions } from "@/hooks/usePermission";
import { useIdentityStore } from "@/stores/identityStore";
import { useTeamStore } from "@/stores/teamStore";
import { useVaultStore } from "@/stores/vaultStore";
import { canFromStoresAsync } from "@/services/permissionsFromStores";
import { resolveTeamIdFromCollections } from "@/services/resolveTeamId";
import { readSecretAt } from "@/services/secretRouting";
import type { Identity } from "@/types";
import type { Can } from "@/services/credentialScope";

function choices(
  scope: string,
  own: Identity[],
  shared: Record<string, Identity[]>,
  teams: { id: string }[],
  vaults: { id: string; teamId?: string }[],
  can: Can,
) {
  const ids: string[] = JSON.parse(scope);
  const items = ids.flatMap((vault) => {
    const team = resolveTeamIdFromCollections(vault, teams, vaults);
    const identities = team
      ? (shared[team] ?? [])
      : own.filter((i) => (i.vault_id || "personal") === vault);
    return identities
      .filter(
        (i) =>
          can("CONNECT", team ?? vault, i.id) &&
          can("VIEW_SECRETS", team ?? vault, i.id),
      )
      .map((i) => ({
        id: i.id,
        name: i.name || i.username,
        username: i.username,
        team,
      }));
  });
  return items.filter(
    (v, i) => items.findIndex((other) => other.id === v.id) === i,
  );
}

export function useDatabaseIdentities(
  scope: string,
  onError: (message: string) => void,
) {
  const own = useIdentityStore((s) => s.identities),
    shared = useIdentityStore((s) => s.teamIdentities),
    load = useIdentityStore((s) => s.loadIdentities);
  const teams = useTeamStore((s) => s.teams),
    vaults = useVaultStore((s) => s.vaults),
    can = usePermissions();
  useEffect(() => {
    let active = true;
    void load().catch((e) => {
      if (active) onError(String(e));
    });
    return () => {
      active = false;
    };
  }, [load, onError]);
  return choices(scope, own, shared, teams, vaults, can);
}

export async function identityPassword(scope: string, id: string) {
  const can = await canFromStoresAsync();
  const { identities, teamIdentities } = useIdentityStore.getState();
  const match = choices(
    scope,
    identities,
    teamIdentities,
    useTeamStore.getState().teams,
    useVaultStore.getState().vaults,
    can,
  ).find((i) => i.id === id);
  if (!match)
    throw Error(
      "This keychain identity is unavailable or you lack permission to use its password.",
    );
  const password = await readSecretAt(
    match.team,
    "identity:" + id + ":password",
  );
  if (!password)
    throw Error("This keychain identity has no available password.");
  return password;
}
