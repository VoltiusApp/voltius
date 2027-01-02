import { useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Icon } from "@iconify/react";
import type { Connection, VaultOption } from "@/types";
import { BaseCard } from "@/components/shared/BaseCard";
import { withGhost } from "@/components/preview/GhostCard";
import { PreviewHint, usePreviewLevel } from "@/components/preview/PreviewHint";
import { useLackReason } from "@/hooks/useGreyedUnless";
import { ConnectionAvatar } from "@/components/shared/ConnectionAvatar";
import { CardActionButton, CardMenuButton, CardPinButton } from "@/components/shared/CardActionButton";
import { OverflowTagList } from "@/components/shared/OverflowTagList";
import { type ContextMenuItem } from "@/components/shared/ContextMenu";
import { StatusDot } from "@/components/shared/StatusDot";
import { STATUS_TONE_COLOR, pingStatusMotion, pingStatusTone } from "@/utils/statusTone";
import { MiniAvatar } from "@/components/shared/AvatarStack";
import { useConnectionPresence } from "@/hooks/useConnectionPresence";
import { useInlineRename } from "@/hooks/useInlineRename";
import { useHostMenu } from "@/hooks/useHostMenu";
import { effectiveUsername } from "@/services/credentialScope";
import { useConnectionStore, connectionToFormData } from "@/stores/connectionStore";
import { useHostPingStore } from "@/stores/hostPingStore";
import { useToggle } from "@/stores/toggleSettingsStore";
import { useUIStore } from "@/stores/uiStore";
import { useTeamStore } from "@/stores/teamStore";
import type { FolderLabel } from "@/utils/folderTree";
import { connectionDisplayName } from "@/utils/connectionDisplayName";
import type { TeamMember } from "@/stores/teamStore";
import { databasePreview, databaseSubtitle, hasFileBrowser, hostAndPort, isDatabaseProtocol, isDesktopProtocol, isFileOnlyProtocol, isLocalProtocol, isRawTerminalProtocol, isWebProtocol, openIcon, opensTerminal, probesReachability, protocolLabel } from "@/utils/connectionType";
import { localHostSummary } from "@/utils/localHost";
import { EnvironmentPill, HostPill } from "@/components/shared/HostPill";
import { ManagedBadge } from "@/components/sshConfig/ManagedHost";
import { useAnyManaged } from "@/stores/sshConfigStore";
import { knocksOnConnect } from "@/services/portKnock";
import { memberLabel } from "@/services/memberLabel";
import { SFTP_ICON } from "@/lib/conceptIcons";
import { reasonTitle } from "@/components/shared/greyed";

const EMPTY_TEAM_MEMBERS: TeamMember[] = [];

interface Props {
  connection: Connection;
  isActive?: boolean;
  isSelected?: boolean;
  isEditing?: boolean;
  isFocused?: boolean;
  /** Faded while the card sits on the clipboard as a pending cut. */
  dimmed?: boolean;
  canEdit?: boolean;
  /** Other vaults this item can be moved/copied to (omit current vault) */
  vaults?: VaultOption[];
  layout?: "grid" | "list";
  /** The folder the host is in, shown where the page lists hosts of several folders. */
  folder?: FolderLabel;
  onSelect?: (id: string, event: React.MouseEvent<HTMLDivElement>) => void;
  onConnect: (conn: Connection) => void;
  onEdit: (conn: Connection) => void;
  onDuplicate: (conn: Connection) => void;
  onExecuteSnippet?: (conn: Connection) => void;
  onDelete: (id: string) => void;
  onMoveToVault?: (conn: Connection, vaultId: string) => void;
  onCopyToVault?: (conn: Connection, vaultId: string) => void;
  bulkContextMenuItems?: ContextMenuItem[];
  onPointerDown?: (e: React.PointerEvent<HTMLDivElement>) => void;
}

