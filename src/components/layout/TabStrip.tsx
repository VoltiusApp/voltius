import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import { Icon } from "@iconify/react";
import { useUIStore } from "@/stores/uiStore";
import { useSessionStore } from "@/stores/sessionStore";
import { useRipple } from "@/hooks/useRipple";
import { NewSessionPopover } from "@/components/layout/NewSessionPopover";
import { clearTitlebarDropTarget, useDragStore } from "@/stores/dragStore";
import { useMcpOwnershipStore } from "@/stores/mcpOwnershipStore";
import { McpMark, mcpOwnerTitle } from "@/components/shared/McpMark";
import { findLeaf, firstLeaf, getPaneSessionIds, windowSplitTabs, useLayoutStore } from "@/stores/layoutStore";
import { shouldSuppressDragClick } from "@/components/panes/usePaneDragController";
import { useWorkspaceWindow } from "@/stores/workspaceWindowScope";
import { useWindowSessions } from "@/stores/terminalWindowStore";
import { terminalWindowMenu } from "@/services/terminalWindows";
import { useAllConnections } from "@/hooks/useAllConnections";
import { ContextMenu, useContextMenu, type ContextMenuItem } from "@/components/shared/ContextMenu";
import { closeSessionTabs, closeSplitTabSessions } from "@/services/closeSession";
import { activateSessionTab, activateSplitTabPane } from "@/services/tabActivation";
import { pinHostList } from "@/services/hostStack";
import { sessionMenuItems, pinListExtra } from "@/utils/sessionMenuItems";
import { sessionPluginMenuItems } from "@/plugins/sessionMenu";
import { StatusDot } from "@/components/shared/StatusDot";
import { isProduction } from "@/lib/database/engines";
import { sessionStatusTone } from "@/utils/statusTone";
import { sessionLabel, splitTabLabel } from "@/utils/sessionLabel";
import { focusSession } from "@/hooks/useTerminal";
import { splitTabMenuItems } from "@/utils/splitTabMenuItems";
import { fadeMask, useTabStripScroll, type TabStripOrientation } from "@/hooks/useTabStripScroll";
import { TitlebarTab, sessionTabIcon, tabSurfaceStyle } from "@/components/layout/TitlebarTab";
import { StackTab } from "@/components/layout/StackTab";
import { stackGroupKey, titlebarKeyGroupOf, visibleTitlebarKeys, windowTitlebarItems } from "@/utils/titlebarItems";
import { useToggle } from "@/stores/toggleSettingsStore";
import { useLastActiveByHost, useSessionTabHandlers } from "@/hooks/useTitlebarTabState";
import { titlebarDropSlot } from "@/utils/titlebarDrop";

/** A split tab's title, noting how many more sessions it holds. */
function splitTitle(t: TFunction, label: string, more: number): string {
  return more > 0 ? t("layout.titleBar.splitLabelMore", { label, count: more }) : label;
}

interface TabStripProps {
  orientation?: TabStripOrientation;
  /** Render every tab as an icon-only tile (the collapsed side rail). */
  dense?: boolean;
}

/**
 * The window's tab list. Horizontal renders inside the title bar; vertical
 * renders inside the side tab rail. Both share the item model, menus, rename
 * state, drag/drop and scroll logic; only the axis and item surfaces differ.
 */
