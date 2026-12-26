import { useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type MouseEvent } from "react";
import { useTranslation } from "react-i18next";
import type { Connection } from "@/types";
import { hostAddress, useConnectFromHome } from "@/components/home/hostDisplay";
import { PanelIconButton, SidePanelColumn, sidePanelWidthStyles } from "@/components/layout/SidePanelColumn";
import { ConnectionAvatar } from "@/components/shared/ConnectionAvatar";
import { ContextMenu, useContextMenu } from "@/components/shared/ContextMenu";
import { HostFilterInput } from "@/components/shared/HostFilterInput";
import { HostPickerEmpty, HostPickerTree } from "@/components/shared/HostPickerTree";
import { StatusDot } from "@/components/shared/StatusDot";
import { reasonTitle } from "@/components/shared/greyed";
import { useAllFolders } from "@/hooks/useAllFolders";
import { useCanConnect } from "@/hooks/useCanConnect";
import { useHostMenu } from "@/hooks/useHostMenu";
import { useHostPicker } from "@/hooks/useHostPicker";
import { usePermissions } from "@/hooks/usePermission";
import { duplicateHost } from "@/services/duplicateHost";
import { connectionTarget, refuseWhilePreviewing } from "@/services/previewGuard";
import { useConnectionStore } from "@/stores/connectionStore";
import { useHostTreeStore } from "@/stores/hostTreeStore";
import { useSessionStore } from "@/stores/sessionStore";
import { useToggle } from "@/stores/toggleSettingsStore";
import { editHostOnPage, HOST_TREE_WIDTH, useUIStore } from "@/stores/uiStore";
import { connectionDisplayName } from "@/utils/connectionDisplayName";
import { newerVersionReason } from "@/utils/connectionType";
import { vaultIdOf } from "@/utils/hostPickerTree";
import { notifyError } from "@/utils/notifyError";
import { sessionStatusTone, type StatusTone } from "@/utils/statusTone";
import { worstStatus } from "@/utils/titlebarItems";
import { toggled } from "@/utils/toggled";

const SCROLL_SAVE_DELAY = 200;

const setCollapsed = (ids: Iterable<string>) => useHostTreeStore.setState({ collapsedFolderIds: [...ids] });

export function HostTreePanel() {
  const [enabled] = useToggle("host-tree");
  const inTerminal = useUIStore((s) => s.activeNav === "terminal" && !s.sftpPanelOpen);
  return enabled && inTerminal ? <HostTree /> : null;
}

function HostTree() {
  const { t } = useTranslation();
  const open = useUIStore((s) => s.hostTreeOpen);
  const width = useUIStore((s) => s.hostTreeWidth);
  const setWidth = useUIStore((s) => s.setHostTreeWidth);
  const toggleOpen = useUIStore((s) => s.toggleHostTree);
  const collapsedFolderIds = useHostTreeStore((s) => s.collapsedFolderIds);
  const sortMode = useUIStore((s) => s.homeSortMode);
  const [query, setQuery] = useState("");
  const searching = query.trim() !== "";
  const collapse = useMemo(() => {
    const folderIds = new Set(collapsedFolderIds);
    return { folderIds, toggle: (id: string) => setCollapsed(toggled(folderIds, id)) };
  }, [collapsedFolderIds]);
  const { rows, toggleFolder, hasHosts } = useHostPicker({ query, sortMode, collapse });
  const hostFolders = useAllFolders().filter((f) => f.object_type === "connection");
  const noFolders = searching || hostFolders.length === 0;

  const sessions = useSessionStore((s) => s.sessions);
  const activeSessionId = useSessionStore((s) => s.activeSessionId);
  const activeHostId = sessions.find((s) => s.id === activeSessionId)?.connectionId;
  const connect = useConnectFromHome();
  const scroll = useSavedScroll(searching, rows.length, collapsedFolderIds);

  const menu = useContextMenu();
  const [menuHostId, setMenuHostId] = useState<string | null>(null);
  const menuRow = rows.find((row) => row.kind === "host" && row.connection.id === menuHostId);

  return (
    <SidePanelColumn
      testId="host-tree"
      open={open}
      side="left"
      {...sidePanelWidthStyles(width, 8)}
      resize={{
        min: HOST_TREE_WIDTH.min,
        max: HOST_TREE_WIDTH.max,
        defaultWidth: HOST_TREE_WIDTH.default,
        onChange: setWidth,
        label: t("layout.hostTree.resize"),
      }}
    >
      <div className="flex items-center justify-between gap-2 pl-4 pr-2 pt-3 pb-2 shrink-0">
        <p className="text-sm font-medium truncate text-(--t-text-bright)">{t("common.entity.hosts")}</p>
        <div className="flex items-center gap-0.5 shrink-0">
          <PanelIconButton title={t("layout.hostTree.expandAll")} icon="lucide:unfold-vertical" iconWidth={14} disabled={noFolders} onClick={() => setCollapsed([])} />
          <PanelIconButton title={t("layout.hostTree.collapseAll")} icon="lucide:fold-vertical" iconWidth={14} disabled={noFolders} onClick={() => setCollapsed(hostFolders.map((f) => f.id))} />
          <PanelIconButton title={t("layout.hostTree.hide")} icon="lucide:panel-left-close" iconWidth={15} onClick={toggleOpen} />
        </div>
      </div>
      <div className="flex px-2 pb-2 shrink-0">
        <HostFilterInput value={query} onChange={setQuery} />
      </div>
      <div {...scroll} data-testid="host-tree-list" className="flex-1 overflow-y-auto px-2 pb-2" onKeyDown={moveFocus}>
        <HostPickerEmpty hasHosts={hasHosts} hasMatches={rows.length > 0} />
        <HostPickerTree
          rows={rows}
          recent={[]}
          onToggleFolder={toggleFolder}
          renderHost={(c) => {
            const open = sessions.filter((s) => s.connectionId === c.id);
            return (
              <HostTreeRow
                connection={c}
                active={c.id === activeHostId}
                tone={open.length > 0 ? sessionStatusTone(worstStatus(open)) : undefined}
                onConnect={connect}
                onContextMenu={(e) => { setMenuHostId(c.id); menu.open(e); }}
              />
            );
          }}
        />
      </div>
      {menu.pos && menuRow?.kind === "host" && (
        <HostTreeMenu connection={menuRow.connection} pos={menu.pos} onClose={menu.close} onConnect={connect} />
      )}
    </SidePanelColumn>
  );
}