function HostCardBody({
  connection, isActive, isSelected, isEditing, isFocused, dimmed, canEdit = true,
  vaults = [], layout = "grid", folder,
  onSelect, onConnect, onEdit, onDuplicate, onExecuteSnippet, onDelete,
  onMoveToVault, onCopyToVault,
  bulkContextMenuItems, onPointerDown,
}: Props) {
  const { t } = useTranslation();
  const isList = layout === "list";
  const isSerial = connection.connection_type === "serial";
  const isLocal = isLocalProtocol(connection);
  const fileOnly = isFileOnlyProtocol(connection);
  const isWeb = isWebProtocol(connection);
  const isDb = isDatabaseProtocol(connection);
  const isDesktop = isDesktopProtocol(connection);
  const hasShell = !isRawTerminalProtocol(connection) && opensTerminal(connection);
  const canOpenSftp = hasShell && hasFileBrowser(connection);
  const protocol = protocolLabel(connection);
  const localSubtitle = localHostSummary(connection.local) || t("connections.form.protocolLocal");
  const updateConnection = useConnectionStore((s) => s.updateConnection);
  const displayName = connectionDisplayName(connection);
  const rename = useInlineRename(connection.id, canEdit, displayName, (name) => {
    void updateConnection(connection.id, { ...connectionToFormData(connection), name });
  });
  const { items: contextMenuItems, canConnect, newerVersionReason, credential, isSynced, effectivePinned, pinSource, isTeamVault, togglePin } = useHostMenu({
    connection, canEdit, vaults, renameItems: rename.menuItems,
    onConnect, onEdit, onDuplicate, onExecuteSnippet, onDelete, onMoveToVault, onCopyToVault,
  });
  const canEditForm = canEdit && !newerVersionReason;
  const shownUsername = effectiveUsername(connection, credential.plan);
  const preview = isDb ? databasePreview(connection) : { user: shownUsername, target: connection.host };
  const viewOnly = usePreviewLevel("connection", connection.id) === "view";
  const cannotEditReason = useLackReason("edit");
  const connectReason = viewOnly ? t("members.viewAs.level.view") : newerVersionReason ?? (!canConnect ? t("common.error.connectNotAllowed") : null);
  const connectTitle = reasonTitle(connectReason, fileOnly ? t("hosts.card.openFilesTitle") : isWeb ? t("hosts.card.openWebTitle") : isDb ? t("database.card.openTitle") : isDesktop ? t("hosts.card.openDesktopTitle") : t("hosts.card.connectTitle"));
  const connectDisabled = !canConnect || viewOnly;
  const editButton = (reveal: boolean) => (
    <CardActionButton
      icon="lucide:pencil"
      title={t("common.action.edit")}
      reason={canEditForm ? null : newerVersionReason ?? cannotEditReason}
      reveal={reveal}
      onClick={() => onEdit(connection)}
    />
  );
  const teamMembers = useTeamStore((s) => connection.vault_id ? s.membersByTeam[connection.vault_id] ?? EMPTY_TEAM_MEMBERS : EMPTY_TEAM_MEMBERS);
  const pinnerName = (() => {
    if (!isTeamVault || pinSource === "none" || pinSource === "personal") return undefined;
    const updatedBy = (connection as { updated_by?: string }).updated_by;
    const member = updatedBy ? teamMembers.find((m) => m.user_id === updatedBy) : undefined;
    return member ? memberLabel(member) : t("hosts.card.teamMemberFallback");
  })();
  const pinTooltip = (() => {
    if (!isTeamVault) return effectivePinned ? t("hosts.card.unpin") : t("hosts.card.pin");
    switch (pinSource) {
      case "none":
        return t("hosts.card.pin");
      case "personal":
        return t("hosts.card.pinned");
      case "team":
        return t("hosts.card.pinnedByTeam", { name: pinnerName });
      case "team+personal":
        return t("hosts.card.pinnedByTeamAndPersonal", { name: pinnerName });
      case "team-hidden":
        return t("hosts.card.hiddenPinnedByTeam", { name: pinnerName });
    }
  })();
  const pinColor =
    pinSource === "personal" || pinSource === "team+personal"
      ? "var(--t-accent)"
      : pinSource === "team"
      ? "var(--t-text-secondary)"
      : "var(--t-text-dim)";
  const pinAlwaysVisible = pinSource !== "none" && pinSource !== "team-hidden";
  const [pingEnabled] = useToggle("reachability");
  const pingStatus = useHostPingStore((s) => s.statuses[connection.id]);
  const pingLatency = useHostPingStore((s) => s.latencies[connection.id]);
  const showPingDot = probesReachability(connection) && pingEnabled && !connection.ping_disabled;
  const knockClosed = pingStatus === "knock";
  const knockIcon = showPingDot && knocksOnConnect(connection) && (knockClosed || pingStatus === "up") && (
    <span
      title={t(knockClosed ? "hosts.card.knockProtected" : "hosts.card.knockWindowOpen")}
      className="flex items-center text-(--t-text-dim)"
    >
      <Icon icon={knockClosed ? "lucide:lock-keyhole" : "lucide:lock-keyhole-open"} width={13} />
    </span>
  );
  const presence = useConnectionPresence(connection);
  const presenceTitle = presence
    ? presence.overflow > 0
      ? t("hosts.card.inUseByOverflow", { name: presence.primary.name, count: presence.overflow })
      : t("hosts.card.inUseBy", { name: presence.primary.name })
    : "";
  const presenceAvatar = presence && (
    <span className="flex items-center" title={presenceTitle}>
      <MiniAvatar name={presence.primary.avatar} size={18} />
      {presence.overflow > 0 && (
        <span className="ml-1 text-3xs font-semibold px-1 rounded-full bg-(--t-bg-elevated) text-(--t-text-dim)">
          +{presence.overflow}
        </span>
      )}
    </span>
  );

  const anyManaged = useAnyManaged();

  const contentColRef = useRef<HTMLDivElement>(null);
  const terminalBtnRef = useRef<HTMLButtonElement>(null);
  const [tagMaxWidth, setTagMaxWidth] = useState<number | undefined>(undefined);

  useLayoutEffect(() => {
    if (isList) return;
    const btn = terminalBtnRef.current;
    const col = contentColRef.current;
    if (!btn || !col) return;

    const measure = () => {
      const colRect = col.getBoundingClientRect();
      const btnRect = btn.getBoundingClientRect();
      const width = btnRect.left - colRect.left;
      if (width > 0) setTagMaxWidth(width);
    };

    measure();
    const obs = new ResizeObserver(measure);
    obs.observe(btn);
    obs.observe(col);
    return () => obs.disconnect();
  }, [isList]);

  const pingTone = pingStatusTone(pingStatus);
  const pingMotion = pingStatusMotion(pingStatus, isActive);

  const syncIcon = !isSynced && (
    <span title={t("common.objectSync.notSynced")} className="text-(--t-text-dim) flex items-center">
      <Icon icon="lucide:cloud-off" width={18} />
    </span>
  );

  const folderPill = folder && (
    <span title={folder.path} className="inline-flex min-w-0 max-w-40 items-center gap-1 text-2xs text-(--t-text-dim)">
      <Icon icon="lucide:folder" width={12} className="shrink-0" />
      <span className="truncate">{folder.name}</span>
    </span>
  );

  return (
    <BaseCard
      data-host-card="true"
      data-connection-id={connection.id}
      data-selectable-id={connection.id}
      isList={isList}
      glass={!isList}
      isSelected={isSelected}
      isEditing={isEditing}
      isActive={isActive}
      isFocused={isFocused}
      className={dimmed ? "opacity-50" : ""}
      onPointerDown={onPointerDown}
      onClick={(e) => onSelect?.(connection.id, e)}
      onDoubleClick={() => { if (canConnect) onConnect(connection); }}
      bulkContextMenuItems={bulkContextMenuItems}
      contextMenuItems={contextMenuItems}
    >
      {isList ? (
        <>
          <div className="relative shrink-0">
            <ConnectionAvatar connection={connection} size={28} />
            {showPingDot && (
              <StatusDot tone={pingTone} motion={pingMotion} hollow={knockClosed} halo="var(--t-bg-card)" corner />
            )}
          </div>
          <p className="text-sm font-medium-bold truncate w-52 shrink-0 text-(--t-text-bright)">
            {rename.editor ?? displayName}
          </p>
          <div className="flex flex-1 min-w-0 items-center gap-3">
            <p className="text-xs truncate text-(--t-text-secondary)">
              {isSerial
                ? `${t("home.hostCard.serial")} · ${t("home.hostCard.baud", { rate: connection.serial_baud ?? 115200 })}`
                : isDb ? databaseSubtitle(connection)
                : isLocal ? localSubtitle
                : `${shownUsername ? `${shownUsername}@` : ""}${hostAndPort(connection)}${showPingDot && knockClosed ? ` · ${t("hosts.card.knockProtectedShort")}` : showPingDot && pingStatus === "up" && pingLatency !== undefined ? ` · ${pingLatency}ms` : ""}`
              }
            </p>
            {folderPill}
          </div>
          {anyManaged && <span className="w-24 shrink-0 flex"><ManagedBadge id={connection.id} /></span>}
          {connection.tags.length > 0 && (
            <OverflowTagList tags={connection.tags} className="max-w-32 flex-1" />
          )}
          <div className="flex items-center gap-1 shrink-0">
            {presenceAvatar}
            {syncIcon}
            <PreviewHint type="connection" id={connection.id} layout="list" />
            {editButton(true)}
            {canEdit && <CardActionButton icon="lucide:trash-2" title={t("common.action.delete")} onClick={() => onDelete(connection.id)} danger />}
            {canConnect && canOpenSftp && <CardActionButton icon={SFTP_ICON} title={t("hosts.card.openInSftp")} onClick={() => useUIStore.getState().openSftpWith(connection.id)} />}
            <button
              disabled={connectDisabled}
              onClick={(e) => { e.stopPropagation(); onConnect(connection); }}
              className="flex items-center justify-center p-1.5 rounded-lg transition-colors text-(--t-accent) disabled:opacity-40 disabled:cursor-not-allowed"
              onMouseEnter={(e) => (e.currentTarget.style.background = "color-mix(in srgb, var(--t-accent) 16%, transparent)")}
              onMouseLeave={(e) => (e.currentTarget.style.background = "transparent")}
              {...connectTitle}
            >
              <Icon icon={openIcon(connection)} width={18} />
            </button>
            <CardMenuButton />
          </div>
        </>
      ) : (
        <>
          <div className="flex-1 min-w-0 self-start flex flex-col gap-1">
            <div className="flex items-start gap-2 min-w-0">
              <ConnectionAvatar connection={connection} size={30} />
              <div ref={contentColRef} className="flex flex-col gap-0.5 flex-1 min-w-0">
                <div className="flex items-center gap-2 min-w-0">
                  <p className="text-sm font-bold truncate text-(--t-text-bright)">
                    {rename.editor ?? displayName}
                  </p>
                  <HostPill>{protocol}</HostPill>
                  <EnvironmentPill environment={connection.database?.environment} />
                  <ManagedBadge id={connection.id} />
                  {pinAlwaysVisible && <CardPinButton color={pinColor} title={pinTooltip} onClick={togglePin} />}
                  <PreviewHint type="connection" id={connection.id} layout="grid" />
                  {(showPingDot || syncIcon || presenceAvatar) && (
                    <div className="flex items-center gap-1.5 ml-auto shrink-0 mr-1">
                      {presenceAvatar}
                      {showPingDot && (
                        <>
                          {knockIcon}
                          {pingStatus === "up" && pingLatency !== undefined && (
                            <span className="text-xs font-medium" style={{ color: STATUS_TONE_COLOR[pingTone] }}>
                              {pingLatency} ms
                            </span>
                          )}
                          <span className="flex items-center justify-center w-6 h-6 -my-1.5 shrink-0">
                            <StatusDot tone={pingTone} motion={pingMotion} hollow={knockClosed} />
                          </span>
                        </>
                      )}
                      {syncIcon}
                    </div>
                  )}
                </div>
                <div className="self-start w-full min-h-[26px] flex items-center gap-1" style={{ maxWidth: tagMaxWidth }}>
                  {folderPill}
                  {connection.tags.length > 0 && (
                    <OverflowTagList tags={connection.tags} className="flex-1 min-w-6" badgeClassName="py-0 text-2xs" maxWidth={tagMaxWidth} />
                  )}
                </div>
              </div>
            </div>

            <div className="flex items-end">
              <div className="flex items-center gap-1 flex-1 -mb-1.5">
                {editButton(false)}
                {canConnect && canOpenSftp && (
                  <CardActionButton icon={SFTP_ICON} title={t("hosts.card.openInSftp")} reveal={false} onClick={() => useUIStore.getState().openSftpWith(connection.id)} />
                )}
                <CardMenuButton />
              </div>

              {/* Terminal connect button — bleeds into card's bottom-right corner */}
              <button
                ref={terminalBtnRef}
                disabled={connectDisabled}
                onClick={(e) => { e.stopPropagation(); onConnect(connection); }}
                className="terminal-connect-btn disabled:opacity-40 disabled:cursor-not-allowed -mt-5 -mr-[calc(0.75rem+2px)] -mb-[calc(0.75rem+2px)] pr-[calc(0.75rem+2px)] pb-3.5 pt-2.5 pl-3 rounded-tl-xl rounded-br-2xl bg-(--t-bg-terminal) text-(--t-terminal-foreground) hover:brightness-150 transition-all text-xs flex flex-col min-w-0 overflow-hidden max-w-[75%]"
                style={{ fontFamily: "var(--t-terminal-font-family)", boxShadow: "inset 0 1px 0 rgba(255,255,255,0.07), inset 1px 0 0 rgba(255,255,255,0.07)" }}
                {...connectTitle}
              >
                <div className="flex items-center gap-1 mb-1.5 shrink-0">
                  <span className="w-2 h-2 rounded-full bg-[#ff5f56]" />
                  <span className="w-2 h-2 rounded-full bg-[#ffbd2e]" />
                  <span className="w-2 h-2 rounded-full bg-[#27c93f]" />
                  {viewOnly && <span className="ml-1 text-3xs leading-2 font-sans font-semibold">{t("members.viewAs.level.view")}</span>}
                </div>
                <div className="flex items-center min-w-0 w-full">
                  {fileOnly ? (
                    <>
                      <span className="truncate" style={{ color: "var(--t-terminal-cyan)" }}>{connection.host}</span>
                      <span className="shrink-0"> · {t("hosts.card.filesSuffix")}</span>
                    </>
                  ) : isWeb || isDesktop ? (
                    <>
                      <span className="truncate" style={{ color: "var(--t-terminal-cyan)" }}>{connection.host}</span>
                      <span className="shrink-0"> · {protocol}</span>
                    </>
                  ) : isSerial ? (
                    <>
                      <span className="truncate" style={{ color: "var(--t-terminal-yellow)" }}>{connection.serial_port ?? "serial"}</span>
                      <span className="shrink-0"> &gt;<span className="cursor-blink-char">_</span></span>
                    </>
                  ) : isLocal ? (
                    <>
                      <span className="truncate" style={{ color: "var(--t-terminal-cyan)" }}>{localSubtitle}</span>
                      <span className="shrink-0"> &gt;<span className="cursor-blink-char">_</span></span>
                    </>
                  ) : (
                    <>
                      <span className="truncate">
                        {preview.user && (
                          <>
                            <span style={{ color: "var(--t-terminal-green)" }}>{preview.user}</span>
                            <span>@</span>
                          </>
                        )}
                        <span style={{ color: "var(--t-terminal-cyan)" }}>{preview.target}</span>
                      </span>
                      <span className="shrink-0"> &gt;<span className="cursor-blink-char">_</span></span>
                    </>
                  )}
                </div>
              </button>
            </div>
          </div>
        </>
      )}
    </BaseCard>
  );
}

export default withGhost(HostCardBody, (p) => ({
  type: "connection", id: p.connection.id, icon: "lucide:server", name: connectionDisplayName(p.connection), layout: p.layout ?? "grid",
}));
