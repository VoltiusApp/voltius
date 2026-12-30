import i18n from "@/i18n";
import { resolveTeamIdFromCollections } from "@/services/resolveTeamId";
import { useTeamStore } from "@/stores/teamStore";
import { useVaultStore } from "@/stores/vaultStore";
import type { Connection, Snippet, SnippetTargetTag } from "@/types";
import { connectionDisplayName } from "@/utils/connectionDisplayName";
import { isShellHost } from "@/utils/connectionType";

const NAMES_SHOWN = 3;

type Targeted = Pick<Snippet, "targets"> & { vault_id?: string };

const teamOf = (o: { vault_id?: string }): string | null =>
  resolveTeamIdFromCollections(o.vault_id, useTeamStore.getState().teams, useVaultStore.getState().vaults);

/** An empty list counts: with its last host removed, a snippet is blocked, not free to run anywhere. */
export const hasSavedTargets = ({ targets }: Targeted): boolean => !!targets;

/** The vault an object lives in, by the team's id when the vault is shared. */
export const vaultIdOf = (o: { vault_id?: string }): string => teamOf(o) ?? o.vault_id ?? "personal";

const tagKey = (vaultId: string, tag: string) => `${vaultId}/${tag}`;

export const vaultIdOfTag = ({ vault_id }: SnippetTargetTag, snippet: Targeted): string => vaultIdOf({ vault_id: vault_id ?? snippet.vault_id });

/** Names a tag together with its vault. */
export const targetTagKey = (target: SnippetTargetTag, snippet: Targeted): string => tagKey(vaultIdOfTag(target, snippet), target.tag);

/** The hosts a snippet's targets may name: a team snippet reaches its team's hosts only, as teammates see no others. */
export function targetableHosts(snippet: Targeted, connections: Connection[]): Connection[] {
  const team = teamOf(snippet);
  return connections.filter((c) => !c.deleted_at && isShellHost(c) && (!team || teamOf(c) === team));
}

export function savedTargetHosts(snippet: Targeted, connections: Connection[]): Connection[] {
  const { targets } = snippet;
  if (!targets) return [];
  const tags = new Set(targets.tags.map((tag) => targetTagKey(tag, snippet)));
  return targetableHosts(snippet, connections).filter((c) =>
    targets.connection_ids.includes(c.id) || c.tags.some((tag) => tags.has(tagKey(vaultIdOf(c), tag))));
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