export function TabStrip({ orientation = "horizontal", dense = false }: TabStripProps) {
  const vertical = orientation === "vertical";
  const scope = useWorkspaceWindow();
  const { t } = useTranslation();
  const activeNav = useUIStore((s) => s.activeNav);
  const sftpPanelOpen = useUIStore((s) => s.sftpPanelOpen);
  const hostPanelPinned = useUIStore((s) => s.hostPanelPinned);
  const setHostPanelPinned = useUIStore((s) => s.setHostPanelPinned);
  const [grouped] = useToggle("group-tabs-by-host");
  const [showTabNumbers] = useToggle("tab-number");
  const { sessions: allSessions, activeSessionId } = useSessionStore();
  const sessions = useWindowSessions(allSessions);
  const connections = useAllConnections();
  const allSplitTabs = useLayoutStore((s) => s.splitTabs);
  const splitTabs = windowSplitTabs(allSplitTabs, sessions);
  const activeSplitTabId = useLayoutStore((s) => s.activeSplitTabId);
  const splitTabActive = useLayoutStore((s) => s.splitTabActive);
  const titlebarOrder = useLayoutStore((s) => s.titlebarOrder);
  const pinnedKeys = useLayoutStore((s) => s.pinnedKeys);
  const isPinned = (key: string) => pinnedKeys.includes(key);
  const syncTitlebarOrder = useLayoutStore((s) => s.syncTitlebarOrder);
  const isDraggingTitlebarItem = useDragStore((s) => s.isDragging && s.dragType === "tab");
  const isDraggingPane = useDragStore((s) => s.isDragging && s.dragType === "pane");
  const draggedSessionId = useDragStore((s) => s.sessionId);
  const dropTarget = useDragStore((s) => s.dropTarget);
  const titlebarDropActive = isDraggingPane && dropTarget?.type === "titlebar";
  const mcpOwners = useMcpOwnershipStore((s) => s.owners);
  const mcpBusy = useMcpOwnershipStore((s) => s.busy);

  const { pos: tabMenuPos, open: openTabMenu, close: closeTabMenu } = useContextMenu();
  const [menuTarget, setMenuTarget] = useState<{ kind: "session" | "split"; id: string } | null>(null);
  const [menuExtras, setMenuExtras] = useState<ContextMenuItem[]>([]);
  // The tab being renamed in place. Its label becomes an input; committing an
  // empty name clears it, so the tab falls back to its connection again.
  const [renaming, setRenaming] = useState<{ kind: "session" | "split"; id: string } | null>(null);
  const isRenaming = (kind: "session" | "split", id: string) =>
    renaming?.kind === kind && renaming.id === id;
  /** Starting a rename while the rail is collapsed expands it first, so the
   * inline editor has room instead of focusing an invisible field. */
  const beginRename = (target: { kind: "session" | "split"; id: string }) => {
    if (dense) useUIStore.getState().setSideTabCollapsed(false);
    setRenaming(target);
  };
  /**
   * A click on the label renames — but only on the tab the user is already on,
   * so clicking a background tab still just switches to it, and not on the
   * click that ends a drag.
   */
  const startRenameFromLabel = (
    e: React.MouseEvent,
    isActiveTab: boolean,
    target: { kind: "session" | "split"; id: string },
  ) => {
    if (!isActiveTab || shouldSuppressDragClick()) return;
    e.stopPropagation();
    beginRename(target);
  };

  // Closing the editor must not leave the keyboard on nothing: the terminal
  // the user was working in takes focus back.
  const endRename = (sessionId: string | undefined) => {
    setRenaming(null);
    if (sessionId) focusSession(sessionId);
  };
  const menuSession = menuTarget?.kind === "session" ? sessions.find((s) => s.id === menuTarget.id) ?? null : null;
  const menuSplitTab = menuTarget?.kind === "split" ? splitTabs.find((tab) => tab.id === menuTarget.id) ?? null : null;

  const activeSession = sessions.find((s) => s.id === activeSessionId);
  const lastActiveByHost = useLastActiveByHost(activeSession, sessions);
  const pinnedHost = hostPanelPinned && activeNav === "terminal" && !sftpPanelOpen && activeSession ? stackGroupKey(activeSession) : null;

  const draggedSession = titlebarDropActive ? sessions.find((session) => session.id === draggedSessionId) : null;
  const allKeys = visibleTitlebarKeys(allSessions, allSplitTabs);
  const visibleItemKeys = visibleTitlebarKeys(sessions, splitTabs);
  const titlebarItems = windowTitlebarItems(sessions, splitTabs, titlebarOrder, pinnedKeys, grouped);

  const activeItemKey = activeNav !== "terminal" || sftpPanelOpen
    ? null
    : splitTabActive ? `split:${activeSplitTabId}` : `session:${activeSessionId}`;
  const tabStrip = useTabStripScroll(`${activeItemKey}|${visibleItemKeys.length}`, orientation);
  const isDraggingIntoTitlebar = isDraggingTitlebarItem || isDraggingPane;

  useEffect(() => {
    if (!isDraggingIntoTitlebar) tabStrip.stopAutoScroll();
  }, [isDraggingIntoTitlebar, tabStrip.stopAutoScroll]);

  useEffect(() => {
    if (!scope) syncTitlebarOrder(allKeys, grouped ? titlebarKeyGroupOf : undefined);
  }, [scope, syncTitlebarOrder, allKeys.join("|"), grouped]);

  const handleTabClick = (sessionId: string) => {
    if (shouldSuppressDragClick()) return;
    activateSessionTab(sessionId);
  };

  const closeTabById = (sessionId: string) => {
    closeSessionTabs([sessionId]);
  };

  const handleTabClose = (e: React.MouseEvent, sessionId: string) => {
    e.stopPropagation();
    closeTabById(sessionId);
  };

  const sessionTabHandlers = useSessionTabHandlers({
    t, isRenaming, handleTabClick, handleTabClose, startRenameFromLabel,
    setRenaming: (target) => { if (target) beginRename(target); else setRenaming(null); },
    setMenuTarget, setMenuExtras, openTabMenu, endRename,
  });
  const stackTabProps = { sessions, connections, activeSessionId, activeNav, sftpPanelOpen, splitTabActive, setHostPanelPinned, lastActiveByHost, buildHandlers: sessionTabHandlers, orientation };

  const handleUnifiedTabClick = (tabId: string, paneId?: string) => {
    if (shouldSuppressDragClick()) return;
    activateSplitTabPane(tabId, paneId);
  };

  const closeUnifiedTab = (tabId: string) => {
    closeSplitTabSessions(tabId);
  };

  const handleUnifiedTabClose = (e: React.MouseEvent, tabId: string) => {
    e.stopPropagation();
    closeUnifiedTab(tabId);
  };

  const updateTitlebarDropTarget = (e: React.MouseEvent<HTMLDivElement>) => {
    const drag = useDragStore.getState();
    if (drag.dragType !== "pane" && drag.dragType !== "tab") return;
    if (drag.fromStackList) return;
    tabStrip.autoScrollNear(vertical ? e.clientY : e.clientX);
    if (tabStrip.ref.current) {
      drag.setDropTarget(titlebarDropSlot(tabStrip.ref.current, e.target as HTMLElement, e.clientX, e.clientY, orientation));
    }
  };

  const renderMcpBar = (key: string, sessionIds: string[]) => {
    const owners = sessionIds.map((id) => mcpOwners[id]).filter((o) => o !== undefined);
    const busy = sessionIds.some((id) => (mcpBusy[id] ?? 0) > 0);
    if (owners.length === 0 && !busy) return null;
    // Orphaned only if every owned session in this tab lost its client; an unowned,
    // merely-busy session (a live call against a user-opened session) is not an orphan.
    const disconnected = owners.length > 0 && owners.every((o) => o.clientId === null);
    return <McpMark variant="rail" testId={`mcp-bar-${key}`} busy={busy} disconnected={disconnected} />;
  };

  const mcpTooltip = (sessionIds: string[]): string | undefined =>
    mcpOwnerTitle(
      sessionIds.map((id) => mcpOwners[id]).find((o) => o !== undefined),
      t,
      {
        known: "panes.header.mcpTooltip",
        unknown: "panes.header.mcpTooltipUnknown",
        disconnected: "panes.header.mcpTooltipDisconnected",
      },
    );

  const renderTitlebarDropCue = (itemKey: string | null, placement: "before" | "after") => {
    if (dropTarget?.type !== "titlebar" || dropTarget.targetKey !== itemKey || (dropTarget.placement ?? "after") !== placement) return null;
    if (titlebarDropActive && draggedSession) {
      return <DetachedPanePreview key={`preview-${itemKey ?? "end"}-${placement}`} session={draggedSession} orientation={orientation} />;
    }
    if (!isDraggingTitlebarItem) return null;
    return (
      <div
        key={`marker-${itemKey ?? "end"}-${placement}`}
        className={`${vertical ? "w-full h-0.5" : "h-7 w-0.5"} rounded-full shrink-0 bg-(--t-accent)`}
      />
    );
  };

  return (
    <>
      <div
        className={
          vertical
            ? "flex flex-col flex-1 min-h-0 w-full rounded-xl transition-colors"
            : "flex items-center gap-1.5 flex-1 h-full min-w-0 rounded-xl transition-colors"
        }
        style={{
          background: titlebarDropActive
            ? "color-mix(in srgb, var(--t-accent) 10%, transparent)"
            : undefined,
        }}
        onMouseEnter={updateTitlebarDropTarget}
        onMouseMove={updateTitlebarDropTarget}
        onMouseLeave={() => {
          tabStrip.stopAutoScroll();
          clearTitlebarDropTarget();
        }}
      >
        <div
          ref={tabStrip.ref}
          data-testid="titlebar-tab-strip"
          className={
            vertical
              ? "flex flex-col gap-1.5 min-h-0 flex-1 w-full overflow-y-auto scrollbar-none px-1 py-1"
              : "flex items-center gap-1.5 h-full min-w-0 overflow-x-auto scrollbar-none"
          }
          style={fadeMask(tabStrip.overflow, orientation)}
        >
          {titlebarItems.map((item, idx) => {
            const tabIndex = showTabNumbers ? idx + 1 : undefined;
            if (item.type === "split") {
              const tab = item.tab;
              const tabSessionIds = getPaneSessionIds(tab.root);
              const tabActiveLeaf = findLeaf(tab.root, tab.activePaneId) ?? firstLeaf(tab.root);
              const tabActiveSession = tabActiveLeaf ? sessions.find((session) => session.id === tabActiveLeaf.sessionId) : null;
              const isActiveSplitTab = splitTabActive && activeSplitTabId === tab.id && activeNav === "terminal" && !sftpPanelOpen;
              const splitTabTitle = t("layout.titleBar.unifiedSplitTab");
              const splitTabMcpTooltip = mcpTooltip(tabSessionIds);
              const splitLabel = splitTabLabel(tab, tabActiveSession ?? undefined, t("layout.titleBar.splitFallback"));

              return (
                <div key={item.key} className="contents">
                  {renderTitlebarDropCue(item.key, "before")}
                  <TitlebarTab
                    itemKey={item.key}
                    index={tabIndex}
                    active={isActiveSplitTab}
                    icon={<Icon icon="lucide:layout-dashboard" width={18} />}
                    label={splitTitle(t, splitLabel, tabSessionIds.length - 1)}
                    title={splitTabMcpTooltip ? `${splitTabTitle}\n${splitTabMcpTooltip}` : splitTabTitle}
                    mcpBar={renderMcpBar(tab.id, tabSessionIds)}
                    renaming={isRenaming("split", tab.id)}
                    renameValue={splitLabel}
                    renameAriaLabel={t("layout.titleBar.renameTab")}
                    onRenameCommit={(name) => { useLayoutStore.getState().renameSplitTab(tab.id, name); endRename(tabActiveSession?.id); }}
                    onRenameCancel={() => endRename(tabActiveSession?.id)}
                    onClick={() => handleUnifiedTabClick(tab.id)}
                    onLabelClick={(e) => startRenameFromLabel(e, isActiveSplitTab, { kind: "split", id: tab.id })}
                    onClose={(e) => handleUnifiedTabClose(e, tab.id)}
                    onContextMenu={(e) => { setMenuTarget({ kind: "split", id: tab.id }); openTabMenu(e); }}
                    onDoubleClick={() => beginRename({ kind: "split", id: tab.id })}
                    onPointerDown={(e) => {
                      if (e.button === 0) useDragStore.getState().beginSplitTabDrag(tab.id, e.clientX, e.clientY);
                      if (e.button === 1) { e.preventDefault(); handleUnifiedTabClose(e, tab.id); }
                    }}
                    sessionIds={tabSessionIds}
                    closeTitle={t("layout.titleBar.closeTab")}
                    compact={dense || (!vertical && isPinned(item.key))}
                    pinned={isPinned(item.key)}
                    orientation={orientation}
                  />
                  {renderTitlebarDropCue(item.key, "after")}
                </div>
              );
            }

            if (item.type === "stack") {
              return (
                <div key={item.key} className="contents">
                  {renderTitlebarDropCue(item.key, "before")}
                  <StackTab
                    itemKey={item.key}
                    index={tabIndex}
                    groupKey={item.groupKey}
                    members={item.members}
                    mcpBar={renderMcpBar(item.key, item.members.map((m) => m.id))}
                    title={mcpTooltip(item.members.map((m) => m.id))}
                    panelShowsThisHost={pinnedHost === item.groupKey}
                    compact={dense}
                    {...stackTabProps}
                  />
                  {renderTitlebarDropCue(item.key, "after")}
                </div>
              );
            }

            const session = item.session;
            const isActive = session.id === activeSessionId && activeNav === "terminal" && !sftpPanelOpen && !splitTabActive;
            const panelShowsThisSession = pinnedHost === stackGroupKey(session);
            const statusTone = sessionStatusTone(session.status);
            const connection = connections.find((c) => c.id === session.connectionId);
            const tabIcon = sessionTabIcon(session, connection, isActive, statusTone);

            return (
              <div key={item.key} className="contents">
                {renderTitlebarDropCue(item.key, "before")}
                <TitlebarTab
                  itemKey={item.key}
                  index={tabIndex}
                  active={isActive}
                  icon={tabIcon}
                  label={sessionLabel(session)}
                  title={mcpTooltip([session.id])}
                  mcpBar={renderMcpBar(session.id, [session.id])}
                  compact={dense || (!vertical && isPinned(item.key))}
                  pinned={isPinned(item.key)}
                  orientation={orientation}
                  trailing={isProduction(connection) ? <StatusDot tone="error" size="sm" label={t("database.session.production")} /> : undefined}
                  {...sessionTabHandlers(session, item.key, isActive, [pinListExtra(t, panelShowsThisSession, () => (panelShowsThisSession ? setHostPanelPinned(false) : pinHostList(session.id)))])}
                />
                {renderTitlebarDropCue(item.key, "after")}
              </div>
            );
          })}

          {renderTitlebarDropCue(null, "after")}
        </div>

        {!vertical && <NewTabButton />}
      </div>

      {tabMenuPos && (menuSession || menuSplitTab) && (
        <ContextMenu
          items={menuSession
            ? sessionMenuItems({
                session: menuSession,
                t,
                closeLabel: t("layout.titleBar.closeTab"),
                onClose: () => closeTabById(menuSession.id),
                onRename: () => beginRename({ kind: "session", id: menuSession.id }),
                pluginItems: sessionPluginMenuItems(menuSession, menuSession.id === activeSessionId && activeNav === "terminal" && !sftpPanelOpen && !splitTabActive),
                extras: [...menuExtras, ...terminalWindowMenu(`session:${menuSession.id}`, scope?.id)],
              })
            : [...terminalWindowMenu(`split:${menuSplitTab!.id}`, scope?.id), ...splitTabMenuItems({
                tab: menuSplitTab!,
                t,
                onFocusPane: (paneId) => handleUnifiedTabClick(menuSplitTab!.id, paneId),
                onClose: () => closeUnifiedTab(menuSplitTab!.id),
                onRename: () => beginRename({ kind: "split", id: menuSplitTab!.id }),
              })]}
          pos={tabMenuPos}
          onClose={closeTabMenu}
        />
      )}
    </>
  );
}

