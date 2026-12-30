import { create } from "zustand";
import { assertNotPreviewing } from "@/services/previewGuard";
import type { Snippet, SnippetFormData } from "@/types";
import type { SnippetPendingInject } from "@/services/snippetRunCore";
import type { SequencePrompt } from "@/services/snippetSequence";
import { normalizeSnippetSteps } from "@/services/snippetSteps";
import { snippetToForm } from "@/utils/snippetForm";
import * as api from "@/services/snippets";
import { syncAfterEdit } from "@/stores/syncAfterEdit";
import { reportAuditMutation } from "@/services/auditMutations";
import { useHistoryStore } from "@/stores/historyStore";
import { pushCreateHistory, pushDeleteHistory, pushTeamDeleteHistory, historyLabel } from "@/stores/recreateHistory";
import { isTeamVaultId, findTeamEntry, setTeamMapEntry, clearTeamMapEntry, upsertInTeamMap, removeFromTeamMap, applyVaultTransition, saveStampedTeamObject } from "@/stores/teamVaultMap";
import { removeTeamVaultObject, saveTeamVaultObject } from "@/services/teamObjectPersistence";
import { rulesSourceOf } from "@/services/ruleSetIntent";
import { useTeamObjectPrefsStore } from "@/stores/teamObjectPrefsStore";
import { classifyVaultTransition, migrateVaultObject } from "@/services/teamVaultMigration";
import { recordRefile } from "@/services/sortKeys";

export type GlobalPendingInject = SnippetPendingInject;

/** A new snippet's starting content, handed to the Snippets panel's editor. */
export type SnippetDraft = Pick<SnippetFormData, "name" | "steps">;

/** Queue-unique identity for a prompt: the same snippet can be queued once per
 *  host, and the modal must remount (re-seed its values) for each one. */
export type QueuedSequencePrompt = SequencePrompt & { queueId: number };

let _nextQueueId = 1;

// In-memory recent injection tracking (not persisted — cosmetic only)
const MAX_RECENT = 5;
let _recentIds: string[] = [];

interface SnippetStore {
  snippets: Snippet[];
  loading: boolean;
  recentSnippetIds: string[];
  globalPendingInject: GlobalPendingInject | null;
  pendingSequences: QueuedSequencePrompt[];
  teamSnippets: Record<string, Snippet[]>;
  snippetDraft: SnippetDraft | null;
  setSnippetDraft: (draft: SnippetDraft | null) => void;
  loadSnippets: () => Promise<void>;
  setTeamSnippets: (teamId: string, items: Snippet[]) => void;
  clearTeamSnippets: (teamId?: string) => void;
  createSnippet: (data: SnippetFormData) => Promise<Snippet>;
  updateSnippet: (id: string, data: SnippetFormData) => Promise<void>;
  moveSnippetsToFolder: (ids: string[], folderId: string | null) => Promise<void>;
  deleteSnippet: (id: string) => Promise<void>;
  pinSnippet: (id: string, pinned: boolean | null) => Promise<void>;
  pinSnippetForTeam: (id: string, pinned: boolean) => Promise<void>;
  trackUsed: (id: string) => void;
  setGlobalPendingInject: (v: GlobalPendingInject | null) => void;
  enqueuePendingSequence: (p: SequencePrompt) => void;
  shiftPendingSequence: () => void;
}

