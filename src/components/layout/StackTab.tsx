import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Icon } from "@iconify/react";
import type { ContextMenuItem } from "@/components/shared/ContextMenu";
import type { Connection, TerminalSession } from "@/types";
import type { NavItem } from "@/stores/uiStore";
import { TitlebarTab, sessionTabIcon, buildSessionTabHandlers } from "@/components/layout/TitlebarTab";
import { HostStackMenu } from "@/components/layout/HostStackMenu";
import { StatusDot } from "@/components/shared/StatusDot";
import { useHoverIntent } from "@/hooks/useHoverIntent";
import { useLockNudge } from "@/hooks/useLockNudge";
import { useDragStore } from "@/stores/dragStore";
import { closeSessionTabs } from "@/services/closeSession";
import { pinHostList } from "@/services/hostStack";
import { newSessionOnHostItem, pinListExtra } from "@/utils/sessionMenuItems";
import { stackHostName, stackMemberLabels, shownMember, worstStatus } from "@/utils/titlebarItems";
import { sessionStatusTone } from "@/utils/statusTone";
import type { TabStripOrientation } from "@/hooks/useTabStripScroll";

interface StackTabProps {
  itemKey: string;
  index?: number;
  groupKey: string;
  members: TerminalSession[];
  sessions: TerminalSession[];
  connections: Connection[];
  activeSessionId: string | null;
  activeNav: NavItem;
  sftpPanelOpen: boolean;
  splitTabActive: boolean;
  setHostPanelPinned: (pinned: boolean) => void;
  panelShowsThisHost: boolean;
  lastActiveByHost: Record<string, string>;
  mcpBar: ReactNode;
  title: string | undefined;
  buildHandlers: ReturnType<typeof buildSessionTabHandlers>;
  orientation?: TabStripOrientation;
  compact?: boolean;
}

