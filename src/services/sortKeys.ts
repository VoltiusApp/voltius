import i18n from "@/i18n";
import { assertNotPreviewing } from "@/services/previewGuard";
import { setSortKeyApi } from "@/services/folders";
import type { TeamObjectType } from "@/services/teamObjects";
import { partitionObjects, saveTeamObjects, teamObjectStores } from "@/stores/teamObjectStores";
import { syncAfterEdit } from "@/stores/syncAfterEdit";
import { useHistoryStore } from "@/stores/historyStore";
import type { SortKeyEntry } from "@/utils/orderKeys";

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
  const previous = [...found.values()].map((o) => ({ id: o.id, sort_key: o.sort_key ?? null }));
  useHistoryStore.getState().push({
    label: i18n.t("common.history.movedItems", { count: entries.length }),
    undo: () => setSortKeys(objectType, previous, { history: false }),
    redo: () => setSortKeys(objectType, entries, { history: false }),
  });
}

export async function clearSortKeys(objectType: TeamObjectType, ids: string[]): Promise<void> {
  const keyed = [...partitionObjects(objectType, ids).found.values()].filter((o) => o.sort_key);
  if (keyed.length === 0) return;
  await setSortKeys(objectType, keyed.map((o) => ({ id: o.id, sort_key: null })), { history: false });
}
