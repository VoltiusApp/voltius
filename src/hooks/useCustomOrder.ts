import { useTranslation } from "react-i18next";
import type { LayoutMode } from "@/components/shared/ToolbarViewControls";
import type { ReorderOptions } from "@/hooks/useDragToFolder";
import { describeError } from "@/services/backendErrors";
import { EDIT_PERMISSION_OF, type Permission } from "@/services/permissions";
import type { TeamObjectType } from "@/services/teamObjects";
import { storeObjectPorts } from "@/services/vaultObjectStores";
import { planReorder, type Orderable } from "@/utils/orderKeys";
import type { SortMode } from "@/utils/sortMode";

export interface OrderList {
  type: TeamObjectType;
  items: readonly (Orderable & { vault_id?: string })[];
}

interface CustomOrderInput {
  sortMode: SortMode;
  filtering: boolean;
  layout: LayoutMode;
  lists: Record<string, OrderList>;
  can(permission: Permission, vaultId: string, objectId?: string): boolean;
  onError(message: string): void;
}

export function useCustomOrder({ sortMode, filtering, layout, lists, can, onError }: CustomOrderInput): ReorderOptions | undefined {
  const { t } = useTranslation();
  if (sortMode !== "custom") return undefined;
  return {
    axis: layout === "list" ? "y" : "x",
    blockedReason: (listId, ids) => {
      if (filtering) return t("shared.reorder.clearSearch");
      const list = lists[listId];
      if (!list) return null;
      const permission = EDIT_PERMISSION_OF[list.type];
      const readOnly = list.items.some((o) => ids.includes(o.id) && !can(permission, o.vault_id ?? "personal", o.id));
      return readOnly ? t("shared.reorder.readOnly") : null;
    },
    onReorder: (listId, ids, targetId, side) => {
      const list = lists[listId];
      if (!list || !ids.every((id) => list.items.some((o) => o.id === id))) return;
      void (async () => {
        const entries = planReorder(list.items, ids, targetId, side);
        if (entries.length > 0) await storeObjectPorts.setSortKeys(list.type, entries);
      })().catch((err: unknown) => onError(describeError(err, t)));
    },
    onBlocked: onError,
  };
}
