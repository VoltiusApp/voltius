// Tab strip of one session's workbench: query, table and tool tabs with kind
// icons, dirty markers, close buttons, middle-click close, a context menu and
// drag reorder. Closing always goes through the close guard.
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Icon } from "@iconify/react";
import { ContextMenu, useContextMenu, type ContextMenuItem } from "@/components/shared/ContextMenu";
import { TabCloseControl } from "@/components/shared/TabCloseControl";
import { fadeMask, useTabStripScroll } from "@/hooks/useTabStripScroll";
import {
  useDatabaseWorkbench,
  type WorkbenchSession,
  type WorkbenchTab,
} from "@/stores/databaseWorkbenchStore";
import { ToolButton, tooltipWithShortcut } from "./results/ToolButton";
import { useUnsaved } from "./table/unsavedRegistry";
import { requestCloseTabs } from "./closeGuard";
import { tabIcon } from "./icons";
import { shortcutLabel } from "./shortcuts";
import { middleClickClose, stripTabKeyDown } from "./stripKeys";
import { duplicateQueryTab, openQueryTab, toggleExplorer } from "./tabActions";
import { tabsToClose, type CloseMode } from "./tabModel";
import { useTabDrag, type TabDragState } from "./useTabDrag";

export function tabElementId(sessionId: string, tabId: string): string {
  return "db-tab-" + sessionId + "-" + tabId;
}

function tabTooltip(tab: WorkbenchTab): string {
  if (tab.kind === "table") return tab.object.schema + "." + (tab.object.name || tab.title);
  return tab.title;
}

function DropMarker({ side }: { side: "left" | "right" }) {
  return (
    <span
      aria-hidden
      className={`absolute top-1 bottom-1 w-0.5 rounded-full bg-(--t-accent) ${side === "left" ? "-left-px" : "-right-px"}`}
    />
  );
}

function TabButton({
  sessionId,
  tab,
  index,
  count,
  active,
  drag,
  dragHandlers,
  onMenu,
}: {
  sessionId: string;
  tab: WorkbenchTab;
  index: number;
  count: number;
  active: boolean;
  drag: TabDragState | null;
  dragHandlers: ReturnType<ReturnType<typeof useTabDrag>["handlers"]>;
  onMenu: (e: React.MouseEvent) => void;
}) {
  const { t } = useTranslation();
  const unsaved = useUnsaved(tab.id);
  const dirty = unsaved || (tab.kind === "query" && tab.dirty);
  const select = () => useDatabaseWorkbench.getState().setActiveTab(sessionId, tab.id);
  const close = () => requestCloseTabs(sessionId, [tab.id]);
  const dropLeft = drag && drag.insertAt === index && drag.from !== index && drag.from !== index - 1;
  const dropRight = drag && index === count - 1 && drag.insertAt === count && drag.from !== index;
  return (
    <div
      id={tabElementId(sessionId, tab.id)}
      role="tab"
      aria-selected={active}
      tabIndex={active ? 0 : -1}
      data-tab-index={index}
      data-strip-active={active}
      title={tabTooltip(tab)}
      onClick={select}
      onContextMenu={onMenu}
      onKeyDown={(e) => stripTabKeyDown(e, { select, close })}
      {...middleClickClose(close)}
      {...dragHandlers}
      className={`group relative flex items-center gap-1.5 h-full pl-2.5 pr-1 max-w-[15rem] shrink-0 cursor-default select-none border-r border-(--t-border) text-[13px] transition-colors focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-(--t-accent) ${
        active
          ? "bg-(--t-bg-base) text-(--t-text-primary)"
          : "text-(--t-text-secondary) hover:bg-(--t-bg-card-hover) hover:text-(--t-text-primary)"
      } ${drag?.from === index ? "opacity-60" : ""}`}
    >
      {active && <span aria-hidden className="absolute left-0 right-0 top-0 h-0.5 bg-(--t-accent)" />}
      {dropLeft && <DropMarker side="left" />}
      {dropRight && <DropMarker side="right" />}
      <Icon
        icon={tabIcon(tab)}
        width={14}
        className={`shrink-0 ${active ? "text-(--t-accent)" : "text-(--t-text-dim)"}`}
      />
      <span className={`truncate ${tab.kind === "table" && tab.view === "design" ? "italic" : ""}`}>
        {tab.title}
      </span>
      <span className="relative flex items-center justify-center size-6 shrink-0">
        {dirty && (
          <span
            role="img"
            aria-label={t("database.workbench.tabs.unsaved")}
            className="absolute size-2 rounded-full bg-(--t-text-secondary) group-hover:hidden"
          />
        )}
        <span
          className={`${dirty ? "hidden group-hover:flex" : active ? "flex" : "flex opacity-0 group-hover:opacity-100 group-focus-within:opacity-100"}`}
        >
          <TabCloseControl
            variant="row"
            sessionIds={[]}
            active={active}
            closeTitle={tooltipWithShortcut(t("database.workbench.tabs.close"), shortcutLabel("close-tab"))}
            onClose={close}
          />
        </span>
      </span>
    </div>
  );
}

