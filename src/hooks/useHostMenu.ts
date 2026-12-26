import { createHostShortcut } from "@/services/hostLinks";
import { useTranslation } from "react-i18next";
import type { Connection, VaultOption } from "@/types";
import { connectionTarget, whenWritableOn } from "@/services/previewGuard";
import { type ContextMenuItem } from "@/components/shared/ContextMenu";
import { useUIContributions } from "@/hooks/useUIContributions";
import { pluginConnectionView } from "@/plugins/projection";
import { useSyncPrefsStore } from "@/stores/syncPrefsStore";
import { buildConnectionMenuItems } from "@/utils/connectionMenuItems";
import { useCanConnect } from "@/hooks/useCanConnect";
import { useConnectAsMenuItem } from "@/hooks/useConnectAsMenuItem";
import { useCredentialPlan } from "@/hooks/useCredentialPlan";
import { useConnectionStore, connectionToFormData } from "@/stores/connectionStore";
import { useUIStore } from "@/stores/uiStore";
import { useTeamStore } from "@/stores/teamStore";
import { connectionDisplayName } from "@/utils/connectionDisplayName";
import { writeClipboard } from "@/utils/clipboard";
import { APP_SOURCE, useNotificationStore } from "@/stores/notificationStore";
import { hasFileBrowser, isLocalProtocol, isRawTerminalProtocol, isWebProtocol, newerVersionReason as newerVersionReasonOf, opensTerminal } from "@/utils/connectionType";
import { openWebHost } from "@/services/webHost";
import { notifyError } from "@/utils/notifyError";
import { useManagedAlias } from "@/stores/sshConfigStore";
import { detach } from "@/services/sshConfig/link";
import {
  useEffectivePinned,
  useEffectivePinSource,
  nextPersonalPinValue,
} from "@/hooks/useEffectivePinned";
import { SFTP_ICON } from "@/lib/conceptIcons";
import { useSftpPartners } from "@/hooks/useSftpPartners";
import { openDatabaseDiscovery } from "@/stores/databaseDiscoveryStore";

interface HostMenuInput {
  connection: Connection;
  canEdit: boolean;
  /** Other vaults this host can be moved or copied to. */
  vaults?: VaultOption[];
  renameItems?: ContextMenuItem[];
  /** Off the Hosts page there is no selection to cut or copy, and no key shortcut to hint at. */
  onPage?: boolean;
  onConnect: (conn: Connection) => void;
  onEdit: (conn: Connection) => void;
  onDuplicate: (conn: Connection) => void;
  onExecuteSnippet?: (conn: Connection) => void;
  onDelete: (id: string) => void;
  onMoveToVault?: (conn: Connection, vaultId: string) => void;
  onCopyToVault?: (conn: Connection, vaultId: string) => void;
}

