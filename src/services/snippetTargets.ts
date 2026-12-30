import i18n from "@/i18n";
import { resolveTeamIdFromCollections } from "@/services/resolveTeamId";
import { useTeamStore } from "@/stores/teamStore";
import { useVaultStore } from "@/stores/vaultStore";
import type { Connection, Snippet } from "@/types";
import { connectionDisplayName } from "@/utils/connectionDisplayName";
import { isShellHost } from "@/utils/connectionType";

const NAMES_SHOWN = 3;

type Targeted = Pick<Snippet, "targets"> & { vault_id?: string };

const teamOf = (o: { vault_id?: string }): string | null =>
  resolveTeamIdFromCollections(o.vault_id, useTeamStore.getState().teams, useVaultStore.getState().vaults);

/** An empty list counts: with its last host removed, a snippet is blocked, not free to run anywhere. */
export const hasSavedTargets = ({ targets }: Targeted): boolean => !!targets;

const isTarget = ({ targets }: Targeted, c: Connection): boolean =>
  !!targets && (targets.connection_ids.includes(c.id) || c.tags.some((tag) => targets.tags.includes(tag)));

/** A team snippet reaches its team's hosts only, so a tag never picks up a teammate's own hosts. */
export function savedTargetHosts(snippet: Targeted, connections: Connection[]): Connection[] {
  const team = teamOf(snippet);
  return connections.filter((c) => !c.deleted_at && isShellHost(c) && isTarget(snippet, c) && (!team || teamOf(c) === team));
}

export function hostNames(hosts: Connection[]): string {
  const names = hosts.slice(0, NAMES_SHOWN).map(connectionDisplayName).join(", ");
  return hosts.length > NAMES_SHOWN ? i18n.t("snippets.targets.andMore", { names, count: hosts.length - NAMES_SHOWN }) : names;
}

/** Why the snippet may not run on this host, or null when it may. */
export function targetBlock(snippet: Targeted, connectionId: string | undefined, connections: Connection[]): string | null {
  if (!hasSavedTargets(snippet)) return null;
  const hosts = savedTargetHosts(snippet, connections);
  if (hosts.length === 0) return i18n.t("snippets.targets.noneLeft");
  return hosts.some((c) => c.id === connectionId) ? null : i18n.t("snippets.targets.onlyOn", { hosts: hostNames(hosts) });
}