function menuItems(
  session: WorkbenchSession,
  tab: WorkbenchTab,
  t: (key: string) => string,
): ContextMenuItem[] {
  const close = (mode: CloseMode) => requestCloseTabs(session.id, tabsToClose(session.tabs, tab.id, mode));
  const index = session.tabs.findIndex((x) => x.id === tab.id);
  const items: ContextMenuItem[] = [
    { label: t("database.workbench.tabs.close"), icon: "lucide:x", shortcut: shortcutLabel("close-tab"), onClick: () => close("one") },
    {
      label: t("database.workbench.tabs.closeOthers"),
      icon: "lucide:copy-x",
      disabledReason: session.tabs.length < 2 ? t("database.workbench.tabs.noOtherTabs") : undefined,
      onClick: () => close("others"),
    },
    {
      label: t("database.workbench.tabs.closeRight"),
      icon: "lucide:arrow-right-to-line",
      disabledReason: index === session.tabs.length - 1 ? t("database.workbench.tabs.noTabsRight") : undefined,
      onClick: () => close("right"),
    },
  ];
  if (tab.kind === "query")
    items.push({
      label: t("database.workbench.tabs.duplicate"),
      icon: "lucide:copy-plus",
      divider: true,
      onClick: () => duplicateQueryTab(session.id, tab.id),
    });
  return items;
}

export function TabStrip({ session }: { session: WorkbenchSession }) {
  const { t } = useTranslation();
  const scroll = useTabStripScroll(session.activeTabId);
  const { drag, handlers } = useTabDrag(session.id, scroll.ref, {
    near: scroll.autoScrollNear,
    stop: scroll.stopAutoScroll,
  });
  const menu = useContextMenu();
  const [menuTabId, setMenuTabId] = useState<string | null>(null);
  const menuTab = session.tabs.find((tab) => tab.id === menuTabId);
  const setPaletteOpen = useDatabaseWorkbench((s) => s.setPaletteOpen);
  return (
    <div className="flex items-stretch h-9 shrink-0 border-b border-(--t-border) bg-(--t-bg-toolbar)">
      {session.explorer.collapsed && (
        <ToolButton
          icon="lucide:panel-left-open"
          label={t("database.workbench.explorer.show")}
          shortcut={shortcutLabel("toggle-explorer")}
          onClick={() => toggleExplorer(session.id)}
          className="self-center mx-1"
        />
      )}
      <div
        ref={scroll.ref}
        role="tablist"
        aria-label={t("database.workbench.tabs.label")}
        className="flex items-stretch min-w-0 overflow-x-auto scrollbar-none"
        style={fadeMask(scroll.overflow)}
      >
        {session.tabs.map((tab, index) => (
          <TabButton
            key={tab.id}
            sessionId={session.id}
            tab={tab}
            index={index}
            count={session.tabs.length}
            active={tab.id === session.activeTabId}
            drag={drag}
            dragHandlers={handlers(index)}
            onMenu={(e) => {
              setMenuTabId(tab.id);
              menu.open(e);
            }}
          />
        ))}
      </div>
      <ToolButton
        icon="lucide:plus"
        label={t("database.workbench.tabs.newQuery")}
        shortcut={shortcutLabel("new-query")}
        onClick={() => openQueryTab(session.id)}
        className="self-center mx-1"
      />
      <div className="flex-1" />
      <ToolButton
        icon="lucide:search"
        label={t("database.workbench.palette.open")}
        shortcut={shortcutLabel("palette")}
        onClick={() => setPaletteOpen(true)}
        className="self-center mr-1"
      />
      {menu.pos && menuTab && (
        <ContextMenu pos={menu.pos} onClose={menu.close} items={menuItems(session, menuTab, t)} />
      )}
    </div>
  );
}