export function useHostMenu({
  connection, canEdit, vaults, renameItems = [], onPage = true,
  onConnect, onEdit, onDuplicate, onExecuteSnippet, onDelete, onMoveToVault, onCopyToVault,
}: HostMenuInput) {
  const { t } = useTranslation();
  const isSerial = connection.connection_type === "serial";
  const isLocal = isLocalProtocol(connection);
  const isWeb = isWebProtocol(connection);
  const hasShell = !isRawTerminalProtocol(connection) && opensTerminal(connection);
  const contributions = useUIContributions("connection.contextMenu", pluginConnectionView(connection));
  const newerVersionReason = newerVersionReasonOf(connection, t);
  const canConnect = useCanConnect(connection) && !newerVersionReason;
  const credential = useCredentialPlan(connection);
  const connectAs = useConnectAsMenuItem(connection, credential, () => onConnect(connection));
  const isSynced = useSyncPrefsStore((s) => s.isObjectSynced(connection.id, "connection"));
  const pinConnection = useConnectionStore((s) => s.pinConnection);
  const pinConnectionForTeam = useConnectionStore((s) => s.pinConnectionForTeam);
  const updateConnection = useConnectionStore((s) => s.updateConnection);
  const effectivePinned = useEffectivePinned(connection, "connection");
  const pinSource = useEffectivePinSource(connection, "connection");
  const isTeamVault = useTeamStore((s) => s.teams.some((team) => team.id === connection.vault_id));
  const managedAlias = useManagedAlias(connection.id);
  const togglePin = whenWritableOn(connectionTarget(connection.id), () => {
    pinConnection(connection.id, isTeamVault ? nextPersonalPinValue(pinSource) : !effectivePinned).catch(() => {});
  });

  const sftpPartners = useSftpPartners(connection, true);

  const items: ContextMenuItem[] = [
    ...(canEdit ? [{ label: t("common.action.edit"), icon: "lucide:pencil", onClick: () => onEdit(connection), shortcut: "E", disabledReason: newerVersionReason }] : []),
    ...renameItems,
    ...(isWeb ? [{ label: t("hosts.card.openWebWindow"), icon: "lucide:app-window", onClick: () => void openWebHost(connection).catch(notifyError) }] : []),
    ...(!isSerial && hasFileBrowser(connection) ? [
      { label: t("hosts.card.openInSftp"), icon: SFTP_ICON, onClick: () => useUIStore.getState().openSftpWith(connection.id) },
      {
        label: t("hosts.card.openInSftpWith"),
        icon: "lucide:arrow-left-right",
        children: sftpPartners.map(({ id, icon, label, hint, disabledReason, open }): ContextMenuItem => ({
          label, icon, hint, disabledReason, divider: id === "other", onClick: () => { if (open) useUIStore.getState().openSftpPair(open); },
        })),
      },
    ] : []),
    ...(connection.host ? [{
      label: t("hosts.card.copyHostnameIp"),
      icon: "lucide:clipboard-copy",
      onClick: () => {
        void writeClipboard(connection.host);
        useNotificationStore.getState().addToast({
          source: APP_SOURCE,
          type: "toast",
          message: t("hosts.card.copiedHost", { host: connection.host }),
          host: { connectionId: connection.id, name: connectionDisplayName(connection) },
          severity: "success",
          duration: 2000,
        });
      },
    }] : []),
    ...(hasShell && onExecuteSnippet ? [{ label: t("hosts.card.executeSnippet"), icon: "lucide:braces", onClick: () => onExecuteSnippet(connection), divider: true }] : []),
    ...(hasShell && !isLocal ? [{ label: t("database.discover.menu"), icon: "lucide:database-search", onClick: () => openDatabaseDiscovery(connection.id), disabledReason: canConnect ? undefined : t("common.error.connectNotAllowed") }] : []),
    ...buildConnectionMenuItems({
      t,
      canEdit,
      contributions,
      vaults,
      isSynced,
      pingDisabled: connection.ping_disabled ?? false,
      clipboard: onPage,
      connectShortcut: "↩",
      duplicateShortcut: "D",
      onConnect: canConnect ? () => onConnect(connection) : undefined,
      newerVersionReason,
      connectAs,
      onDuplicate: () => onDuplicate(connection),
      onCreateShortcut: () => void createHostShortcut(connection),
      onMoveToVault: onMoveToVault ? (vId) => onMoveToVault(connection, vId) : undefined,
      onCopyToVault: onCopyToVault ? (vId) => onCopyToVault(connection, vId) : undefined,
      onToggleSync: () => useSyncPrefsStore.getState().toggleExcluded(connection.id),
      onTogglePing: () => updateConnection(connection.id, { ...connectionToFormData(connection), ping_disabled: !connection.ping_disabled }),
      onDelete: canEdit ? () => onDelete(connection.id) : undefined,
      extras: [
        ...(managedAlias && canEdit ? [{ label: t("hosts.managed.detachMenu"), icon: "lucide:unlink", onClick: () => void detach([connection.id]), divider: true }] : []),
        {
          label: isTeamVault
            ? (pinSource === "personal" || pinSource === "team+personal")
              ? t("hosts.card.unpinForMe")
              : pinSource === "team-hidden"
              ? t("hosts.card.showInMyView")
              : pinSource === "team"
              ? t("hosts.card.hideForMe")
              : t("hosts.card.pinForMe")
            : effectivePinned ? t("hosts.card.unpin") : t("hosts.card.pin"),
          icon: (pinSource === "personal" || pinSource === "team+personal" || (!isTeamVault && effectivePinned))
            ? "lucide:pin-off"
            : "lucide:pin",
          onClick: togglePin,
          divider: true,
        },
        ...(canEdit && isTeamVault ? [{
          label: (connection.pinned === true) ? t("hosts.card.unpinForTeam") : t("hosts.card.pinForTeam"),
          icon: "lucide:users",
          onClick: whenWritableOn(connectionTarget(connection.id), () => pinConnectionForTeam(connection.id, !(connection.pinned === true)).catch(() => {})),
        }] : []),
      ],
    }),
  ];

  return { items: onPage ? items : items.map((item) => ({ ...item, shortcut: undefined })), canConnect, newerVersionReason, credential, isSynced, effectivePinned, pinSource, isTeamVault, togglePin };
}
