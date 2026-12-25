import type { ReactNode } from "react";
import { Icon } from "@iconify/react";
import type { TFunction } from "i18next";
import type { Connection, TerminalSession } from "@/types";
import { getConnectionIcon, getConnectionIconColor } from "@/utils/icons";
import { connectionIconKey } from "@/utils/iconOptions";
import { InlineNameEditor } from "@/components/shared/InlineNameEditor";
import { StatusDot } from "@/components/shared/StatusDot";
import { STATUS_TONE_COLOR, type StatusTone } from "@/utils/statusTone";
import type { ContextMenuItem } from "@/components/shared/ContextMenu";
import { useDragStore } from "@/stores/dragStore";
import { sessionLabel } from "@/utils/sessionLabel";
import { TabCloseControl } from "@/components/shared/TabCloseControl";
import { DESKTOP_ICON, EDITOR_ICON } from "@/lib/conceptIcons";
import type { TabStripOrientation } from "@/hooks/useTabStripScroll";
import { TAB_SHORTCUT_COUNT } from "@/stores/shortcutStore";

export function sessionTabIcon(
  session: TerminalSession,
  connection: Connection | undefined,
  active: boolean,
  tone: StatusTone,
): ReactNode {
  const isLocal = session.type === "local";
  const glyph = isLocal ? "lucide:terminal" : session.type === "web" ? "lucide:globe" : session.type === "desktop" ? DESKTOP_ICON : session.type === "editor" ? EDITOR_ICON : null;
  const connectionIcon = !isLocal && connection ? connectionIconKey(connection) : null;
  const distroIcon = connectionIcon ? getConnectionIcon(connectionIcon) : null;
  const distroBg = connectionIcon ? getConnectionIconColor(connectionIcon) : null;

  if (distroIcon) {
    return (
      <span
        className="flex items-center justify-center size-6 rounded-md shrink-0"
        style={{ background: distroBg ?? "transparent", color: "#fff" }}
      >
        <Icon icon={distroIcon} width={16} />
      </span>
    );
  }
  if (session.type === "web" && session.webIcon) {
    return (
      <span className="flex items-center justify-center size-6 rounded-md shrink-0">
        <img src={session.webIcon} alt="" width={16} height={16} className="size-4 object-contain" />
      </span>
    );
  }
  if (glyph) {
    return (
      <span
        className="flex items-center justify-center size-6 rounded-md shrink-0"
        style={{ color: active ? "var(--t-tab-active-text)" : STATUS_TONE_COLOR[tone] }}
      >
        <Icon icon={glyph} width={14} />
      </span>
    );
  }
  return <StatusDot tone={tone} />;
}

export function tabSurfaceStyle(active: boolean): React.CSSProperties {
  return {
    background: active ? "var(--t-tab-active-bg)" : "var(--t-tab-bg)",
    color: active ? "var(--t-tab-active-text)" : "var(--t-text-secondary)",
    border: active ? "1px solid var(--t-tab-active-border)" : "1px solid transparent",
  };
}

interface SessionTabHandlerDeps {
  t: TFunction;
  isRenaming: (id: string) => boolean;
  activate: (id: string) => void;
  close: (e: React.MouseEvent, id: string) => void;
  startRenameFromLabel: (e: React.MouseEvent, isActive: boolean, id: string) => void;
  startRename: (id: string) => void;
  openMenu: (e: React.MouseEvent, id: string, extras: ContextMenuItem[]) => void;
  commitRename: (id: string, name: string) => void;
  cancelRename: (id: string) => void;
}

export function buildSessionTabHandlers(deps: SessionTabHandlerDeps) {
  return (session: TerminalSession, itemKey: string, isActive: boolean, extras: ContextMenuItem[] = []) => ({
    onClick: () => deps.activate(session.id),
    onLabelClick: (e: React.MouseEvent) => deps.startRenameFromLabel(e, isActive, session.id),
    onClose: (e: React.MouseEvent) => deps.close(e, session.id),
    onContextMenu: (e: React.MouseEvent) => deps.openMenu(e, session.id, extras),
    onDoubleClick: () => deps.startRename(session.id),
    onPointerDown: (e: React.PointerEvent) => {
      if (e.button === 0) useDragStore.getState().beginTabDrag(session.id, e.clientX, e.clientY, itemKey);
      if (e.button === 1) { e.preventDefault(); deps.close(e, session.id); }
    },
    renaming: deps.isRenaming(session.id),
    renameValue: sessionLabel(session),
    renameAriaLabel: deps.t("layout.titleBar.renameTab"),
    onRenameCommit: (name: string) => deps.commitRename(session.id, name),
    onRenameCancel: () => deps.cancelRename(session.id),
    sessionIds: [session.id],
    closeTitle: deps.t("layout.titleBar.closeTab"),
  });
}

