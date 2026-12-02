// Top strip of the database page: the connection library button and one tab
// per open session (engine logo, name, database, environment, read-only lock,
// transaction and activity state). Closing goes through the close guard.
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { ContextMenu, useContextMenu } from "@/components/shared/ContextMenu";
import { StatusDot } from "@/components/shared/StatusDot";
import { TabCloseControl } from "@/components/shared/TabCloseControl";
import { fadeMask, useTabStripScroll } from "@/hooks/useTabStripScroll";
import type { StatusTone } from "@/utils/statusTone";
import type { WorkbenchSession } from "@/stores/databaseWorkbenchStore";
import { environmentColor } from "../connections/openConnection";
import { EngineLogo, EnvironmentBadge, ReadOnlyLock } from "../connections/badges";
import { ToolButton } from "./results/ToolButton";
import { middleClickClose, stripTabKeyDown } from "./stripKeys";

const STATUS_TONE: Record<WorkbenchSession["status"], StatusTone> = {
  connected: "connected",
  busy: "connecting",
  error: "error",
};

export interface SessionStripProps {
  sessions: readonly WorkbenchSession[];
  /** "" when the connection library is shown. */
  activeId: string;
  onSelect: (sessionId: string) => void;
  onClose: (sessionId: string) => void;
}

function SessionTab({
  session,
  active,
  focusable,
  onSelect,
  onClose,
  onMenu,
}: {
  session: WorkbenchSession;
  active: boolean;
  /** Reachable with Tab (the active tab, or the first one while the library is shown). */
  focusable: boolean;
  onSelect: () => void;
  onClose: () => void;
  onMenu: (e: React.MouseEvent) => void;
}) {
  const { t } = useTranslation();
  const color = environmentColor(session.environment, session.color);
  const showDatabase = !!session.database && session.database !== session.name;
  const statusLabel = t("database.workbench.session.status." + session.status);
  const tooltip = [
    session.name,
    showDatabase ? session.database : "",
    session.serverVersion,
    session.writable ? "" : t("database.workbench.status.readOnly"),
  ]
    .filter(Boolean)
    .join("\n");
  return (
    <div
      role="tab"
      aria-selected={active}
      tabIndex={focusable ? 0 : -1}
      data-strip-active={active}
      data-session-id={session.id}
      title={tooltip}
      onClick={onSelect}
      onContextMenu={onMenu}
      {...middleClickClose(onClose)}
      onKeyDown={(e) => stripTabKeyDown(e, { select: onSelect, close: onClose })}
      className={`group relative flex items-center gap-1.5 h-7 pl-1.5 pr-0.5 rounded-md text-[13px] shrink-0 max-w-[18rem] cursor-default select-none border transition-colors focus-visible:outline-2 focus-visible:outline-(--t-accent) ${
        active
          ? "bg-(--t-tab-active-bg) text-(--t-tab-active-text) border-(--t-tab-active-border)"
          : "border-transparent text-(--t-text-secondary) hover:bg-(--t-bg-card-hover) hover:text-(--t-text-primary)"
      }`}
    >
      {color && (
        <span
          aria-hidden
          className="absolute left-2 right-2 -top-px h-[2px] rounded-b-full"
          style={{ background: color }}
        />
      )}
      <EngineLogo engine={session.engine} size={18} />
      <span className="truncate font-medium">{session.name}</span>
      {showDatabase && (
        <span className="truncate text-(--t-text-dim) text-xs">{session.database}</span>
      )}
      <EnvironmentBadge environment={session.environment} color={session.color} compact />
      {!session.writable && <ReadOnlyLock size={12} />}
      {session.transaction.open && (
        <span
          title={t("database.workbench.status.transactionOpen", {
            count: session.transaction.statements,
          })}
          className="shrink-0 px-1 rounded-sm text-[10px] font-bold leading-4 text-(--t-status-warning) bg-[color-mix(in_srgb,var(--t-status-warning)_16%,transparent)]"
        >
          {t("database.workbench.session.transactionBadge")}
        </span>
      )}
      <StatusDot
        tone={STATUS_TONE[session.status]}
        size="sm"
        motion={session.status === "busy" ? "pulse" : undefined}
        label={statusLabel}
        className="mx-0.5"
      />
      <TabCloseControl
        variant="row"
        sessionIds={[]}
        active={active}
        closeTitle={t("database.workbench.session.close", { name: session.name })}
        onClose={onClose}
      />
    </div>
  );
}

export function SessionStrip({ sessions, activeId, onSelect, onClose }: SessionStripProps) {
  const { t } = useTranslation();
  const scroll = useTabStripScroll(activeId || null);
  const menu = useContextMenu();
  const [menuSession, setMenuSession] = useState<string | null>(null);
  return (
    <nav
      aria-label={t("database.workbench.session.stripLabel")}
      className="flex items-center gap-1 h-10 px-1.5 shrink-0 border-b border-(--t-border) bg-(--t-bg-toolbar)"
    >
      <ToolButton
        icon="lucide:library"
        label={t("database.workbench.session.library")}
        text={t("database.workbench.session.library")}
        pressed={activeId === ""}
        onClick={() => onSelect("")}
      />
      <span aria-hidden className="mx-0.5 h-4 w-px shrink-0 bg-(--t-border)" />
      <div
        ref={scroll.ref}
        role="tablist"
        aria-label={t("database.workbench.session.sessions")}
        className="flex items-center gap-1 h-full min-w-0 overflow-x-auto scrollbar-none"
        style={fadeMask(scroll.overflow)}
      >
        {sessions.map((session, index) => (
          <SessionTab
            key={session.id}
            session={session}
            active={session.id === activeId}
            focusable={session.id === activeId || (!activeId && index === 0)}
            onSelect={() => onSelect(session.id)}
            onClose={() => onClose(session.id)}
            onMenu={(e) => {
              setMenuSession(session.id);
              menu.open(e);
            }}
          />
        ))}
      </div>
      <ToolButton
        icon="lucide:plus"
        label={t("database.workbench.session.open")}
        onClick={() => onSelect("")}
      />
      {menu.pos && menuSession && (
        <ContextMenu
          pos={menu.pos}
          onClose={menu.close}
          items={[
            {
              label: t("database.workbench.session.disconnect"),
              icon: "lucide:unplug",
              onClick: () => onClose(menuSession),
            },
            {
              label: t("database.workbench.session.closeOthers"),
              icon: "lucide:x",
              disabledReason:
                sessions.length < 2 ? t("database.workbench.session.noOtherSessions") : undefined,
              onClick: () =>
                sessions.filter((s) => s.id !== menuSession).forEach((s) => onClose(s.id)),
            },
          ]}
        />
      )}
    </nav>
  );
}
