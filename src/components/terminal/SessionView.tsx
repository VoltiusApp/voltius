import { isUnixSocketPath } from "@/utils/tunnelFormat";
import { useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useSessionStore } from "@/stores/sessionStore";
import { wakeBackoff } from "@/stores/reconnectBackoffCore";
import { useTeamSessionStore } from "@/stores/teamSessionStore";
import { hasInputControl } from "@/services/broadcast";
import TerminalView from "@/components/terminal/Terminal";
import { TerminalSearch } from "@/components/terminal/TerminalSearch";
import { MultiplayerBar } from "@/components/terminal/MultiplayerBar";
import { TerminalStatusBar } from "@/components/terminal/TerminalStatusBar";
import { useMultiplayerHostBroadcast } from "@/hooks/useMultiplayerHostBroadcast";
import ConnectionOverlay, { getDatabaseSteps, getLocalSteps, getSshSteps, getSerialSteps, getTelnetSteps } from "@/components/terminal/connection-overlay";
import { isTerminalTransport } from "@/utils/sessionType";
import { useConnection } from "@/hooks/useAllConnections";
import { NO_CONNECTION, useCredentialPlan } from "@/hooks/useCredentialPlan";
import { getConnectionIcon } from "@/utils/icons";
import { connectionIconKey } from "@/utils/iconOptions";
import type { ConnectRetryOverride, TerminalSession, TerminalTransport } from "@/types";
import { EphemeralSerialConfigOverlay } from "@/components/connections/EphemeralSerialConfigOverlay";
import { knocksOnConnect } from "@/services/portKnock";
import { databaseSubtitle, hostAndPort } from "@/utils/connectionType";
import { needsConnectionOverlay, sshOverlaySubtitle } from "./sessionOverlay";
import { proxyCommandPromptOf } from "@/services/proxyCommandTrust";
import { localHostPromptOf } from "@/services/localHostTrust";
import { localHostSummary } from "@/utils/localHost";
import { closeSessionTabs } from "@/services/closeSession";

export function HostAwareTerminalView({
  session,
  active,
  onClosed,
  compact,
  statusBar = true,
  statusBarVisible = true,
  visible = true,
}: {
  session: TerminalSession;
  active: boolean;
  /** False while mounted off screen (a background tab, a hidden split workspace). */
  visible?: boolean;
  onClosed: (remoteExit: boolean) => void;
  /** Mobile: render the terminal compact (no minimap) and suppress the status-bar footer. */
  compact?: boolean;
  /** Split panes carry no status bar of their own. */
  statusBar?: boolean;
  /** Whether this session's status bar, if rendered, is the one currently on screen. */
  statusBarVisible?: boolean;
}) {
  useMultiplayerHostBroadcast(session.id, session.type, session.encoding);
  const isSharing = useTeamSessionStore((s) => !!s.connections[session.id]);

  const inputGateRef = useRef<() => boolean>(() => true);
  inputGateRef.current = () => hasInputControl(session.id);

  const [dimensions, setDimensions] = useState<{ cols: number; rows: number } | undefined>();

  const terminalType = session.type as TerminalTransport;

  const showStatusBar = statusBar && isTerminalTransport(session.type);

  return (
    <div className="absolute inset-0 flex flex-col">
      <div className="flex-1 relative overflow-hidden">
        <TerminalView
          sessionId={session.id}
          sessionType={terminalType}
          active={active}
          visible={visible}
          onClosed={onClosed}
          inputGate={inputGateRef}
          encoding={session.encoding}
          onResize={(cols, rows) => setDimensions({ cols, rows })}
          compact={compact}
        />
        <TerminalSearch sessionId={session.id} />
      </div>
      {isSharing && <MultiplayerBar localSessionId={session.id} />}
      {showStatusBar && !compact && (
        <TerminalStatusBar
          sessionId={session.id}
          sessionType={terminalType}
          connectionId={session.connectionId}
          connectionName={session.connectionName}
          serialConfig={session.serialConfig}
          sessionStatus={session.status}
          dimensions={dimensions}
          visible={statusBarVisible}
        />
      )}
    </div>
  );
}

/** `banner`: a session that was already connected reconnects under a slim bar instead of the full overlay. */
type SessionOverlayProps = { session: TerminalSession; banner?: boolean; autoOpenCheck?: boolean };

export function SessionConnectionOverlay({ session, banner, autoOpenCheck }: SessionOverlayProps) {
  if (!needsConnectionOverlay(session)) return null;
  return <SessionConnectionOverlayPanel session={session} banner={banner} autoOpenCheck={autoOpenCheck} />;
}

