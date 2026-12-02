// Explorer header: database switcher, refresh, collapse-all, the session menu
// (tools, refresh, disconnect) and the hide button.
import { useTranslation } from "react-i18next";
import { ContextMenu, useContextMenu } from "@/components/shared/ContextMenu";
import type { WorkbenchSession } from "@/stores/databaseWorkbenchStore";
import { ToolButton } from "../results/ToolButton";
import { shortcutLabel } from "../shortcuts";
import { toggleExplorer } from "../tabActions";
import { DatabaseSwitcher } from "./DatabaseSwitcher";
import { refresh } from "./objectActions";
import { sessionMenu, type MenuHandlers } from "./objectMenu";

export function ExplorerHeader({
  session,
  handlers,
  onCollapseAll,
}: {
  session: WorkbenchSession;
  handlers: MenuHandlers;
  onCollapseAll: () => void;
}) {
  const { t } = useTranslation();
  const menu = useContextMenu();
  return (
    <div className="flex items-center gap-0.5 h-9 px-1 shrink-0 border-b border-(--t-border)">
      <DatabaseSwitcher session={session} />
      <ToolButton
        icon="lucide:refresh-cw"
        label={t("database.workbench.explorer.refreshAll")}
        onClick={() => refresh(session.id)}
        iconSize={14}
      />
      <ToolButton
        icon="lucide:chevrons-down-up"
        label={t("database.workbench.explorer.collapseAll")}
        onClick={onCollapseAll}
        iconSize={14}
      />
      <ToolButton
        icon="lucide:ellipsis"
        label={t("database.workbench.explorer.sessionMenu")}
        aria-haspopup="menu"
        onClick={(e) => menu.openAt(e.currentTarget.getBoundingClientRect())}
        iconSize={14}
      />
      <ToolButton
        icon="lucide:panel-left-close"
        label={t("database.workbench.explorer.hide")}
        shortcut={shortcutLabel("toggle-explorer")}
        onClick={() => toggleExplorer(session.id)}
        iconSize={14}
      />
      {menu.pos && (
        <ContextMenu
          pos={menu.pos}
          onClose={menu.close}
          header={{ title: session.name, subtitle: session.serverVersion || undefined }}
          items={sessionMenu(session, handlers, t)}
        />
      )}
    </div>
  );
}