export function NewTabButton({ compact = false }: { compact?: boolean }) {
  const { t } = useTranslation();
  const { createRipple, rippleEls } = useRipple();
  const buttonRef = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  return (
    <>
      <button
        ref={buttonRef}
        onClick={() => setOpen((o) => !o)}
        onPointerDown={createRipple}
        className={`flex items-center justify-center ${compact ? "w-8 h-8" : "w-9 h-9"} rounded-xl shrink-0 transition-colors relative overflow-hidden`}
        style={{
          color: open ? "var(--t-tab-active-text)" : "var(--t-text-dim)",
          background: open ? "var(--t-bg-toolbar)" : "transparent",
        }}
        onMouseEnter={(e) => {
          if (!open) {
            (e.currentTarget as HTMLButtonElement).style.color = "var(--t-tab-active-text)";
            (e.currentTarget as HTMLButtonElement).style.background = "var(--t-bg-toolbar)";
          }
        }}
        onMouseLeave={(e) => {
          if (!open) {
            (e.currentTarget as HTMLButtonElement).style.color = "var(--t-text-dim)";
            (e.currentTarget as HTMLButtonElement).style.background = "transparent";
          }
        }}
        title={t("layout.titleBar.newSession")}
      >
        {rippleEls}
        <Icon icon="lucide:plus" width={compact ? 18 : 22} />
      </button>
      <NewSessionPopover open={open} anchorRef={buttonRef} onClose={() => setOpen(false)} />
    </>
  );
}

function DetachedPanePreview({ session, orientation }: {
  session: ReturnType<typeof useSessionStore.getState>["sessions"][number];
  orientation: TabStripOrientation;
}) {
  const vertical = orientation === "vertical";
  const connections = useAllConnections();
  const connection = connections.find((c) => c.id === session.connectionId);
  return (
    <div
      className={`pointer-events-none flex items-center gap-2 h-9 px-2 rounded-xl text-base font-medium-bold transition-all ${vertical ? "w-full min-w-0" : "shrink-0"}`}
      style={{ ...tabSurfaceStyle(true), boxShadow: "0 0 0 1px color-mix(in srgb, var(--t-accent) 35%, transparent)" }}
    >
      {sessionTabIcon(session, connection, true, sessionStatusTone(session.status))}
      <span className={`${vertical ? "flex-1 min-w-0" : "max-w-[140px]"} truncate`}>{sessionLabel(session)}</span>
    </div>
  );
}
