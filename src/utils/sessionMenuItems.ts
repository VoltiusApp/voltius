import type { TFunction } from "i18next";
import type { ContextMenuItem } from "@/components/shared/ContextMenu";
import { canDuplicateSession, duplicateSession } from "@/services/duplicateSession";
import { useSessionStore } from "@/stores/sessionStore";
import { hasOpenTransaction } from "@/stores/databaseStore";
import { getShortcutHint } from "@/stores/shortcutStore";
import type { TerminalSession } from "@/types";
import { titlebarKeyOfSession } from "@/services/tabLock";
import { tabFlagMenuItems } from "@/utils/tabFlagMenuItems";

/** Entries shared by the tab context menu and the pane header menu, close last. */
export function sessionMenuItems({
  session,
  t,
  closeLabel,
  onClose,
  onRename,
  extras = [],
  pluginItems = [],
  scope = "tab",
}: {
  session: TerminalSession;
  t: TFunction;
  closeLabel: string;
  onClose: () => void;
  /** Start the inline editor. The name is typed on the tab or pane header
   * itself, so the caller owns the editing state. */
  onRename: () => void;
  /** Caller-specific entries, inserted between reconnect and close. */
  extras?: ContextMenuItem[];
  /** Actions contributed by plugins to the session context menu. */
  pluginItems?: ContextMenuItem[];
  scope?: "tab" | "pane";
}): ContextMenuItem[] {
  const items: ContextMenuItem[] = [
    { label: t("panes.header.rename"), icon: "lucide:text-cursor-input", onClick: onRename },
  ];

  if (canDuplicateSession(session)) {
    items.push(
      {
        label: t("panes.header.duplicate"),
        icon: "lucide:copy-plus",
        shortcut: getShortcutHint("duplicate-session"),
        onClick: () => { duplicateSession(session.id, "tab"); },
      },
      {
        label: t("panes.header.duplicateSplit"),
        icon: "lucide:columns-2",
        shortcut: getShortcutHint("duplicate-session-split"),
        onClick: () => { duplicateSession(session.id, "right"); },
      },
    );
  }

  items.push(
    ...pluginItems,
    {
      label: t("panes.header.reconnect"),
      icon: "lucide:rotate-cw",
      disabledReason: session.status === "connected" && hasOpenTransaction(session.id) ? t("database.transaction.lock.endFirst") : undefined,
      onClick: () => void useSessionStore.getState().reconnect(session.id),
    },
    ...extras,
    ...tabFlagMenuItems(t, { pinKey: titlebarKeyOfSession(session.id), lockTarget: { kind: "session", id: session.id }, locked: session.locked === true, scope }),
    {
      label: closeLabel,
      icon: "lucide:x",
      danger: true,
      disabledReason: session.locked ? t("layout.titleBar.lock.closeBlocked") : undefined,
      onClick: onClose,
    },
  );

  return items;
}

export function pinListExtra(t: TFunction, pinned: boolean, onToggle: () => void): ContextMenuItem {
  return {
    label: t(pinned ? "layout.titleBar.stack.unpin" : "layout.titleBar.stack.pin"),
    icon: pinned ? "lucide:panel-left-close" : "lucide:panel-left",
    onClick: onToggle,
  };
}

export function newSessionOnHostItem(t: TFunction, session: TerminalSession, host: string): Required<Pick<ContextMenuItem, "label" | "icon" | "onClick">> | null {
  if (!canDuplicateSession(session)) return null;
  return { label: t("layout.titleBar.stack.newSessionOn", { host }), icon: "lucide:plus", onClick: () => { duplicateSession(session.id, "tab"); } };
}
