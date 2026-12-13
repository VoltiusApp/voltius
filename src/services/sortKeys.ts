import i18n from "@/i18n";
import { assertNotPreviewing } from "@/services/previewGuard";
import { setSortKeyApi } from "@/services/folders";
import type { TeamObjectType } from "@/services/teamObjects";
import { partitionObjects, saveTeamObjects, teamObjectStores } from "@/stores/teamObjectStores";
import { syncAfterEdit } from "@/stores/syncAfterEdit";
import { useHistoryStore } from "@/stores/historyStore";
import type { SortKeyEntry } from "@/utils/orderKeys";

const keysOf = (objects: { id: string; sort_key?: string }[]): SortKeyEntry[] =>
  objects.map((o) => ({ id: o.id, sort_key: o.sort_key ?? null }));

export async function setSortKeys(
  objectType: TeamObjectType,
  entries: SortKeyEntry[],
  opts: { history?: boolean } = {},
): Promise<void> {
  assertNotPreviewing();
  const keyOf = new Map<string, string | null>(entries.map((e) => [e.id, e.sort_key]));
  const { personalIds, byTeam, found } = partitionObjects(objectType, entries.map((e) => e.id));
  if (personalIds.length > 0) {
    const store = teamObjectStores[objectType];
    await setSortKeyApi(objectType, personalIds.map((id) => ({ id, sort_key: keyOf.get(id) ?? null })));
    await store.reload();
    syncAfterEdit(store.syncType);
  }
  await saveTeamObjects(objectType, byTeam, (item) => ({ sort_key: keyOf.get(item.id) ?? undefined }));
  if (opts.history === false) return;
  const previous = keysOf([...found.values()]);
  useHistoryStore.getState().push({
    label: i18n.t("common.history.movedItems", { count: entries.length }),
    undo: () => setSortKeys(objectType, previous, { history: false }),
    redo: () => setSortKeys(objectType, entries, { history: false }),
  });
}

export async function clearSortKeys(objectType: TeamObjectType, ids: string[]): Promise<SortKeyEntry[]> {
  const previous = keysOf([...partitionObjects(objectType, ids).found.values()].filter((o) => o.sort_key));
  if (previous.length > 0) await setSortKeys(objectType, previous.map((e) => ({ ...e, sort_key: null })), { history: false });
  return previous;
}

export async function recordRefile(
  objectType: TeamObjectType,
  from: Map<string, string | null>,
  to: string | null,
  move: (ids: string[], to: string | null) => Promise<void>,
  label = i18n.t("common.history.movedToFolder", { count: from.size }),
): Promise<void> {
  if (from.size === 0) return;
  const ids = [...from.keys()];
  const cleared = await clearSortKeys(objectType, ids);
  useHistoryStore.getState().push({
    label,
    undo: async () => {
      const groups = new Map<string | null, string[]>();
      from.forEach((prev, id) => groups.set(prev, [...(groups.get(prev) ?? []), id]));
      for (const [prev, group] of groups) await move(group, prev);
      await setSortKeys(objectType, cleared, { history: false });
    },
    redo: () => move(ids, to),
  });
}

export const recordFolderMove = (
  objectType: "folder" | "snippet_folder",
  folder: { id: string; name: string; parent_folder_id?: string },
  to: string | null,
  move: (id: string, to: string | null) => Promise<void>,
) =>
  recordRefile(objectType, new Map([[folder.id, folder.parent_folder_id ?? null]]), to, ([id], target) => move(id, target),
    `Moved folder "${folder.name}"`);
