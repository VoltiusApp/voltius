import type { TFunction } from "i18next";
import type { VaultOption } from "@/types";
import type { ContextMenuItem } from "@/components/shared/ContextMenu";
import { vaultMenuItems } from "@/utils/vaultMenuItems";
import { clipboardMenuItems } from "@/utils/clipboardMenuItems";
import { getShortcutHint } from "@/stores/shortcutStore";
import { objectSyncItem } from "@/utils/objectSyncItem";
import { isMobileShell } from "@/utils/platform";

export interface ConnectionMenuOptions {
  canEdit?: boolean;
  contributions: ContextMenuItem[];
  vaults?: VaultOption[];
  isSynced: boolean;
  pingDisabled: boolean;
  /** Cut and Copy; on unless the caller has no page selection for them to act on. */
  clipboard?: boolean;
  connectShortcut?: string;
  duplicateShortcut?: string;
  onConnect?: () => void;
  /** Inserted right after Connect */
  connectAs?: ContextMenuItem;
  onDuplicate?: () => void;
  /** Shown with Connect, desktop shell only. */
  onCreateShortcut?: () => void;
  onMoveToVault?: (vaultId: string) => void;
  onCopyToVault?: (vaultId: string) => void;
  onToggleSync: () => void;
  onTogglePing: () => void;
  onDelete?: () => void;
  /** Items inserted between Duplicate and contributions (e.g. Pin for HostCard) */
  extras?: ContextMenuItem[];
  /** Translation function, called at render time (no caching) */
  t: TFunction;
  /** Set for a host type from a newer version: Connect, Duplicate and the vault moves stay visible but greyed out. */
  newerVersionReason?: string;
}

export function buildConnectionMenuItems({
  canEdit,
  contributions,
  vaults,
  isSynced,
  pingDisabled,
  clipboard = true,
  connectShortcut,
  duplicateShortcut,
  onConnect,
  connectAs,
  onDuplicate,
  onCreateShortcut,
  onMoveToVault,
  onCopyToVault,
  onToggleSync,
  onTogglePing,
  onDelete,
  extras = [],
  t,
  newerVersionReason,
}: ConnectionMenuOptions): ContextMenuItem[] {
  return [
    ...(onConnect || newerVersionReason ? [{ label: t("common.action.connect"), icon: "lucide:terminal", onClick: onConnect, shortcut: connectShortcut, disabledReason: newerVersionReason }] : []),
    ...(onConnect && connectAs ? [connectAs] : []),
    ...(canEdit && onDuplicate ? [{ label: t("common.action.duplicate"), icon: "lucide:copy", onClick: onDuplicate, shortcut: duplicateShortcut, disabledReason: newerVersionReason }] : []),
    ...(onConnect && onCreateShortcut && !isMobileShell() ? [{ label: t("hosts.shortcut.create"), icon: "lucide:monitor-down", onClick: onCreateShortcut }] : []),
    ...extras,
    ...contributions.map((a, i) => ({ ...a, divider: i === 0 })),
    ...vaultMenuItems(vaults, canEdit, onMoveToVault, onCopyToVault, t, newerVersionReason),
    {
      ...objectSyncItem(isSynced, t),
      onClick: onToggleSync,
      divider: true,
    },
    {
      label: pingDisabled ? t("hosts.card.enableReachability") : t("hosts.card.disableReachability"),
      icon: pingDisabled ? "lucide:wifi" : "lucide:wifi-off",
      onClick: onTogglePing,
    },
    ...(clipboard ? clipboardMenuItems(t) : []),
    ...(onDelete ? [{ label: t("common.action.delete"), icon: "lucide:trash-2", onClick: onDelete, danger: true, divider: true, shortcut: getShortcutHint("delete") }] : []),
  ];
}