export function StackTab({
  itemKey, index, groupKey, members, sessions, connections, activeSessionId, activeNav, sftpPanelOpen, splitTabActive,
  setHostPanelPinned, panelShowsThisHost, lastActiveByHost, mcpBar, title, buildHandlers, orientation = "horizontal", compact = false,
}: StackTabProps) {
  const { t } = useTranslation();
  const [hold, setHold] = useState(false);
  const hover = useHoverIntent({ openDelay: 250, closeDelay: 300, hold });
  const isDraggingTitlebarItem = useDragStore((s) => s.isDragging && s.dragType === "tab");
  const isDraggingPane = useDragStore((s) => s.isDragging && s.dragType === "pane");
  const dragBlocksHover = isDraggingTitlebarItem || isDraggingPane;
  const memberIds = useMemo(() => members.map((m) => m.id), [members]);
  const lockCue = useLockNudge(memberIds);

  const closeList = useCallback(() => hover.setOpen(false), [hover.setOpen]);

  useEffect(() => {
    if (dragBlocksHover || panelShowsThisHost) closeList();
  }, [dragBlocksHover, panelShowsThisHost, closeList]);

  useEffect(() => {
    if (!hover.open) setHold(false);
  }, [hover.open]);

  const shown = shownMember(members, activeSessionId, lastActiveByHost[groupKey])!;
  const host = stackHostName(members) ?? shown.connectionName;
  const active = members.some((m) => m.id === activeSessionId) && activeNav === "terminal" && !sftpPanelOpen && !splitTabActive;
  const connection = connections.find((c) => c.id === shown.connectionId);
  const newSession = newSessionOnHostItem(t, shown, host);
  const extras: ContextMenuItem[] = [
    ...(newSession ? [newSession] : []),
    pinListExtra(t, panelShowsThisHost, () => (panelShowsThisHost ? setHostPanelPinned(false) : pinHostList(shown.id))),
    { label: t("layout.titleBar.stack.closeAll", { count: members.length }), icon: "lucide:x", danger: true, onClick: () => closeSessionTabs(memberIds, { reportKept: true }) },
  ];
  const handlers = buildHandlers(shown, itemKey, active, extras);

  const worst = worstStatus(members);
  const tone = sessionStatusTone(worst);
  const baseIcon = sessionTabIcon(shown, connection, active, tone);
  const icon = worst === "connected" ? baseIcon : (
    <span className="relative inline-flex">
      {baseIcon}
      <StatusDot tone={tone} halo="var(--t-bg-terminal)" corner />
    </span>
  );

  const labels = stackMemberLabels(members, sessions);
  const info = labels.get(shown.id);
  const suffix = !info ? "" : info.number === 0 ? ` · ${info.label}` : info.number > 1 ? ` (${info.number})` : "";
  const label = (
    <>
      {host}
      <span className="text-(--t-text-muted) font-medium">{suffix}</span>
    </>
  );

  const trailing = (
    <>
      <span
        className={`relative inline-flex items-center justify-center rounded-full font-bold tabular-nums ${
          compact ? "min-w-[1rem] h-4 px-0.5 text-[9px]" : "min-w-[1.35rem] h-[1.35rem] px-1.5 text-2xs"
        } ${
          active ? "bg-(--t-accent) text-(--t-bg-base)" : "bg-(--t-bg-elevated) text-(--t-text-secondary)"
        }`}
      >
        <span className={lockCue.active ? "invisible" : undefined}>{members.length}</span>
        {lockCue.active && (
          <span
            key={lockCue.key}
            data-testid={`stack-lock-cue-${groupKey}`}
            className="absolute inset-0 flex items-center justify-center animate-tab-lock-cue"
            onAnimationEnd={(e) => { if (e.target === e.currentTarget) lockCue.end(); }}
          >
            <span className="inline-flex animate-tab-lock-wiggle">
              <Icon icon="lucide:lock" width={12} />
            </span>
          </span>
        )}
      </span>
      {!panelShowsThisHost && (
        <span
          data-testid={`stack-chevron-${groupKey}`}
          role="button"
          tabIndex={0}
          aria-label={t("layout.titleBar.stack.sessions", { host, count: members.length })}
          aria-haspopup="true"
          aria-expanded={hover.open}
          onClick={(e) => { e.stopPropagation(); hover.setOpen(!hover.open); }}
          onKeyDown={(e) => {
            if (e.key !== "Enter" && e.key !== " ") return;
            e.preventDefault();
            e.stopPropagation();
            hover.setOpen(!hover.open);
          }}
          className={`flex items-center justify-center rounded-sm ${compact ? "p-0" : "p-0.5"}`}
          style={{ color: active ? "var(--t-tab-active-text)" : "var(--t-text-muted)" }}
        >
          <Icon
            icon="lucide:chevron-down"
            width={compact ? 11 : 14}
            style={{ transform: hover.open ? "rotate(180deg)" : undefined, transition: "transform 150ms ease" }}
          />
        </span>
      )}
    </>
  );

  return (
    <>
      <TitlebarTab
        buttonRef={hover.anchorRef}
        itemKey={itemKey}
        index={index}
        active={active}
        icon={icon}
        label={label}
        title={title}
        mcpBar={mcpBar}
        trailing={trailing}
        orientation={orientation}
        compact={compact}
        showTrailingInCompact={compact}
        {...handlers}
        onClose={undefined}
        onDoubleClick={() => { closeList(); handlers.onDoubleClick(); }}
        onPointerDown={(e) => {
          if (e.button === 0) useDragStore.getState().beginTabDrag(shown.id, e.clientX, e.clientY, itemKey, { groupSessionIds: memberIds });
        }}
        onMouseEnter={panelShowsThisHost || dragBlocksHover ? undefined : hover.bind.onMouseEnter}
        onMouseLeave={panelShowsThisHost || dragBlocksHover ? undefined : hover.bind.onMouseLeave}
      />
      <HostStackMenu
        host={host}
        members={members}
        labels={labels}
        shownId={shown.id}
        activeSessionId={activeSessionId}
        anchorRef={hover.anchorRef}
        surfaceRef={hover.surfaceRef}
        open={hover.open}
        onClose={closeList}
        hoverBind={hover.bind}
        onHoldChange={setHold}
        orientation={orientation}
      />
    </>
  );
}