function SessionConnectionOverlayPanel({ session, banner, autoOpenCheck }: SessionOverlayProps) {
  const { t } = useTranslation();
  const connection = useConnection(session.connectionId);
  const serial = session.type === "serial";
  const database = session.type === "database";
  const desktop = session.type === "desktop";
  const telnet = session.type === "telnet";
  const local = session.type === "local";
  const localRetryable = local && !session.localCommand;
  const knocks = !!connection && knocksOnConnect(connection);
  const sqlite = connection?.database?.engine === "sqlite";
  const container = !!connection?.database?.container;
  const socket = !container && isUnixSocketPath(connection?.host ?? "");
  // A new array resets the step listener. Rebuild only when its labels or steps change.
  const steps = useMemo(
    () => local ? getLocalSteps() : serial ? getSerialSteps() : telnet ? getTelnetSteps(knocks) : desktop ? getDatabaseSteps(knocks) : !database ? getSshSteps(knocks) : sqlite ? [] : getDatabaseSteps(knocks, container, socket),
    [local, serial, telnet, database, desktop, sqlite, knocks, container, socket, t],
  );
  const { plan } = useCredentialPlan(connection ?? NO_CONNECTION);
  const connectSerialEphemeralFinalize = useSessionStore((s) => s.connectSerialEphemeralFinalize);
  const resetSerialEphemeral = useSessionStore((s) => s.resetSerialEphemeral);
  const reconnect = useSessionStore((s) => s.reconnect);
  const reconnectWithPassphrase = useSessionStore((s) => s.reconnectWithPassphrase);
  const retryConnect = useSessionStore((s) => s.retryConnect);
  const reconnectWithHostPatch = useSessionStore((s) => s.reconnectWithHostPatch);
  const onDismiss = () => closeSessionTabs([session.id]);
  const onRetry = () => void reconnect(session.id);
  const reconnectProps = {
    reconnectWait: session.reconnectWait,
    onRetryNow: () => wakeBackoff(session.id),
    variant: banner && session.everConnected ? ("banner" as const) : undefined,
  };

  if (session.type === "serial") {
    const isEphemeral = session.connectionId === "serial-ephemeral";

    if (isEphemeral && !session.serialConfig) {
      return (
        <EphemeralSerialConfigOverlay
          sessionId={session.id}
          initialPort={session.initialSerialPort}
          onConnect={(params) => void connectSerialEphemeralFinalize(session.id, params)}
          onDismiss={onDismiss}
        />
      );
    }

    const subtitle = session.serialConfig
      ? t("panes.terminal.serialSubtitle", {
          port: session.serialConfig.port,
          baud: session.serialConfig.baud,
        })
      : undefined;
    return (
      <ConnectionOverlay
        sessionId={session.id}
        status={session.status}
        errorMessage={session.errorMessage}
        errorCode={session.errorCode}
        name={session.connectionName}
        subtitle={subtitle}
        icon="lucide:ethernet-port"
        steps={steps}
        stepEventName={`serial-step-${session.id}`}
        onDismiss={onDismiss}
        onRetry={isEphemeral ? () => resetSerialEphemeral(session.id) : onRetry}
        {...reconnectProps}
      />
    );
  }

  const displayIcon = connection ? connectionIconKey(connection) : null;
  const icon = displayIcon ? (getConnectionIcon(displayIcon) ?? "lucide:monitor") : local ? "lucide:terminal" : "lucide:monitor";
  const subtitle = !connection ? undefined
    : local ? (localHostSummary(connection.local) || connection.local?.cwd?.trim() || undefined)
    : database ? databaseSubtitle(connection)
    : desktop || telnet ? hostAndPort(connection)
    : sshOverlaySubtitle(connection, plan, session.skipIdentityPick);
  return (
    <ConnectionOverlay
      sessionId={session.id}
      status={session.status}
      errorMessage={session.errorMessage}
      errorCode={session.errorCode}
      name={session.connectionName}
      subtitle={subtitle}
      icon={icon}
      vaultId={connection?.vault_id}
      connectionId={connection?.id}
      steps={steps}
      stepEventName={`ssh-step-${session.id}`}
      tailscaleAuth={session.tailscaleAuth}
      autoOpenCheck={autoOpenCheck}
      netbirdChallenge={session.netbirdChallenge}
      netbird={connection?.netbird}
      onNetbirdLogin={session.type === "ssh" ? (netbird) => void reconnectWithHostPatch(session.id, { netbird }) : undefined}
      conflictEventName={`ssh-host-key-conflict-${session.id}`}
      onDismiss={onDismiss}
      onRetry={session.type === "ssh" || localRetryable || database || desktop ? onRetry : undefined}
      {...reconnectProps}
      onRetryWithPassphrase={
        session.type === "ssh" ? (passphrase, save) => void reconnectWithPassphrase(session.id, passphrase, save) : undefined
      }
      identityPick={session.identityPick}
      onUseHostCredential={session.type === "ssh" ? () => void reconnect(session.id, { skipIdentityPick: true }) : undefined}
      onRetryWithAuth={
        session.type === "ssh" ? (override: ConnectRetryOverride, save) => void retryConnect(session.id, override, save) : undefined
      }
      onEnableLegacyAlgorithms={session.type === "ssh" ? () => void reconnectWithHostPatch(session.id, { legacy_algorithms: true }) : undefined}
      proxyCommandPrompt={session.type === "ssh" ? proxyCommandPromptOf(session, () => reconnect(session.id)) : undefined}
      localHostPrompt={localRetryable ? localHostPromptOf(session, () => reconnect(session.id)) : undefined}
    />
  );
}
