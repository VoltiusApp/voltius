import { create } from "zustand";
import { assertNotPreviewing } from "@/services/previewGuard";
import type { Folder, FolderFormData } from "@/types";
import * as api from "@/services/snippets";
import { syncAfterEdit } from "@/stores/syncAfterEdit";
import { removeTeamVaultObject, saveTeamVaultObject } from "@/services/teamObjectPersistence";
import { rulesSourceOf } from "@/services/ruleSetIntent";
import { classifyVaultTransition, migrateVaultObject } from "@/services/teamVaultMigration";
import { isTeamVaultId, findTeamEntry, setTeamMapEntry, clearTeamMapEntry, upsertInTeamMap, applyVaultTransition, saveStampedTeamObject } from "@/stores/teamVaultMap";
import { useTeamObjectPrefsStore } from "@/stores/teamObjectPrefsStore";
import { useSnippetStore } from "@/stores/snippetStore";
import { folderSubtreeIds, overStoredFolder } from "@/utils/folderTree";
import { recordFolderMove } from "@/services/sortKeys";

interface SnippetFolderStore {
  folders: Folder[];
  loading: boolean;
  teamSnippetFolders: Record<string, Folder[]>;
  loadFolders: () => Promise<void>;
  setTeamSnippetFolders: (teamId: string, items: Folder[]) => void;
  clearTeamSnippetFolders: (teamId?: string) => void;
  saveFolder: (data: FolderFormData) => Promise<Folder>;
  updateFolder: (id: string, data: FolderFormData) => Promise<void>;
  deleteFolder: (id: string) => Promise<void>;
  moveFolder: (id: string, parentFolderId: string | null) => Promise<void>;
  pinSnippetFolder: (id: string, pinned: boolean | null) => Promise<void>;
  pinSnippetFolderForTeam: (id: string, pinned: boolean) => Promise<void>;
}