function HostTreeRow({ connection, active, tone, onConnect, onContextMenu }: {
  connection: Connection;
  active: boolean;
  tone: StatusTone | undefined;
  onConnect: (c: Connection) => void;
  onContextMenu: (e: MouseEvent) => void;
}) {
  const { t } = useTranslation();
  const canConnect = useCanConnect(connection);
  const reason = newerVersionReason(connection, t) ?? (canConnect ? null : t("common.error.connectNotAllowed"));
  const connect = () => { if (!reason) onConnect(connection); };
  return (
    <button
      type="button"
      data-host-tree-host={connection.id}
      aria-disabled={!!reason}
      aria-current={active || undefined}
      {...reasonTitle(reason, hostAddress(connection))}
      // Only a key press reports detail 0. WebKit on macOS does not focus a clicked button.
      onClick={(e) => { if (e.detail === 0) connect(); else e.currentTarget.focus(); }}
      onDoubleClick={connect}
      onContextMenu={onContextMenu}
      className={`w-full flex items-center gap-2 pl-7 pr-2.5 py-1 rounded-lg text-left transition-colors outline-hidden focus:bg-(--t-bg-elevated) ${active ? "bg-(--t-bg-card-hover)" : "hover:bg-(--t-bg-elevated)"} ${reason ? "opacity-50 cursor-not-allowed" : ""}`}
    >
      <ConnectionAvatar connection={connection} size={18} />
      <span className={`flex-1 min-w-0 truncate text-xs ${active ? "text-(--t-text-bright) font-medium" : "text-(--t-text-primary)"}`}>
        {connectionDisplayName(connection)}
      </span>
      {tone && <StatusDot tone={tone} size="sm" />}
    </button>
  );
}

function HostTreeMenu({ connection, pos, onClose, onConnect }: {
  connection: Connection;
  pos: { x: number; y: number };
  onClose: () => void;
  onConnect: (c: Connection) => void;
}) {
  const can = usePermissions();
  const { items } = useHostMenu({
    connection,
    canEdit: can("EDIT_CONNECTIONS", vaultIdOf(connection), connection.id),
    onPage: false,
    onConnect,
    onEdit: (c) => editHostOnPage(c.id),
    onDuplicate: (c) => void duplicateHost(c).catch(notifyError),
    onDelete: (id) => {
      if (!refuseWhilePreviewing(connectionTarget(id))) useConnectionStore.getState().deleteConnection(id).catch(notifyError);
    },
  });
  return <ContextMenu items={items} pos={pos} onClose={onClose} />;
}

/** Restores the saved position, and again when a filter is cleared. */
function useSavedScroll(searching: boolean, rowCount: number, collapsedFolderIds: string[]) {
  const ref = useRef<HTMLDivElement>(null);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  /** Set until the user moves the list: team hosts load late, below the saved position or above it. */
  const restoring = useRef<{ target: number; reached: number; collapsedFolderIds: string[] } | null>(null);
  useLayoutEffect(() => {
    const saved = useHostTreeStore.getState();
    restoring.current = searching ? null : { target: saved.scrollTop, reached: 0, collapsedFolderIds: saved.collapsedFolderIds };
  }, [searching]);
  useLayoutEffect(() => {
    const restore = restoring.current;
    if (!ref.current || !restore) return;
    // The user is at work in the list; folders opening must not make it jump.
    if (restore.collapsedFolderIds !== collapsedFolderIds) { restoring.current = null; return; }
    ref.current.scrollTop = restore.target;
    restore.reached = ref.current.scrollTop;
  }, [searching, rowCount, collapsedFolderIds]);
  const onScroll = () => {
    const scrollTop = ref.current?.scrollTop ?? 0;
    if (searching || scrollTop === restoring.current?.reached) return;
    restoring.current = null;
    clearTimeout(timer.current);
    timer.current = setTimeout(() => useHostTreeStore.setState({ scrollTop }), SCROLL_SAVE_DELAY);
  };
  return { ref, onScroll };
}

function moveFocus(e: KeyboardEvent<HTMLDivElement>) {
  const step = e.key === "ArrowDown" ? 1 : e.key === "ArrowUp" ? -1 : 0;
  if (!step) return;
  e.preventDefault();
  const buttons = [...e.currentTarget.querySelectorAll("button")];
  buttons[buttons.indexOf(e.target as HTMLButtonElement) + step]?.focus();
}