export function TitlebarTab({
  itemKey,
  index,
  active,
  icon,
  label,
  title,
  mcpBar,
  trailing,
  renaming,
  renameValue,
  renameAriaLabel,
  onRenameCommit,
  onRenameCancel,
  onClick,
  onLabelClick,
  onClose,
  onContextMenu,
  onDoubleClick,
  onPointerDown,
  onMouseEnter,
  onMouseLeave,
  buttonRef,
  sessionIds = [],
  closeTitle = "",
  compact = false,
  orientation = "horizontal",
  pinned = false,
  showTrailingInCompact = false,
}: {
  itemKey: string;
  /** 1-based visual position in the titlebar strip. */
  index?: number;
  active: boolean;
  icon: ReactNode;
  label: ReactNode;
  title?: string;
  mcpBar?: ReactNode;
  trailing?: ReactNode;
  renaming: boolean;
  renameValue: string;
  renameAriaLabel: string;
  onRenameCommit: (name: string) => void;
  onRenameCancel: () => void;
  onClick: () => void;
  onLabelClick: (e: React.MouseEvent) => void;
  onClose?: (e: React.MouseEvent) => void;
  onContextMenu: (e: React.MouseEvent) => void;
  onDoubleClick: () => void;
  onPointerDown: (e: React.PointerEvent) => void;
  onMouseEnter?: (e: React.MouseEvent) => void;
  onMouseLeave?: (e: React.MouseEvent) => void;
  buttonRef?: React.Ref<HTMLButtonElement>;
  sessionIds?: string[];
  closeTitle?: string;
  compact?: boolean;
  orientation?: TabStripOrientation;
  pinned?: boolean;
  /** Keep the trailing content (e.g. a stack's count and list button) visible when compact. */
  showTrailingInCompact?: boolean;
}) {
  const vertical = orientation === "vertical";
  if (renaming) {
    return (
      <div
        data-titlebar-key={itemKey}
        className={`relative flex items-center gap-2 h-9 px-2 rounded-xl text-base font-medium-bold shrink-0 overflow-hidden ${vertical ? "w-full min-w-0" : ""}`}
        style={tabSurfaceStyle(active)}
      >
        <TabIndex index={index} compact={compact} />
        {icon}
        <InlineNameEditor
          value={renameValue}
          ariaLabel={renameAriaLabel}
          onCommit={onRenameCommit}
          onCancel={onRenameCancel}
        />
      </div>
    );
  }

  const names = [renameValue, title].filter(Boolean);
  return (
    <button
      ref={buttonRef}
      data-titlebar-key={itemKey}
      data-strip-active={active}
      data-pinned={pinned || undefined}
      aria-current={active ? "true" : undefined}
      aria-label={compact ? names.join(" — ") || undefined : undefined}
      onClick={onClick}
      onContextMenu={onContextMenu}
      onDoubleClick={onDoubleClick}
      onPointerDown={onPointerDown}
      className={`group relative flex items-center rounded-xl text-base font-medium-bold shrink-0 transition-all ${
        vertical
          ? `w-full min-w-0 ${
              compact
                ? showTrailingInCompact
                  ? "flex-col justify-center gap-0 h-auto min-h-9 py-0.5"
                  : "h-9 justify-center"
                : "gap-2 h-9 px-2 overflow-hidden"
            }`
          : `${compact ? "h-9 w-10 justify-center" : "h-9 gap-2 px-2 overflow-hidden"}`
      }`}
      title={compact ? names.join("\n") : title}
      style={tabSurfaceStyle(active)}
      onMouseEnter={(e) => {
        if (!active) {
          (e.currentTarget as HTMLButtonElement).style.background = "var(--t-bg-toolbar)";
          (e.currentTarget as HTMLButtonElement).style.color = "var(--t-text-primary)";
        }
        onMouseEnter?.(e);
      }}
      onMouseLeave={(e) => {
        if (!active) {
          (e.currentTarget as HTMLButtonElement).style.background = "var(--t-tab-bg)";
          (e.currentTarget as HTMLButtonElement).style.color = "var(--t-text-secondary)";
        }
        onMouseLeave?.(e);
      }}
    >
      {mcpBar}
      <TabIndex index={index} compact={compact} />
      {compact ? (
        <span className="relative inline-flex">
          {icon}
          <TabCloseControl variant="badge" sessionIds={sessionIds} active={active} closeTitle={closeTitle} onClose={() => {}} />
        </span>
      ) : icon}
      {pinned && !compact && (
        <span className="shrink-0 opacity-60" data-pin-indicator>
          <Icon icon="lucide:pin" width={12} />
        </span>
      )}
      {!compact && <span className={`${vertical ? "flex-1 min-w-0 truncate text-left" : "max-w-[140px] truncate"}`} onClick={onLabelClick}>
        {label}
      </span>}
      {(!compact || showTrailingInCompact) && trailing}
      {!compact && onClose && (
        <TabCloseControl
          variant="tab"
          sessionIds={sessionIds}
          active={active}
          closeTitle={closeTitle}
          onClose={onClose}
        />
      )}
    </button>
  );
}

function TabIndex({ index, compact }: { index?: number; compact: boolean }) {
  if (index === undefined || compact || index > TAB_SHORTCUT_COUNT) return null;
  return (
    <span
      data-tab-number={index}
      aria-hidden="true"
      className="shrink-0 text-2xs font-mono tabular-nums opacity-60"
    >
      {index}
    </span>
  );
}