export const useSnippetFolderStore = create<SnippetFolderStore>((set, get) => ({
  folders: [],
  loading: false,
  teamSnippetFolders: {},

  loadFolders: async () => {
    set({ loading: true });
    const folders = await api.listSnippetFolders();
    set({ folders, loading: false });
  },

  setTeamSnippetFolders: (teamId, items) =>
    set((s) => ({ teamSnippetFolders: setTeamMapEntry(s.teamSnippetFolders, teamId, items) })),

  clearTeamSnippetFolders: (teamId) =>
    set((s) => ({ teamSnippetFolders: clearTeamMapEntry(s.teamSnippetFolders, teamId) })),

  saveFolder: async (data) => {
    assertNotPreviewing();
    if (isTeamVaultId(data.vault_id)) {
      const now = new Date().toISOString();
      const folder: Folder = {
        id: crypto.randomUUID(),
        name: data.name,
        object_type: data.object_type,
        parent_folder_id: data.parent_folder_id,
        vault_id: data.vault_id,
        color: data.color,
        icon: data.icon,
        created_at: now,
        updated_at: now,
        clocks: { created_at: now, updated_at: now },
      };
      const vaultId = data.vault_id;
      await saveTeamVaultObject(vaultId, "snippet_folder", folder, { rulesFrom: rulesSourceOf(data) });
      set((s) => ({ teamSnippetFolders: upsertInTeamMap(s.teamSnippetFolders, vaultId, folder) }));
      return folder;
    }

    const folder = await api.createSnippetFolder(data);
    const folders = await api.listSnippetFolders();
    set({ folders });
    syncAfterEdit();
    return folder;
  },

  updateFolder: async (id, input) => {
    assertNotPreviewing();
    const teamEntry = findTeamEntry(get().teamSnippetFolders, id);
    const data = overStoredFolder(teamEntry?.item ?? get().folders.find((f) => f.id === id), input);
    if (teamEntry) {
      const { teamId, item: prev } = teamEntry;
      const now = new Date().toISOString();
      const updated: Folder = {
        ...prev,
        name: data.name,
        object_type: data.object_type,
        parent_folder_id: data.parent_folder_id,
        vault_id: data.vault_id ?? prev.vault_id,
        color: data.color,
        icon: data.icon,
        updated_at: now,
        clocks: { ...prev.clocks, updated_at: now },
      };
      const migrated = await migrateVaultObject({
        previousVaultId: teamId,
        nextVaultId: updated.vault_id,
        isTeamVaultId,
        item: updated,
        updateLocal: () => api.updateSnippetFolder(id, data).then(() => updated),
        adoptLocal: () => api.adoptSnippetFolder(id, data).then(() => updated),
        saveTeam: (tid, item) => saveTeamVaultObject(tid, "snippet_folder", item),
        removeTeam: removeTeamVaultObject,
      });
      const transition = classifyVaultTransition(teamId, migrated.vault_id, isTeamVaultId);
      const localFolders = transition.kind === "team-to-local" ? await api.listSnippetFolders() : undefined;
      set((s) => {
        const next = applyVaultTransition(s.teamSnippetFolders, transition, id, migrated, teamId);
        return localFolders ? { folders: localFolders, teamSnippetFolders: next } : { teamSnippetFolders: next };
      });
      return;
    }

    const prev = get().folders.find((f) => f.id === id);
    let updatedLocal: Folder | undefined;
    if (prev) {
      const nextVaultId = data.vault_id ?? prev.vault_id;
      updatedLocal = await migrateVaultObject<Folder>({
        previousVaultId: prev.vault_id,
        nextVaultId,
        isTeamVaultId,
        item: { ...prev, ...data, vault_id: nextVaultId } as Folder,
        updateLocal: () => api.updateSnippetFolder(id, data).then(() => ({ ...prev, ...data, vault_id: nextVaultId } as Folder)),
        adoptLocal: () => api.adoptSnippetFolder(id, data).then(() => ({ ...prev, ...data, vault_id: nextVaultId } as Folder)),
        saveTeam: (teamId, item) => saveTeamVaultObject(teamId, "snippet_folder", item),
        removeTeam: removeTeamVaultObject,
      });
    } else {
      await api.updateSnippetFolder(id, data);
    }
    const folders = await api.listSnippetFolders();
    set((s) => ({
      folders,
      teamSnippetFolders: prev && updatedLocal
        ? applyVaultTransition(s.teamSnippetFolders, classifyVaultTransition(prev.vault_id, updatedLocal.vault_id, isTeamVaultId), id, updatedLocal)
        : s.teamSnippetFolders,
    }));
    syncAfterEdit();
  },

  // Cascade: the folder, its subfolders, and every snippet filed in them —
  // matching folderStore.deleteFolder. Not undoable.
  deleteFolder: async (id) => {
    assertNotPreviewing();
    const teamEntry = findTeamEntry(get().teamSnippetFolders, id);
    if (teamEntry) {
      const { teamId } = teamEntry;
      const doomed = folderSubtreeIds(get().teamSnippetFolders[teamId] ?? [], id);
      const snippets = (useSnippetStore.getState().teamSnippets[teamId] ?? [])
        .filter((s) => s.folder_id != null && doomed.has(s.folder_id));

      for (const snippet of snippets) {
        await removeTeamVaultObject(teamId, snippet.id);
      }
      for (const folderId of doomed) {
        await removeTeamVaultObject(teamId, folderId);
      }

      const snippetIds = new Set(snippets.map((s) => s.id));
      useSnippetStore.setState((s) => ({
        teamSnippets: { ...s.teamSnippets, [teamId]: (s.teamSnippets[teamId] ?? []).filter((x) => !snippetIds.has(x.id)) },
      }));
      set((s) => ({
        teamSnippetFolders: {
          ...s.teamSnippetFolders,
          [teamId]: (s.teamSnippetFolders[teamId] ?? []).filter((x) => !doomed.has(x.id)),
        },
      }));
      return;
    }

    await api.deleteSnippetFolder(id);
    const folders = await api.listSnippetFolders();
    set({ folders });
    await useSnippetStore.getState().loadSnippets();
    syncAfterEdit();
  },

  moveFolder: async (id, parentFolderId) => {
    assertNotPreviewing();
    const teamEntry = findTeamEntry(get().teamSnippetFolders, id);
    const folder = teamEntry?.item ?? get().folders.find((f) => f.id === id);
    if (!folder) return;
    if (teamEntry) {
      const updated = await saveStampedTeamObject(teamEntry.teamId, "snippet_folder", folder, {
        parent_folder_id: parentFolderId ?? undefined,
      });
      set((s) => ({ teamSnippetFolders: upsertInTeamMap(s.teamSnippetFolders, teamEntry.teamId, updated) }));
    } else {
      await api.updateSnippetFolder(id, {
        name: folder.name,
        object_type: folder.object_type,
        parent_folder_id: parentFolderId ?? undefined,
      });
      const folders = await api.listSnippetFolders();
      set({ folders });
      syncAfterEdit();
    }
    await recordFolderMove("snippet_folder", folder, parentFolderId, (fid, to) => useSnippetFolderStore.getState().moveFolder(fid, to));
  },

  pinSnippetFolder: async (id, pinned) => {
    assertNotPreviewing();
    const teamEntry = findTeamEntry(get().teamSnippetFolders, id);
    if (teamEntry) {
      await useTeamObjectPrefsStore.getState().setPinned(teamEntry.teamId, id, pinned);
      return;
    }

    const folder = get().folders.find((f) => f.id === id);
    if (!folder) return;
    const nextPinned = pinned ?? false;
    await api.updateSnippetFolder(id, {
      name: folder.name,
      object_type: folder.object_type,
      parent_folder_id: folder.parent_folder_id,
      pinned: nextPinned,
    });
    set((s) => ({ folders: s.folders.map((f) => f.id === id ? { ...f, pinned: nextPinned } : f) }));
    syncAfterEdit();
  },

  pinSnippetFolderForTeam: async (id, pinned) => {
    assertNotPreviewing();
    const teamEntry = findTeamEntry(get().teamSnippetFolders, id);
    if (!teamEntry) return;
    const { teamId } = teamEntry;
    const updated = await saveStampedTeamObject(teamId, "snippet_folder", teamEntry.item, { pinned });
    set((s) => ({ teamSnippetFolders: upsertInTeamMap(s.teamSnippetFolders, teamId, updated) }));
  },
}));