export const useSnippetStore = create<SnippetStore>((set, get) => ({
  snippets: [],
  loading: false,
  recentSnippetIds: [],
  globalPendingInject: null,
  pendingSequences: [],
  teamSnippets: {},
  snippetDraft: null,
  setSnippetDraft: (snippetDraft) => set({ snippetDraft }),

  loadSnippets: async () => {
    set({ loading: true });
    const snippets = await api.listSnippets();
    set({ snippets: snippets.map(normalizeSnippetSteps), loading: false });
  },

  setTeamSnippets: (teamId, items) =>
    set((s) => ({ teamSnippets: setTeamMapEntry(s.teamSnippets, teamId, items.map(normalizeSnippetSteps)) })),

  clearTeamSnippets: (teamId) =>
    set((s) => ({ teamSnippets: clearTeamMapEntry(s.teamSnippets, teamId) })),

  createSnippet: async (data) => {
    assertNotPreviewing();
    if (isTeamVaultId(data.vault_id)) {
      const now = new Date().toISOString();
      const snippet: Snippet = {
        id: crypto.randomUUID(),
        name: data.name,
        steps: data.steps,
        description: data.description,
        database: data.database,
        tags: data.tags ?? [],
        folder_id: data.folder_id,
        favorite: data.favorite ?? false,
        only_for_connection_tags: data.only_for_connection_tags ?? [],
        only_for_distros: data.only_for_distros ?? [],
        targets: data.targets,
        vault_id: data.vault_id!,
        created_at: now,
        updated_at: now,
        clocks: { created_at: now, updated_at: now },
      };
      const vaultId = data.vault_id!;
      await saveTeamVaultObject(vaultId, "snippet", snippet, { rulesFrom: rulesSourceOf(data) });
      set((s) => ({ teamSnippets: upsertInTeamMap(s.teamSnippets, vaultId, snippet) }));
      reportAuditMutation("snippet", "created", { id: snippet.id, name: snippet.name, vault_id: snippet.vault_id });
      pushCreateHistory({
        label: historyLabel("snippet", "Created", snippet.name),
        id: snippet.id,
        data,
        create: (d) => useSnippetStore.getState().createSnippet(d),
        remove: (sid) => useSnippetStore.getState().deleteSnippet(sid),
      });
      return snippet;
    }

    const snippet = await api.createSnippet(data);
    const snippets = await api.listSnippets();
    set({ snippets });
    syncAfterEdit();
    reportAuditMutation("snippet", "created", { id: snippet.id, name: snippet.name, vault_id: snippet.vault_id });
    pushCreateHistory({
      label: historyLabel("snippet", "Created", snippet.name),
      id: snippet.id,
      data,
      create: (d) => useSnippetStore.getState().createSnippet(d),
      remove: (sid) => useSnippetStore.getState().deleteSnippet(sid),
    });
    return snippet;
  },

  updateSnippet: async (id, data) => {
    assertNotPreviewing();
    const teamEntry = findTeamEntry(get().teamSnippets, id);
    if (teamEntry) {
      const { teamId, item: prev } = teamEntry;
      const now = new Date().toISOString();
      const updated: Snippet = {
        ...prev,
        name: data.name,
        steps: data.steps,
        description: data.description,
        database: data.database,
        tags: data.tags ?? prev.tags,
        folder_id: data.folder_id,
        favorite: data.favorite ?? prev.favorite,
        only_for_connection_tags: data.only_for_connection_tags ?? prev.only_for_connection_tags,
        only_for_distros: data.only_for_distros ?? prev.only_for_distros,
        targets: data.targets,
        vault_id: data.vault_id ?? prev.vault_id,
        updated_at: now,
        clocks: { ...prev.clocks, updated_at: now },
      };
      const migrated = await migrateVaultObject({
        previousVaultId: teamId,
        nextVaultId: updated.vault_id,
        isTeamVaultId,
        item: updated,
        updateLocal: () => api.updateSnippet(id, data).then(() => updated),
        adoptLocal: () => api.adoptSnippet(id, data).then(() => updated),
        saveTeam: (tid, item) => saveTeamVaultObject(tid, "snippet", item),
        removeTeam: removeTeamVaultObject,
      });
      const transition = classifyVaultTransition(teamId, migrated.vault_id, isTeamVaultId);
      const localSnippets = transition.kind === "team-to-local" ? await api.listSnippets() : undefined;
      set((s) => {
        const next = applyVaultTransition(s.teamSnippets, transition, id, migrated, teamId);
        return localSnippets ? { snippets: localSnippets, teamSnippets: next } : { teamSnippets: next };
      });
      reportAuditMutation("snippet", "updated", { id: migrated.id, name: migrated.name, vault_id: migrated.vault_id });
      const prevData = snippetToForm(prev);
      useHistoryStore.getState().push({
        label: historyLabel("snippet", "Updated", prev.name),
        undo: async () => { await useSnippetStore.getState().updateSnippet(id, prevData); },
        redo: async () => { await useSnippetStore.getState().updateSnippet(id, data); },
      });
      return;
    }

    const prev = (get().snippets as Snippet[]).find((s) => s.id === id);
    if (prev) {
      const nextVaultId = data.vault_id ?? prev.vault_id;
      await migrateVaultObject({
        previousVaultId: prev.vault_id,
        nextVaultId,
        isTeamVaultId,
        item: { ...prev, ...data, vault_id: nextVaultId, tags: data.tags ?? prev.tags },
        updateLocal: () => api.updateSnippet(id, data).then(() => ({ ...prev, ...data, vault_id: nextVaultId, tags: data.tags ?? prev.tags })),
        adoptLocal: () => api.adoptSnippet(id, data).then(() => ({ ...prev, ...data, vault_id: nextVaultId, tags: data.tags ?? prev.tags })),
        saveTeam: (teamId, item) => saveTeamVaultObject(teamId, "snippet", item),
        removeTeam: removeTeamVaultObject,
      });
    } else {
      await api.updateSnippet(id, data);
    }
    const snippets = await api.listSnippets();
    set((s) => {
      if (!prev) return { snippets };
      const nextVaultId = data.vault_id ?? prev.vault_id;
      const item = { ...prev, ...data, vault_id: nextVaultId, tags: data.tags ?? prev.tags };
      const transition = classifyVaultTransition(prev.vault_id, nextVaultId, isTeamVaultId);
      return { snippets, teamSnippets: applyVaultTransition(s.teamSnippets, transition, id, item) };
    });
    syncAfterEdit();
    if (prev) reportAuditMutation("snippet", "updated", { id, name: data.name ?? prev.name, vault_id: data.vault_id ?? prev.vault_id });
    if (prev) {
      const prevData = snippetToForm(prev);
      useHistoryStore.getState().push({
        label: historyLabel("snippet", "Updated", prev.name),
        undo: async () => { await useSnippetStore.getState().updateSnippet(id, prevData); },
        redo: async () => { await useSnippetStore.getState().updateSnippet(id, data); },
      });
    }
  },

  moveSnippetsToFolder: async (ids, folderId) => {
    assertNotPreviewing();
    const from = new Map<string, string | null>();
    await useHistoryStore.getState().withoutHistory(async () => {
      for (const id of ids) {
        const s = get().snippets.find((x) => x.id === id) ?? findTeamEntry(get().teamSnippets, id)?.item;
        if (!s) continue;
        from.set(id, s.folder_id ?? null);
        await get().updateSnippet(id, { ...snippetToForm(s), folder_id: folderId ?? undefined });
      }
    });
    await recordRefile("snippet", from, folderId, (moved, to) => useSnippetStore.getState().moveSnippetsToFolder(moved, to));
  },

  deleteSnippet: async (id) => {
    assertNotPreviewing();
    const teamEntry = findTeamEntry(get().teamSnippets, id);
    if (teamEntry) {
      const { teamId, item: prev } = teamEntry;
      await removeTeamVaultObject(teamId, id);
      set((s) => ({ teamSnippets: removeFromTeamMap(s.teamSnippets, teamId, id) }));
      reportAuditMutation("snippet", "deleted", { id: prev.id, name: prev.name, vault_id: prev.vault_id });
      pushTeamDeleteHistory({
        label: historyLabel("snippet", "Deleted", prev.name),
        teamId,
        type: "snippet",
        item: prev,
        putBack: (sn) => {
          set((s) => ({ teamSnippets: upsertInTeamMap(s.teamSnippets, teamId, sn) }));
          reportAuditMutation("snippet", "created", { id: sn.id, name: sn.name, vault_id: sn.vault_id });
        },
        remove: (sid) => useSnippetStore.getState().deleteSnippet(sid),
      });
      return;
    }

    const prev = (get().snippets as Snippet[]).find((s) => s.id === id);
    await api.deleteSnippet(id);
    const snippets = await api.listSnippets();
    set({ snippets });
    syncAfterEdit();
    if (prev) reportAuditMutation("snippet", "deleted", { id: prev.id, name: prev.name, vault_id: prev.vault_id });
    if (prev) {
      const prevData = snippetToForm(prev);
      pushDeleteHistory({
        label: historyLabel("snippet", "Deleted", prev.name),
        id,
        data: prevData,
        create: (d) => useSnippetStore.getState().createSnippet(d),
        remove: (sid) => useSnippetStore.getState().deleteSnippet(sid),
      });
    }
  },

  pinSnippet: async (id, pinned) => {
    assertNotPreviewing();
    const teamEntry = findTeamEntry(get().teamSnippets, id);
    if (teamEntry) {
      await useTeamObjectPrefsStore.getState().setPinned(teamEntry.teamId, id, pinned);
      return;
    }

    const snippet = (get().snippets as Snippet[]).find((s) => s.id === id);
    if (!snippet) return;
    const nextFavorite = pinned ?? false;
    await api.updateSnippet(id, { ...snippetToForm(snippet), favorite: nextFavorite });
    set((s) => ({ snippets: (s.snippets as Snippet[]).map((sn) => sn.id === id ? { ...sn, favorite: nextFavorite } : sn) }));
    syncAfterEdit();
  },

  pinSnippetForTeam: async (id, pinned) => {
    assertNotPreviewing();
    const teamEntry = findTeamEntry(get().teamSnippets, id);
    if (!teamEntry) return;
    const { teamId } = teamEntry;
    const updated = await saveStampedTeamObject(teamId, "snippet", teamEntry.item, { favorite: pinned });
    set((s) => ({ teamSnippets: upsertInTeamMap(s.teamSnippets, teamId, updated) }));
  },

  trackUsed: (id) => {
    _recentIds = [id, ..._recentIds.filter((x) => x !== id)].slice(0, MAX_RECENT);
    set({ recentSnippetIds: [..._recentIds] });
  },

  setGlobalPendingInject: (v) => set({ globalPendingInject: v }),

  enqueuePendingSequence: (p) =>
    set((s) => ({ pendingSequences: [...s.pendingSequences, { ...p, queueId: _nextQueueId++ }] })),

  shiftPendingSequence: () => set((s) => ({ pendingSequences: s.pendingSequences.slice(1) })),
}));
