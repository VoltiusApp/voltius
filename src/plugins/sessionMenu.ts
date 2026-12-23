import type { ContextMenuItem } from "@/components/shared/ContextMenu";
import type { SessionContextMenuContext } from "@/plugins/api";
import type { TerminalSession } from "@/types";
import { collectUIContributions } from "@/hooks/useUIContributions";
import { useUIContributionStore } from "@/stores/uiContributionStore";
import { findAnyConnection } from "@/stores/connectionStore";
import { pluginConnectionView, toPluginSession } from "@/plugins/projection";

/** Plugin-contributed actions for a session's tab / pane-header context menu. */
export function sessionPluginMenuItems(session: TerminalSession, active: boolean): ContextMenuItem[] {
  const connection = findAnyConnection(session.connectionId);
  const ctx: SessionContextMenuContext = {
    session: toPluginSession(session),
    connection: connection ? pluginConnectionView(connection) : null,
    active,
  };
  return collectUIContributions(useUIContributionStore.getState().contributions, "session.contextMenu", ctx)
    .map((action) => ({
      label: action.label,
      ...(action.icon ? { icon: action.icon } : {}),
      onClick: action.onClick,
      ...(action.danger ? { danger: true } : {}),
      ...(action.divider ? { divider: true } : {}),
      ...(action.shortcut ? { shortcut: action.shortcut } : {}),
      ...(action.disabledReason ? { disabledReason: action.disabledReason } : {}),
    }));
}
