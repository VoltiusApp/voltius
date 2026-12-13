import type { Connection, Folder, Identity, PortForwardingRule, Snippet, SshKey } from "@/types";
import type { TeamObjectType } from "@/services/teamObjects";
import type { Orderable } from "@/utils/orderKeys";
import { useConnectionStore } from "@/stores/connectionStore";
import { useIdentityStore } from "@/stores/identityStore";
import { useKeyStore } from "@/stores/keyStore";
import { useFolderStore } from "@/stores/folderStore";
import { useSnippetStore } from "@/stores/snippetStore";
import { useSnippetFolderStore } from "@/stores/snippetFolderStore";
import { usePortForwardingStore } from "@/stores/portForwardingStore";
import { findTeamEntry, saveStampedTeamObject, type StampedTeamObject, type TeamMap } from "@/stores/teamVaultMap";

export type StoredObject = Orderable & StampedTeamObject;

export interface ObjectStore {
  personal(): StoredObject[];
  team(): TeamMap<StoredObject>;
  setTeam(teamId: string, items: StoredObject[]): void;
  reload(): Promise<void>;
  syncType?: string;
}

export const teamObjectStores: Record<TeamObjectType, ObjectStore> = {
  connection: {
    personal: () => useConnectionStore.getState().connections,
    team: () => useConnectionStore.getState().teamConnections,
    setTeam: (teamId, items) => useConnectionStore.getState().setTeamConnections(teamId, items as Connection[]),
    reload: () => useConnectionStore.getState().loadConnections(),
    syncType: "connection",
  },
  identity: {
    personal: () => useIdentityStore.getState().identities,
    team: () => useIdentityStore.getState().teamIdentities,
    setTeam: (teamId, items) => useIdentityStore.getState().setTeamIdentities(teamId, items as Identity[]),
    reload: () => useIdentityStore.getState().loadIdentities(),
    syncType: "identity",
  },
  key: {
    personal: () => useKeyStore.getState().keys,
    team: () => useKeyStore.getState().teamKeys,
    setTeam: (teamId, items) => useKeyStore.getState().setTeamKeys(teamId, items as SshKey[]),
    reload: () => useKeyStore.getState().loadKeys(),
    syncType: "key",
  },
  folder: {
    personal: () => useFolderStore.getState().folders,
    team: () => useFolderStore.getState().teamFolders,
    setTeam: (teamId, items) => useFolderStore.getState().setTeamFolders(teamId, items as Folder[]),
    reload: () => useFolderStore.getState().loadFolders(),
    syncType: "folder",
  },
  snippet: {
    personal: () => useSnippetStore.getState().snippets,
    team: () => useSnippetStore.getState().teamSnippets,
    setTeam: (teamId, items) => useSnippetStore.getState().setTeamSnippets(teamId, items as Snippet[]),
    reload: () => useSnippetStore.getState().loadSnippets(),
  },
  snippet_folder: {
    personal: () => useSnippetFolderStore.getState().folders,
    team: () => useSnippetFolderStore.getState().teamSnippetFolders,
    setTeam: (teamId, items) => useSnippetFolderStore.getState().setTeamSnippetFolders(teamId, items as Folder[]),
    reload: () => useSnippetFolderStore.getState().loadFolders(),
  },
  port_forwarding_rule: {
    personal: () => usePortForwardingStore.getState().rules,
    team: () => usePortForwardingStore.getState().teamRules,
    setTeam: (teamId, items) => usePortForwardingStore.getState().setTeamRules(teamId, items as PortForwardingRule[]),
    reload: () => usePortForwardingStore.getState().loadRules(),
    syncType: "port-forwarding-rule",
  },
};

export interface PartitionedObjects {
  personalIds: string[];
  byTeam: Map<string, StoredObject[]>;
  found: Map<string, StoredObject>;
}

export function partitionObjects(objectType: TeamObjectType, ids: string[]): PartitionedObjects {
  const store = teamObjectStores[objectType];
  const personal = store.personal();
  const team = store.team();
  const result: PartitionedObjects = { personalIds: [], byTeam: new Map(), found: new Map() };
  for (const id of ids) {
    const local = personal.find((x) => x.id === id);
    if (local) {
      result.personalIds.push(id);
      result.found.set(id, local);
      continue;
    }
    const entry = findTeamEntry(team, id);
    if (!entry) continue;
    result.found.set(id, entry.item);
    result.byTeam.set(entry.teamId, [...(result.byTeam.get(entry.teamId) ?? []), entry.item]);
  }
  return result;
}

export async function saveTeamObjects(
  objectType: TeamObjectType,
  byTeam: Map<string, StoredObject[]>,
  patchOf: (item: StoredObject) => Partial<StoredObject>,
): Promise<void> {
  const store = teamObjectStores[objectType];
  for (const [teamId, items] of byTeam) {
    const saved = new Map<string, StoredObject>();
    for (const item of items) saved.set(item.id, await saveStampedTeamObject(teamId, objectType, item, patchOf(item)));
    store.setTeam(teamId, (store.team()[teamId] ?? []).map((x) => saved.get(x.id) ?? x));
  }
}
