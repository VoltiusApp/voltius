import { create, createStore } from "zustand";
import { scopedStore, interactionWindow } from "./workspaceWindowScope";
import { useTerminalWindows, ownerOfSession } from "./terminalWindowStore";
import { keyCertificate } from "@/services/keyCertificate";
import { reportWakeStep, wakeBeforeConnect } from "@/services/wakeOnLan";
import i18n from "@/i18n";
import type { Connection, ConnectionFormData, ContainerTarget, NetbirdChallenge, NetbirdSettings, TailscaleAuth, ConnectRetryOverride, IdentitySaveAs, TerminalSession, SerialConnectParams, SerialLine } from "@/types";
import { sshConnect, sshDisconnect, sshDisconnectForReconnect, sshDetectDistro } from "@/services/ssh";
import { carriersOf, containerExecOpen, containerTargetOf } from "@/services/containerExec";
import { resolveKeepalive } from "@/utils/keepalive";
import { normalizeTabTitle } from "@/utils/sessionLabel";
import { resolveHostAuthTimeout, resolveHostDetectedPorts, resolveHostForwardPorts, resolveHostKeepalive, resolveDetachedTtlSecs, resolvePersistSession } from "@/stores/connectivitySettingsStore";
import type { DetectedPortsMode, PortRange } from "@/utils/detectedPorts";
import { localConnect, localDisconnect, policyShell, type LocalConnectOptions } from "@/services/local";
import { serialConnect, serialDisconnect, serialSetLine } from "@/services/serial";
import { telnetConnect, telnetDisconnect } from "@/services/telnet";
import { resolveConnectionCredentials, resolveJumpHosts } from "@/services/credentials";
import { identityCredentials, type ResolvedCredentials, keyMaterial } from "@/services/credentialLogic";
import { connectionAuditMetadata } from "@/services/connectionAuditMetadata";
import { resolveFirstHop, type HopRoute } from "@/services/proxy";
import { setEphemeralCredentials, clearEphemeralCredentials } from "@/services/ephemeralCredentials";
import { storeSecret, getSecret } from "@/services/vault";
import { identityPickIssueOf, type IdentityPickIssue } from "@/services/credentialPlan";
import { backendErrorCode, describeError, type BackendErrorCode, backendErrorParams } from "@/services/backendErrors";
import { reportUploadFailure } from "@/services/secretRouting";
import { useIdentityPickStore } from "@/stores/identityPickStore";
import { identityHiddenError } from "@/services/identityGuard";
import { mayPickIdentity } from "@/services/identityUse";
import { canFromStoresAsync } from "@/services/permissionsFromStores";
import { findLoadedIdentity, isOwnLoadedIdentity } from "@/services/loadedIdentities";
import { resolveTeamIdForVaultId } from "@/services/teamVaultSecrets";
import { auditContextForVaultId } from "@/services/auditContextResolver";
import { reportAuditClientEvent, type ClientAuditAction } from "@/services/auditReporter";
import { useConnectionStore, connectionToFormData } from "./connectionStore";
import { findSavedHostMatch } from "./savedHostMatch";
import { goToTerminal, useUIStore } from "./uiStore";
import { preferredShellSetting } from "./terminalSettingsStore";
import { getToggle, hostToggle } from "./toggleSettingsStore";
import { settledWithin, whenLoginSyncSettled } from "@/services/loginSyncGate";
import { inBackground, isInBackground } from "@/services/authPrompt";
import { useLayoutStore } from "./layoutStore";
import { useTerminalCwdStore } from "./terminalCwdStore";
import { usePanelSftpStore } from "./panelSftpStore";
import { formatLocalShellTitle } from "@/utils/localShellTitle";
import { encodeTerminalInput } from "@/utils/terminalEncoding";
import { cancelBackoff, isSessionEnded, strandedByNetwork, type ReconnectAttemptResult, type ReconnectWait } from "./reconnectBackoffCore";
import { inlineCommandForBackend, resolveHostCommand } from "@/services/hostCommand";
import { globalPreCommand } from "@/stores/hostCommandSettingsStore";
import { runHostCommand } from "@/services/hostCommandRun";
import { loginScriptsOf } from "@/services/loginScripts";
import { armLoginScriptRun, type LoginScriptRun } from "@/services/loginScriptRun";
import { resolveLoginScripts } from "@/services/loginScriptValues";
import { notifyError } from "@/utils/notifyError";
import { isDatabaseProtocol, isDesktopProtocol, isFileOnlyProtocol, isLocalProtocol, isTelnetProtocol, isWebProtocol, webUrl, hostAndPort } from "@/utils/connectionType";
import { isTerminalSession } from "@/utils/sessionType";
import { connectionDisplayName } from "@/utils/connectionDisplayName";
import { envPairs } from "@/utils/envPairs";
import { onConnectionsRevoked } from "@/services/connectionRevocations";
import { appToast } from "@/services/appToast";
import { revealSession } from "@/services/tabActivation";
import { isMobileShell } from "@/utils/platform";
import { closeWebPane } from "@/services/webHost";
import { closePaneTabs, paneHasUnsavedEdits } from "./editorStore";
import { useMobileNavStore } from "./mobileNavStore";
import { droppedScreenSessions, isSessionScreen } from "./mobileNavCore";
import { connectionTarget, refuseOrThrow, refuseWhilePreviewing } from "@/services/previewGuard";
import { refuseUnsupportedHost, UnsupportedHostTypeError } from "@/services/unsupportedHost";

/** `background: true` opens the session without taking the user's active tab. */
export type OpenOptions = { background?: boolean };

interface SessionStore {
  sessions: TerminalSession[];
  activeSessionId: string | null;
  connect: (connectionId: string, options?: OpenOptions) => Promise<string>;
  /** connect() without the wait: the session appears now, connects in the background. */
  beginSession: (connectionId: string, initialCwd?: string) => string;
  connectMany: (connectionIds: string[]) => Promise<string[]>;
  connectDirect: (connection: Connection) => Promise<void>;
  connectLocal: () => Promise<void>;
  connectLocalAt: (cwd: string) => Promise<void>;
  beginLocalSession: (shell?: string, cwd?: string) => string;
  /** Local command tab (e.g. the local sftp client): a fixed executable, not a shell. */
  beginLocalCommand: (spec: {
    command: string;
    args: string[];
    env?: Record<string, string>;
    cwd?: string;
    title: string;
    keyContent?: string;
  }) => string;
  /** The editor pane of a terminal, added when it has none. Null when the terminal is gone. */
  beginEditorPane: (forSessionId: string) => string | null;
  connectAt: (connectionId: string, cwd: string) => Promise<void>;
  connectSerial: (connectionId: string) => Promise<void>;
  connectSerialEphemeral: (initialPort?: string) => Promise<void>;
  connectSerialEphemeralFinalize: (sessionId: string, params: SerialConnectParams) => Promise<void>;
  resetSerialEphemeral: (sessionId: string) => void;
  /** Release the serial port while keeping the tab, its buffer and its
   * config, so the user can hand the device to another tool and reopen (#192). */
  closeSerialPort: (sessionId: string) => Promise<void>;
  setSerialAutoReconnect: (sessionId: string, enabled: boolean) => Promise<void>;
  setSerialLine: (sessionId: string, line: SerialLine, level: boolean) => Promise<void>;
  /** `detach`: leave a persistent session running on the host instead of killing it. */
  disconnect: (sessionId: string, options?: { detach?: boolean }) => Promise<void>;
  setActive: (sessionId: string) => void;
  markDisconnected: (sessionId: string) => void;
  markConnecting: (sessionId: string) => void;
  setReconnectWait: (sessionId: string, wait: ReconnectWait | undefined) => void;
  removeSession: (sessionId: string) => void;
  /** `joinShared`: may open on a connection another tab of the host shares. Off for a reconnect the
   * user asked for, which must dial afresh. */
  reconnect: (sessionId: string, options?: { restore?: boolean; skipIdentityPick?: boolean; joinShared?: boolean; createIfGone?: boolean; initialCwd?: string }) => Promise<void>;
  /** Silent reconnect for the auto-backoff loop: performs the same connect as
   * reconnect() but mutates no visible status, returning the outcome so the loop
   * can hold a single steady "reconnecting" state and decide what to surface. */
  reconnectAttempt: (sessionId: string, options?: { restore?: boolean; initialCwd?: string }) => Promise<ReconnectAttemptResult>;
  reconnectWithPassphrase: (sessionId: string, passphrase: string, save: boolean) => Promise<void>;
  retryConnect: (sessionId: string, override: ConnectRetryOverride, save: boolean) => Promise<void>;
  /** Saves settings on the session's host, e.g. Legacy Algorithms or NetBird, then reconnects. */
  reconnectWithHostPatch: (sessionId: string, patch: Partial<ConnectionFormData>) => Promise<void>;
  restoreSessions: (sessions: TerminalSession[], activeSessionId: string | null) => void;
  markConnected: (sessionId: string) => void;
  markError: (sessionId: string, message: string, code?: BackendErrorCode, identityPick?: IdentityPickIssue, params?: Record<string, string>) => void;
  /** Name a tab. A blank name clears it, so the tab falls back to the connection. */
  renameSession: (sessionId: string, title: string | null) => void;
  setWebIcon: (sessionId: string, icon: string) => void;
  setSessionsLocked: (sessionIds: string[], locked: boolean) => void;
}

type SessionSetter = (fn: (s: { sessions: TerminalSession[]; activeSessionId: string | null }) => Partial<SessionStore>) => void;

// Quick-connect (ephemeral) connections are never written to the connection
// store, so retry/reconnect paths that look a connection up by id would
// otherwise fail to find them. Registered on connectDirect, cleared on
// removeSession.
const ephemeralConnections = new Map<string, Connection>();

/** Forget an ephemeral host: both its record and the auth cached against it. */
function dropEphemeralConnection(connectionId: string): void {
  ephemeralConnections.delete(connectionId);
  clearEphemeralCredentials(connectionId);
}

export function findConnection(connectionId: string): Connection | undefined {
  const { connections, teamConnections } = useConnectionStore.getState();
  return (
    connections.find((c) => c.id === connectionId) ??
    Object.values(teamConnections).flat().find((c) => c.id === connectionId) ??
    ephemeralConnections.get(connectionId)
  );
}

function openableConnection(connectionId: string): Connection {
  const connection = findConnection(connectionId);
  if (!connection) throw new Error(i18n.t("common.error.connectionNotFound"));
  if (refuseUnsupportedHost(connection)) throw new UnsupportedHostTypeError();
  return connection;
}

/** The saved, team or ephemeral connection a session was opened from. */
export function connectionForSession(session: TerminalSession): Connection | undefined {
  return session.connectionId ? findConnection(session.connectionId) : undefined;
}

async function patchConnection(connection: Connection, patch: Partial<ConnectionFormData>): Promise<void> {
  if (ephemeralConnections.has(connection.id)) {
    ephemeralConnections.set(connection.id, { ...connection, ...patch });
    return;
  }
  await useConnectionStore.getState().updateConnection(connection.id, { ...connectionToFormData(connection), ...patch });
}

function reportConnectionAudit(connection: Connection, action: ClientAuditAction, creds?: ResolvedCredentials): void {
  const context = auditContextForVaultId(connection.vault_id);
  const target = {
    occurred_at: new Date().toISOString(),
    target_type: "connection",
    target_id: connection.id,
    target_name: connection.name?.trim() || `${connection.username}@${hostAndPort(connection)}`,
  };
  const teamCreds = resolveTeamIdForVaultId(connection.vault_id) ? creds : undefined;
  void connectionAuditMetadata(teamCreds, isOwnLoadedIdentity).then((metadata) =>
    reportAuditClientEvent(context, action, metadata ? { ...target, metadata } : target),
  ).catch(() => {});
}

async function buildSshConnectOptions(
  connection: Connection,
  sessionId: string,
): Promise<{
  onVerification: (state?: TailscaleAuth) => void;
  netbird: NetbirdSettings | undefined;
  onNetbirdChallenge: (challenge?: NetbirdChallenge) => void;
  jumpHosts: Awaited<ReturnType<typeof resolveJumpHosts>> | undefined;
  envVars: [string, string][] | undefined;
  agentForwarding: boolean;
  legacyAlgorithms: boolean;
  authTimeoutSecs: number;
  preCommand: string | undefined;
  needFreshShell: boolean;
  detectedPorts: DetectedPortsMode;
  forwardPorts: PortRange[];
  shellIntegration: boolean;
  keepaliveIntervalSecs: number;
  keepaliveMax: number;
  persist: boolean;
  detachedTtlSecs: number | null;
  shareConnection: boolean;
  proxy: HopRoute["proxy"];
  knock: HopRoute["knock"];
  cols?: number;
  rows?: number;
}> {
  // Every terminal dial builds its options here (SFTP wakes in sftpTarget), so a
  // sleeping host is woken before each one; an awake host costs one probe.
  await wakeBeforeConnect(connection, { onWaiting: reportWakeStep(`ssh-step-${sessionId}`, connection.host) });
  const [jumpHosts, route] = await Promise.all([resolveJumpHosts(connection), resolveFirstHop(connection)]);
  const envVars = envPairs(connection);
  const { intervalSecs, max } = resolveKeepalive(resolveHostKeepalive(connection.keepalive_preset));

  let dims: { cols: number; rows: number } | Record<string, never> = {};
  try {
    const { getTerminalDims } = await import("@/hooks/useTerminal");
    dims = getTerminalDims(sessionId) ?? {};
  } catch {
    dims = {};
  }

  const preCommand = inlineCommandForBackend(connection, "pre", globalPreCommand());
  return {
    onVerification: (tailscaleAuth) => patchSession(useSessionStore.setState, sessionId, { tailscaleAuth }),
    netbird: connection.netbird,
    onNetbirdChallenge: (netbirdChallenge) => patchSession(useSessionStore.setState, sessionId, { netbirdChallenge }),
    jumpHosts: jumpHosts.length > 0 ? jumpHosts : undefined,
    envVars: envVars.length > 0 ? envVars : undefined,
    agentForwarding: connection.agent_forwarding ?? false,
    legacyAlgorithms: connection.legacy_algorithms ?? false,
    authTimeoutSecs: resolveHostAuthTimeout(connection.auth_timeout_secs),
    preCommand,
    // A persistent dial must know whether it creates the shell this command goes
    // into, rather than attaching to one that is still running something.
    needFreshShell: loginScriptsOf(connection).length > 0 || preCommand !== undefined,
    detectedPorts: resolveHostDetectedPorts(connection.detected_ports),
    forwardPorts: resolveHostForwardPorts(connection),
    shellIntegration: hostToggle("shell-integration", connection.shell_integration),
    keepaliveIntervalSecs: intervalSecs,
    keepaliveMax: max,
    persist: resolvePersistSession(connection.persist_session),
    detachedTtlSecs: resolveDetachedTtlSecs(),
    shareConnection: connection.share_connection ?? false,
    ...route,
    ...dims,
  };
}

/**
 * Append a session to the store. A background open (agent / MCP) must not steal
 * the tab the user is working in, so it leaves both the active session and the
 * split view untouched — unless there is no active session to preserve.
 */
export function addSession(set: SessionSetter, session: TerminalSession, options: OpenOptions = {}, scope = interactionWindow()) {
  const surface = scope && useTerminalWindows.getState().windows.find((w) => w.id === scope.id);
  const active = surface ? surface.activeSessionId : mainSessionStore.getState().activeSessionId;
  const focus = !options.background || active === null;
  set((s) => ({
    sessions: [...s.sessions, session],
    activeSessionId: focus && !surface ? session.id : s.activeSessionId,
  }));
  if (surface) {
    useTerminalWindows.getState().move([session.id], focus ? session.id : active, surface);
    if (focus) useLayoutStore.forWindow(scope).getState().setSplitTabActive(false);
  } else if (focus) useLayoutStore.getState().setSplitTabActive(false);
}

export function localSessionDraft(id: string, shell: string | undefined, connectionName = formatLocalShellTitle(shell ?? null)): TerminalSession {
  return { id, connectionId: "local", connectionName, status: "connecting", type: "local", localShell: shell };
}

export async function spawnLocalSession(
  sessionId: string,
  options: LocalConnectOptions = {},
): Promise<void> {
  const { args } = options;
  const spawned = await localConnect(sessionId, { cols: 80, rows: 24, ...options });
  const sess = useSessionStore.getState().sessions.find((x) => x.id === sessionId);
  // Closed while the backend was still starting: tear the now-running session down.
  if (!sess) {
    await localDisconnect(sessionId).catch(() => {});
    return;
  }
  // A command tab is a fixed executable, not a shell; never record it as localShell.
  if (args !== undefined || sess.localShell === spawned) return;
  const derivedName = sess.connectionName === formatLocalShellTitle(sess.localShell ?? null);
  patchSession(useSessionStore.setState as SessionSetter, sessionId, {
    localShell: spawned,
    ...(derivedName && !sess.localCommand && { connectionName: formatLocalShellTitle(spawned ?? null) }),
  });
}

export async function settleLocalSpawn(sessionId: string, spawn: Promise<unknown>): Promise<void> {
  try {
    await spawn;
  } catch (err) {
    markSessionError(useSessionStore.setState as SessionSetter, sessionId, err);
    throw err;
  }
  useSessionStore.getState().markConnected(sessionId);
}

/** Spawn a saved local host: its shell, working directory, env and startup command. */
export async function spawnLocalConnection(sessionId: string, connection: Connection, initialCwd?: string): Promise<void> {
  const local = connection.local ?? {};
  const shell = local.shell?.trim() || preferredShellSetting.get() || undefined;
  const configuredCwd = local.cwd?.trim() || undefined;
  const startupCommand = local.startup_command?.trim() || undefined;
  // A tracked directory is used only when the host has neither a configured cwd
  // nor a startup command, and it is passed outside the trust approval so moving
  // between directories never asks for approval again.
  const fallbackCwd = !configuredCwd && !startupCommand ? initialCwd?.trim() || undefined : undefined;
  const env = connection.env_vars?.length
    ? Object.fromEntries(envPairs(connection))
    : undefined;
  await spawnLocalSession(sessionId, {
    shell,
    cwd: configuredCwd,
    fallbackCwd,
    shellIntegration: hostToggle("shell-integration", connection.shell_integration),
    env,
    startupCommand,
    savedHost: true,
  });
}

function createLocalConnectionSession(set: SessionSetter, connection: Connection, sessionId: string, options: OpenOptions = {}, initialCwd?: string) {
  addSession(set, {
    id: sessionId,
    connectionId: connection.id,
    connectionName: connectionDisplayName(connection),
    status: "connecting",
    type: "local",
    localFallbackCwd: initialCwd,
  }, options);
}

async function connectLocalConnectionSession(connection: Connection, sessionId: string, initialCwd?: string): Promise<void> {
  try {
    await settleLocalSpawn(sessionId, spawnLocalConnection(sessionId, connection, initialCwd));
    useConnectionStore.getState().setLastUsed(connection.id).catch(() => {});
  } catch {
    // settleLocalSpawn already marked the session failed.
  }
}

async function startLocalSession(set: SessionSetter, cwd?: string): Promise<void> {
  if (refuseWhilePreviewing()) return;
  const sessionId = crypto.randomUUID();
  const scope = interactionWindow();
  const ui = useUIStore.forWindow(scope).getState();
  const shell = await policyShell(preferredShellSetting.get() ?? undefined);
  addSession(set, localSessionDraft(sessionId, shell), {}, scope);
  await settleLocalSpawn(sessionId, spawnLocalSession(sessionId, { shell, cwd, shellIntegration: getToggle("shell-integration") }));
  goToTerminal(ui);
}

async function startSession(
  set: SessionSetter,
  connection: Connection,
  sessionId: string,
) {
  createSshSession(set, connection, sessionId);
  await connectSshSession(set, connection, sessionId, { username: connection.username });
}

function createSshSession(
  set: SessionSetter,
  connection: Connection,
  sessionId: string,
  options: OpenOptions = {},
) {
  const session: TerminalSession = {
    id: sessionId,
    connectionId: connection.id,
    connectionName: connection.name?.trim() || `${connection.username}@${hostAndPort(connection)}`,
    status: "connecting",
    persist: resolvePersistSession(connection.persist_session),
    type: "ssh",
    encoding: connection.terminal_encoding,
  };

  addSession(set, session, options);
}

/**
 * Serialize connect attempts per session id. The backoff loop's in-flight
 * attempt, a manual reconnect, and workspace restore can otherwise issue
 * concurrent sshConnect for one session — and if the remote `screen` is briefly
 * absent at that moment they race into duplicate (zombie) servers, since screen
 * has no name-collision protection. Chaining makes the second caller wait, so it
 * re-attaches the server the first created instead of spawning its own.
 */
const sessionConnectChains = new Map<string, Promise<unknown>>();
function withSessionConnectLock<T>(sessionId: string, fn: () => Promise<T>): Promise<T> {
  const prev = sessionConnectChains.get(sessionId) ?? Promise.resolve();
  // Run fn after prev settles either way — a failed prior attempt must not wedge the chain.
  const next = prev.then(fn, fn);
  sessionConnectChains.set(sessionId, next);
  const clear = () => {
    if (sessionConnectChains.get(sessionId) === next) sessionConnectChains.delete(sessionId);
  };
  void next.then(clear, clear);
  return next;
}

const loginScriptRuns = new Map<string, LoginScriptRun>();
/** Runs still being prepared, by session; cancelling one takes it out. */
const loginScriptArming = new Map<string, symbol>();

const sessionById = (sessionId: string) => useSessionStore.getState().sessions.find((s) => s.id === sessionId);

/** Subscribe to output before dialing so login scripts see the first prompt; no scripts means no listener.
 *  `signedInWith` is undefined when the host's saved login is the one to type. */
async function armLoginScripts(sessionId: string, connection: Connection, signedInWith: ResolvedCredentials | undefined): Promise<void> {
  cancelLoginScripts(sessionId);
  const arming = Symbol(sessionId);
  const session = sessionById(sessionId);
  const scripts = loginScriptsOf(connection);
  if (!session || !scripts.length) return;
  loginScriptArming.set(sessionId, arming);
  const steps = await resolveLoginScripts(connection, scripts, signedInWith);
  const run = await armLoginScriptRun(session, steps, connection.terminal_encoding, session.connectionName);
  // Closed or cancelled while the values were read.
  if (!sessionById(sessionId) || loginScriptArming.get(sessionId) !== arming) {
    run.cancel();
    return;
  }
  loginScriptArming.delete(sessionId);
  loginScriptRuns.set(sessionId, run);
}

function cancelLoginScripts(sessionId: string) {
  loginScriptArming.delete(sessionId);
  loginScriptRuns.get(sessionId)?.cancel();
  loginScriptRuns.delete(sessionId);
}

/** Runs the host's pre-command, then starts the login scripts armed for this open. */
function runPreThenLoginScripts(connection: Connection, sessionId: string, type: "ssh" | "serial") {
  const run = loginScriptRuns.get(sessionId);
  void runHostCommand(connection, "pre", sessionId, type).then(() => run?.start());
}

/** What a new SSH shell is sent first.
 *  Reattach dials skip them: a multiplexer replays old scrollback that must not trigger
 *  Expect matches, and the shell they attach to is already running. */
function afterSshConnected(connection: Connection, sessionId: string, freshShell: boolean) {
  if (sessionById(sessionId)?.containerExec) return;
  if (!freshShell) cancelLoginScripts(sessionId);
  runPreThenLoginScripts(connection, sessionId, "ssh");
}

// Credentials can resolve after the tab closed, too late for the backend's early-close window.
function sshConnectOpen(params: Parameters<typeof sshConnect>[0]): Promise<boolean> {
  const open = () => {
    if (!sessionById(params.sessionId)) {
      return Promise.reject(new Error("Connection cancelled."));
    }
    return sshConnect(params);
  };
  // Tabs that could share one connection dial one at a time, so the first one's dial carries the rest.
  return params.shareConnection && params.connectionId
    ? withSessionConnectLock(`shared-connection:${params.connectionId}:${params.username}`, open)
    : open();
}

/** Connects `session` again under its id; a container tab first tries a connection its host's other
 *  tabs still hold. Resolves to undefined when nothing was dialed. */
async function redialSsh(
  session: TerminalSession,
  connection: Connection,
  credentialsFor: () => Promise<ResolvedCredentials>,
  { restore = false, joinShared = false, initialCwd }: {
    restore?: boolean;
    joinShared?: boolean;
    initialCwd?: string;
  },
): Promise<{ credentials: ResolvedCredentials | undefined; freshShell: boolean }> {
  const sessionId = session.id;
  const replacesGone = replacementShells.has(sessionId);
  const dial = async (container?: ContainerTarget): Promise<{ credentials: ResolvedCredentials; freshShell: boolean }> => {
    const credentials = await credentialsFor();
    const opts = await buildSshConnectOptions(connection, sessionId);
    if (!container) await armLoginScripts(sessionId, connection, credentials);
    const freshShell = await sshConnectOpen({
      sessionId,
      host: connection.host,
      port: connection.port,
      username: credentials.username,
      password: credentials.password,
      privateKey: credentials.privateKey,
      passphrase: credentials.passphrase,
      connectionId: connection.id,
      restore,
      joinShared,
      attachOnly: !!(session.persist && session.everConnected),
      initialCwd: initialCwd ?? (replacesGone ? useTerminalCwdStore.getState().cwds[sessionId] : undefined),
      startNotice: replacesGone ? i18n.t("terminal.xterm.restoredNewShell") : undefined,
      ...opts,
      // A container tab never shares, so it doesn't queue behind the host's other dials.
      ...(container && { container, persist: false, restore: false, attachOnly: false, shareConnection: false }),
    });
    replacementShells.delete(sessionId);
    return { credentials, freshShell: !container && !!freshShell };
  };
  const exec = session.containerExec;
  if (!exec) {
    return withSessionConnectLock(sessionId, async () => {
      await sshDisconnectForReconnect(sessionId);
      return dial();
    });
  }
  const target = containerTargetOf(exec, connection.id);
  // Container tabs dropped together queue per host, so the first one's dial carries the rest.
  return withSessionConnectLock(`container-exec:${connection.id}`, () =>
    withSessionConnectLock(sessionId, async () => {
      await sshDisconnectForReconnect(sessionId);
      for (const via of carriersOf(session, useSessionStore.getState().sessions)) {
        try {
          await containerExecOpen(sessionId, via, target);
          return { credentials: undefined, freshShell: false };
        } catch {
          // That tab's connection is gone too.
        }
      }
      return dial(target);
    }),
  );
}

/** How long an unattended reconnect waits to hear of a close made on another device. */
const TOMBSTONE_SYNC_WAIT_MS = 3_000;

/** Ids whose first shell stands in for one the host lost, kept until a dial succeeds. */
const replacementShells = new Set<string>();

async function closedOnAnotherDevice(sessionId: string): Promise<boolean> {
  const pulled = whenLoginSyncSettled()
    .then(() => import("@/services/sync"))
    .then(({ syncInBackground }) => syncInBackground())
    .catch(() => {});
  await settledWithin(pulled, TOMBSTONE_SYNC_WAIT_MS);
  const { tombstoneReasonFor } = await import("@/services/crossDeviceSessions");
  return tombstoneReasonFor(sessionId) === "closed";
}

function nextTick(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

/** Move a session tab and every store keyed by its id to a new id. */
function rekeySession(set: SessionSetter, oldId: string, newId: string, initialCwd?: string) {
  cancelBackoff(oldId);
  cancelLoginScripts(oldId);
  connectOverrides.delete(oldId);
  replacementShells.delete(oldId);
  replacementShells.add(newId);
  const skipPick = skipPickOnce.delete(oldId);
  set((s) => ({
    sessions: s.sessions.map((sess) => sess.id === oldId ? {
      ...sess,
      id: newId,
      status: "connecting",
      everConnected: false,
      errorMessage: undefined,
      errorCode: undefined,
      errorParams: undefined,
      identityPick: undefined,
      skipIdentityPick: undefined,
      connectedUsername: undefined,
      reconnectWait: undefined,
    } : sess),
    activeSessionId: s.activeSessionId === oldId ? newId : s.activeSessionId,
  }));
  setSkipPick(set, newId, skipPick);
  useLayoutStore.getState().rekeySession(oldId, newId);
  useTerminalWindows.getState().rekeySession(oldId, newId);
  useTerminalCwdStore.getState().clear(oldId);
  if (initialCwd) useTerminalCwdStore.getState().setCwd(newId, initialCwd);
}

/** Recreates a session the host no longer has, unless nobody asked and another device closed it.
 *  The fresh id keeps a late tombstone for the old one from retiring the new shell. */
async function recreateGoneSession(
  set: SessionSetter,
  get: () => SessionStore,
  session: TerminalSession,
  connection: Connection,
  credentialsFor: (id: string) => Promise<ResolvedCredentials>,
  { askedByUser = false, keepTrying = false, joinShared, initialCwd = useTerminalCwdStore.getState().cwds[session.id] }: {
    askedByUser?: boolean;
    /** The backoff loop that led here ended with the old id: start one for the new id on a transient failure. */
    keepTrying?: boolean;
    joinShared?: boolean;
    initialCwd?: string;
  },
): Promise<{ ok: boolean }> {
  if (!askedByUser && (await closedOnAnotherDevice(session.id))) {
    const { sessionEnded } = await import("@/services/crossDeviceSessions");
    sessionEnded(session.id, "closed");
    return { ok: false };
  }
  // Releases the old id's port forwards, or the new shell finds the host already claimed and opens none.
  await sshDisconnect(session.id).catch(() => {});
  if (!get().sessions.some((s) => s.id === session.id)) return { ok: false };

  const wasBackground = isInBackground(session.id);
  const newId = crypto.randomUUID();
  rekeySession(set, session.id, newId, initialCwd);
  const fresh: TerminalSession = { ...session, id: newId, everConnected: false };
  // Let the terminal view remount and attach the output stream for the new id first.
  await nextTick();
  try {
    const dial = () => redialSsh(fresh, connection, () => credentialsFor(newId), { joinShared, initialCwd });
    // The background mark is per id, and a restore must never open a sign-in dialog.
    const { credentials, freshShell } = await (wasBackground ? inBackground(newId, dial) : dial());
    setSkipPick(set, newId, false);
    markSshConnected(set, newId, credentials?.username ?? session.connectedUsername);
    if (credentials) reportConnectionAudit(connection, "connection.started", credentials);
    afterSshConnected(connection, newId, freshShell);
    return { ok: true };
  } catch (err) {
    setSkipPick(set, newId, false);
    markSessionError(set, newId, err);
    const failed = get().sessions.find((s) => s.id === newId);
    if (keepTrying && failed && strandedByNetwork(failed)) {
      void import("./reconnectBackoff").then(({ reconnectWithBackoff }) => reconnectWithBackoff(newId));
    }
    return { ok: false };
  }
}

// A username is enough to try SSH's none method. The server decides whether it needs credentials.
function requireSshUsername(username: string) {
  if (!username?.trim()) throw new Error("No username provided");
}

async function connectSshSession(
  set: SessionSetter,
  connection: Connection,
  sessionId: string,
  credentials: ResolvedCredentials,
  initialCwd?: string,
) {
  const { password, privateKey, passphrase } = credentials;
  try {
    requireSshUsername(connection.username);
    const opts = await buildSshConnectOptions(connection, sessionId);
    const freshShell = await withSessionConnectLock(sessionId, async () => {
      await armLoginScripts(sessionId, connection, credentials);
      return sshConnectOpen({
        sessionId,
        host: connection.host,
        port: connection.port,
        username: connection.username,
        password,
        privateKey,
        passphrase,
        connectionId: connection.id,
        initialCwd,
        ...opts,
      });
    });
    markSshConnected(set, sessionId, connection.username);

    useConnectionStore.getState().setLastUsed(connection.id).catch(() => {});
    reportConnectionAudit(connection, "connection.started", credentials);
    afterSshConnected(connection, sessionId, !!freshShell);

    sshDetectDistro(sessionId)
      .then((distro) => useConnectionStore.getState().setDistro(connection.id, distro, { detected: true }))
      .catch(() => {});
  } catch (err) {
    markSessionError(set, sessionId, err);
    throw err;
  }
}

async function startSerialSession(
  set: SessionSetter,
  connection: Connection,
  sessionId: string,
  options: OpenOptions = {},
) {
  const serialParams = createSerialSession(set, connection, sessionId, options);
  await connectSerialSession(set, connection, sessionId, serialParams);
}

function createSerialSession(
  set: SessionSetter,
  connection: Connection,
  sessionId: string,
  options: OpenOptions = {},
) {
  const serialParams: SerialConnectParams = {
    sessionId,
    port: connection.serial_port ?? "",
    baud: connection.serial_baud ?? 115200,
    dataBits: connection.serial_data_bits,
    parity: connection.serial_parity,
    stopBits: connection.serial_stop_bits,
    flowControl: connection.serial_flow_control,
  };

  const session: TerminalSession = {
    id: sessionId,
    connectionId: connection.id,
    connectionName: connection.name?.trim() || connection.serial_port || i18n.t("home.serialFallback"),
    status: "connecting",
    type: "serial",
    serialConfig: serialParams,
    encoding: connection.terminal_encoding,
  };

  addSession(set, session, options);

  return serialParams;
}

async function connectSerialSession(
  set: SessionSetter,
  connection: Connection,
  sessionId: string,
  serialParams: SerialConnectParams,
) {
  try {
    await openSerialPort(set, sessionId, serialParams, connection, { status: "connected" });
    useConnectionStore.getState().setLastUsed(connection.id).catch(() => {});
  } catch (err) {
    markSessionError(set, sessionId, err);
  }
}

function createTelnetSession(
  set: SessionSetter,
  connection: Connection,
  sessionId: string,
  options: OpenOptions = {},
) {
  addSession(set, {
    id: sessionId,
    connectionId: connection.id,
    connectionName: connectionDisplayName(connection),
    status: "connecting",
    type: "telnet",
    encoding: connection.terminal_encoding,
  }, options);
}

/**
 * Opens the stream; refused while Telnet is turned off. `redial` drops the session's old
 * connection first, since devices often allow a single Telnet session. Host pre- and
 * post-commands don't run here: the first thing a Telnet server reads is its login prompt.
 * Automatic answers do, since they wait for that prompt.
 */
async function dialTelnet(connection: Connection, sessionId: string, redial = false) {
  if (!getToggle("telnet")) throw new Error(i18n.t("common.error.telnetDisabled"));
  // One at a time: a slower earlier dial would start or cancel the answers of this one.
  await withSessionConnectLock(sessionId, async () => {
    if (redial) await telnetDisconnect(sessionId, true);
    await armLoginScripts(sessionId, connection, undefined);
    if (!sessionById(sessionId)) return;
    await telnetConnect(connection, sessionId);
    loginScriptRuns.get(sessionId)?.start();
  });
}

async function connectTelnetSession(set: SessionSetter, connection: Connection, sessionId: string, redial = false) {
  try {
    await dialTelnet(connection, sessionId, redial);
    patchSession(set, sessionId, { status: "connected", everConnected: true });
    useConnectionStore.getState().setLastUsed(connection.id).catch(() => {});
  } catch (err) {
    markSessionError(set, sessionId, err);
  }
}

/** Serial, Telnet and local hosts, which skip SSH entirely; null for every other host. Never rejects. */
function startRawSession(
  set: SessionSetter,
  connection: Connection,
  sessionId: string,
  options: OpenOptions = {},
  initialCwd?: string,
): Promise<void> | null {
  if (isLocalProtocol(connection)) {
    if (isMobileShell()) {
      appToast("info", i18n.t("common.toast.localHostDesktopOnly"));
      return Promise.resolve();
    }
    createLocalConnectionSession(set, connection, sessionId, options, initialCwd);
    return connectLocalConnectionSession(connection, sessionId, initialCwd);
  }
  if (connection.connection_type === "serial") return startSerialSession(set, connection, sessionId, options);
  if (!isTelnetProtocol(connection)) return null;
  createTelnetSession(set, connection, sessionId, options);
  return connectTelnetSession(set, connection, sessionId);
}

/**
 * Mark a session failed. `err` may be an Error or an already-built message.
 * `onlyIfConnecting` spares a session whose status something else has settled.
 * `code` is for callers holding a message rather than the original error.
 */
function markSessionError(
  set: SessionSetter,
  sessionId: string,
  err: unknown,
  { onlyIfConnecting = false, code, identityPick, params }: { onlyIfConnecting?: boolean; code?: BackendErrorCode; identityPick?: IdentityPickIssue; params?: Record<string, string> } = {},
) {
  cancelLoginScripts(sessionId);
  const msg = describeError(err, i18n.t);
  const errorCode = code ?? backendErrorCode(err) ?? undefined;
  const errorParams = params ?? backendErrorParams(err);
  const pick = identityPick ?? identityPickIssueOf(err);
  patchSession(
    set,
    sessionId,
    { status: "error", errorMessage: msg, errorCode, errorParams, identityPick: pick },
    (sess) => !onlyIfConnecting || sess.status === "connecting",
  );
}

function patchSession(set: SessionSetter, sessionId: string, patch: Partial<TerminalSession>, onlyIf?: (sess: TerminalSession) => boolean) {
  set((s) => ({
    sessions: s.sessions.map((sess) => (sess.id === sessionId && (!onlyIf || onlyIf(sess)) ? { ...sess, ...patch } : sess)),
  }));
}

/** Every open resets DTR/RTS at the OS, so the lines are re-read from each one. A saved host's
 *  pre-command and automatic answers follow every open; `connection` is undefined for a one-off port. */
async function openSerialPort(
  set: SessionSetter,
  sessionId: string,
  params: SerialConnectParams,
  connection: Connection | undefined,
  patch: Partial<TerminalSession> = {},
) {
  await withSessionConnectLock(sessionId, async () => {
    if (connection) await armLoginScripts(sessionId, connection, undefined);
    // A tab closed meanwhile would leave the port open with nothing to close it.
    if (!sessionById(sessionId)) return;
    const serialLines = await serialConnect(params);
    patchSession(set, sessionId, { ...patch, serialLines });
    if (connection) runPreThenLoginScripts(connection, sessionId, "serial");
  });
}

/** Mark a session connecting again, clearing any previous failure. */
function markSessionConnecting(set: SessionSetter, sessionId: string) {
  patchSession(set, sessionId, {
    status: "connecting",
    errorMessage: undefined,
    errorCode: undefined,
    errorParams: undefined,
    identityPick: undefined,
    reconnectWait: undefined,
  });
}

function markSshConnected(set: SessionSetter, sessionId: string, username: string | undefined) {
  patchSession(set, sessionId, { status: "connected", everConnected: true, connectedUsername: username });
}

function markSessionDisconnected(set: SessionSetter, sessionId: string) {
  cancelLoginScripts(sessionId);
  patchSession(set, sessionId, { status: "disconnected" });
}

// Auth/username supplied through the overlay, carried across the two-step prompt
// flow (username first, then auth) for a single session. Cleared on success.
const connectOverrides = new Map<string, ConnectRetryOverride>();
const skipPickOnce = new Set<string>();

function setSkipPick(set: SessionSetter, sessionId: string, on: boolean) {
  if (on) skipPickOnce.add(sessionId);
  else skipPickOnce.delete(sessionId);
  patchSession(set, sessionId, { skipIdentityPick: on || undefined });
}

function resolveSessionCredentials(connection: Connection, sessionId: string): Promise<ResolvedCredentials> {
  return resolveConnectionCredentials(connection, { skipPick: skipPickOnce.has(sessionId) });
}

function passphraseSecretKey(connection: Connection, credentials: ResolvedCredentials): string | null {
  if (credentials.keyId) return `key:${credentials.keyId}:passphrase`;
  return credentials.identityId || connection.identity_id ? null : `passphrase:${connection.id}`;
}

async function resolveOverrideAuth(connection: Connection, override: ConnectRetryOverride): Promise<ResolvedCredentials> {
  const typedHostSecret = !override.identityId && (override.keyId || override.password !== undefined || override.privateKey !== undefined || override.passphrase !== undefined);
  const base = await resolveConnectionCredentials(connection, { skipPick: !!typedHostSecret }).catch((err) => {
    if (identityPickIssueOf(err)) return { username: connection.username } as ResolvedCredentials;
    throw err;
  });
  const username = override.username?.trim() || base.username || connection.username;
  const tolerant = (key: string) => getSecret(key).catch(() => null);

  if (override.identityId) {
    const identity = findLoadedIdentity(override.identityId);
    if (identity && !mayPickIdentity(await canFromStoresAsync(), identity, connection)) {
      throw await identityHiddenError(identity);
    }
    if (identity) return identityCredentials(identity, tolerant, keyCertificate);
  } else if (override.keyId) {
    return {
      username,
      privateKey: await keyMaterial(override.keyId, tolerant, keyCertificate),
      passphrase: (await tolerant(`key:${override.keyId}:passphrase`)) ?? undefined,
      keyId: override.keyId,
    };
  } else if (override.password !== undefined || override.privateKey !== undefined || override.passphrase !== undefined) {
    return {
      username,
      password: override.password || undefined,
      privateKey: override.privateKey || undefined,
      passphrase: override.passphrase || undefined,
    };
  }
  return { ...base, username };
}

/**
 * Persist overlay-supplied auth/username back onto the host config so future
 * connections succeed without prompting. Mirrors the connection form's save:
 * identity/key references go on the record, inline secrets go to the vault.
 */
async function persistConnectAuth(connection: Connection, override: ConnectRetryOverride): Promise<void> {
  const data = connectionToFormData(connection);

  if (override.username?.trim() && !override.identityId) {
    data.username = override.username.trim();
  }

  if (override.identityId) {
    const identity = findLoadedIdentity(override.identityId);
    data.ssh_agent = undefined;
    data.identity_id = override.identityId;
    data.key_id = undefined;
    data.auth_type = identity?.key_id ? "key" : "password";
  } else if (override.keyId) {
    data.ssh_agent = undefined;
    data.identity_id = undefined;
    data.key_id = override.keyId;
    data.auth_type = "key";
  } else if (override.privateKey?.trim()) {
    data.ssh_agent = undefined;
    data.identity_id = undefined;
    data.key_id = undefined;
    data.auth_type = "key";
    await storeSecret(`key:${connection.id}`, override.privateKey.trim()).catch(reportUploadFailure("persistConnectAuth"));
    if (override.passphrase) {
      await storeSecret(`passphrase:${connection.id}`, override.passphrase).catch(reportUploadFailure("persistConnectAuth"));
    }
  } else if (override.password) {
    data.ssh_agent = undefined;
    data.identity_id = undefined;
    data.key_id = undefined;
    data.auth_type = "password";
    await storeSecret(`password:${connection.id}`, override.password).catch(reportUploadFailure("persistConnectAuth"));
  }

  await useConnectionStore.getState().updateConnection(connection.id, data);
}

/**
 * Turn an ephemeral (quick-connect) connection into a saved host: reuse a
 * matching Personal-vault host if one exists, otherwise create one, then
 * persist the auth the user just entered. Returns the saved connection.
 */
async function materializeSavedConnection(
  connection: Connection,
  override: ConnectRetryOverride,
): Promise<Connection> {
  const username = override.username?.trim() || connection.username;
  const { connections } = useConnectionStore.getState();
  const match = findSavedHostMatch(connections, {
    host: connection.host,
    port: connection.port,
    username,
    vaultId: "personal",
  });
  const target =
    match ??
    (await useConnectionStore.getState().saveConnection({
      name: connection.name,
      host: connection.host,
      port: connection.port,
      username,
      vault_id: "personal",
      auth_type: "password", // placeholder; corrected below by persistConnectAuth
      tags: [],
    }));
  await persistConnectAuth(target, override);
  return target;
}

/** A web host's page in a tab; an already-open one is brought forward. Null on mobile. */
function openWebSession(set: SessionSetter, connection: Connection): string | null {
  if (isMobileShell()) {
    appToast("info", i18n.t("common.toast.webHostDesktopOnly"));
    return null;
  }
  if (!ephemeralConnections.has(connection.id)) {
    useConnectionStore.getState().setLastUsed(connection.id).catch(() => {});
  }
  const existing = mainSessionStore.getState().sessions.find((s) => s.type === "web" && s.connectionId === connection.id);
  if (existing) {
    revealSession(existing.id);
    return existing.id;
  }
  const id = crypto.randomUUID();
  addSession(set, {
    id,
    connectionId: connection.id,
    connectionName: connectionDisplayName(connection),
    status: "connected",
    type: "web",
    webUrl: webUrl(connection),
  });
  return id;
}

type PaneSessionType = "database" | "desktop";

const closeDesktop = (sessionId: string, reconnecting?: boolean) => import("@/services/remoteDesktop").then(({ desktopClose }) => desktopClose(sessionId, reconnecting)).catch(() => {});

// Reconnect keeps the database workspace state; a removed session drops it with the backend session.
const PANE_SESSIONS: Record<PaneSessionType, {
  open: (connection: Connection, sessionId: string, interactive: boolean) => Promise<unknown>;
  closeForReconnect: (sessionId: string) => Promise<void>;
  release: (sessionId: string) => Promise<void>;
}> = {
  database: {
    open: (connection, sessionId, interactive) => import("@/services/database").then(({ openDatabase }) => openDatabase(connection, { sessionId, interactive })),
    closeForReconnect: (sessionId) => import("@/services/database").then(({ dbClose }) => dbClose(sessionId, true)).catch(() => {}),
    release: (sessionId) => import("@/stores/databaseStore").then(({ useDatabaseStore }) => useDatabaseStore.getState().close(sessionId)).catch(() => {}),
  },
  desktop: {
    open: (connection, sessionId, interactive) => import("@/services/remoteDesktop").then(({ openDesktop }) => openDesktop(connection, { sessionId, interactive })),
    closeForReconnect: (sessionId) => closeDesktop(sessionId, true),
    release: (sessionId) => closeDesktop(sessionId),
  },
};

const isPaneSessionType = (type: TerminalSession["type"]): type is PaneSessionType => type in PANE_SESSIONS;

async function dialPaneSession(set: SessionSetter, sessionId: string, type: PaneSessionType, connection: Connection): Promise<void> {
  markSessionConnecting(set, sessionId);
  try {
    await PANE_SESSIONS[type].open(connection, sessionId, true);
  } catch (err) {
    markSessionError(set, sessionId, err);
    return;
  }
  // Closed while it opened: the close found nothing to release.
  if (!useSessionStore.getState().sessions.some((s) => s.id === sessionId)) {
    void PANE_SESSIONS[type].release(sessionId);
    return;
  }
  patchSession(set, sessionId, { status: "connected", everConnected: true });
  useConnectionStore.getState().setLastUsed(connection.id).catch(() => {});
}

export function revealMobileSession(sessionId: string): void {
  const session = useSessionStore.getState().sessions.find((s) => s.id === sessionId);
  if (!session?.connectionId || !isPaneSessionType(session.type)) return;
  const nav = useMobileNavStore.getState();
  const top = nav.stack[nav.stack.length - 1];
  if (top && isSessionScreen(top) && top.sessionId === sessionId) return;
  nav.push({ kind: session.type, sessionId, connectionId: session.connectionId });
}

function openPaneSession(set: SessionSetter, connection: Connection, type: PaneSessionType): string {
  const id = crypto.randomUUID();
  const mobile = isMobileShell();
  addSession(set, {
    id,
    connectionId: connection.id,
    connectionName: connectionDisplayName(connection),
    status: "connecting",
    type,
  }, { background: mobile });
  if (mobile) revealMobileSession(id);
  void dialPaneSession(set, id, type, connection);
  return id;
}

/** FTP/WebDAV hosts open the file browser, web hosts a page tab, database hosts a workspace. Null when the host has a terminal. */
function openWithoutTerminal(set: SessionSetter, connection: Connection, sessionId: string): string | null {
  if (isFileOnlyProtocol(connection)) {
    useUIStore.getState().openSftpWith(connection.id);
    return sessionId;
  }
  if (isWebProtocol(connection)) return openWebSession(set, connection) ?? sessionId;
  if (isDatabaseProtocol(connection)) return openPaneSession(set, connection, "database");
  if (isDesktopProtocol(connection)) return openPaneSession(set, connection, "desktop");
  return null;
}

function beginConnection(set: SessionSetter, connectionId: string, initialCwd?: string): string {
  const connection = openableConnection(connectionId);

  const sessionId = crypto.randomUUID();

  const opened = openWithoutTerminal(set, connection, sessionId);
  if (opened) return opened;

  if (startRawSession(set, connection, sessionId, {}, initialCwd)) return sessionId;

  createSshSession(set, connection, sessionId);
  void resolveConnectionCredentials(connection)
    .then((credentials) => {
      const resolvedConnection = { ...connection, username: credentials.username };
      return connectSshSession(set, resolvedConnection, sessionId, credentials, initialCwd);
    })
    .catch((err) => markSessionError(set, sessionId, err));

  return sessionId;
}

async function connectConnection(
  set: SessionSetter,
  connectionId: string,
  options: OpenOptions & { keepFailedSession?: boolean; initialCwd?: string } = {},
): Promise<string> {
  const connection = openableConnection(connectionId);

  const sessionId = crypto.randomUUID();

  const opened = openWithoutTerminal(set, connection, sessionId);
  if (opened) return opened;

  const raw = startRawSession(set, connection, sessionId, options, options.initialCwd);
  if (raw) {
    await raw;
    return sessionId;
  }

  // Add the session synchronously before awaiting credentials so the TitleBar
  // guard (sessions.length === 0 → redirect to hosts) doesn't fire during the
  // async credential resolution window.
  createSshSession(set, connection, sessionId, options);

  try {
    const credentials = await resolveConnectionCredentials(connection);
    const sessionConnection = { ...connection, username: credentials.username };
    await connectSshSession(set, sessionConnection, sessionId, credentials, options.initialCwd);
  } catch (err) {
    // connectSshSession already marks the session as "error"; if the failure
    // happened earlier (e.g. credential resolution), mark it here so the
    // error overlay is shown rather than leaving the session stuck on "connecting".
    markSessionError(set, sessionId, err, { onlyIfConnecting: true });
    if (!options.keepFailedSession) throw err;
  }
  return sessionId;
}

/** Never throws: the session is already connected, so a failed save leaves it on the quick-connect host. */
async function adoptSavedConnection(
  set: SessionSetter,
  sessionId: string,
  connection: Connection,
  override: ConnectRetryOverride,
): Promise<Connection> {
  try {
    const target = await materializeSavedConnection(connection, override);
    set((s) => ({
      sessions: s.sessions.map((sess) =>
        sess.id === sessionId
          ? { ...sess, connectionId: target.id, connectionName: target.name?.trim() || sess.connectionName }
          : sess,
      ),
    }));
    dropEphemeralConnection(connection.id);
    return target;
  } catch (err) {
    notifyError(err);
    return connection;
  }
}

async function saveIdentityChoice(connection: Connection, saveAs: IdentitySaveAs, identityId: string): Promise<void> {
  const picks = useIdentityPickStore.getState();
  if (saveAs === "pick") return picks.setHostPick(connection.id, identityId);
  const teamId = resolveTeamIdForVaultId(connection.vault_id);
  if (teamId) await picks.setVaultDefault(teamId, identityId);
}

export const mainSessionStore = create<SessionStore>((set, get) => ({
  sessions: [],
  activeSessionId: null,

  connect: async (connectionId, options) => {
    refuseOrThrow(connectionTarget(connectionId));
    return connectConnection(set as SessionSetter, connectionId, options);
  },

  beginSession: (connectionId, initialCwd) => {
    refuseOrThrow(connectionTarget(connectionId));
    return beginConnection(set as SessionSetter, connectionId, initialCwd);
  },

  connectMany: async (connectionIds) => {
    refuseOrThrow();
    const uniqueIds = [...new Set(connectionIds)];
    const sessionIds = uniqueIds.map((id) => beginConnection(set as SessionSetter, id));
    if (sessionIds.length === 0) throw new Error(i18n.t("common.error.noConnectionsSelected"));
    return sessionIds;
  },

  connectDirect: async (connection) => {
    if (refuseWhilePreviewing()) return;
    const sessionId = crypto.randomUUID();
    ephemeralConnections.set(connection.id, connection);
    if (openWithoutTerminal(set as SessionSetter, connection, sessionId)) return;
    await (startRawSession(set as SessionSetter, connection, sessionId) ?? startSession(set as SessionSetter, connection, sessionId));
  },

  connectLocal: () => startLocalSession(set as SessionSetter),

  connectLocalAt: (cwd: string) => startLocalSession(set as SessionSetter, cwd),

  beginLocalSession: (shell, cwd) => {
    refuseOrThrow();
    const sessionId = crypto.randomUUID();
    addSession(set as SessionSetter, localSessionDraft(sessionId, shell));
    settleLocalSpawn(sessionId, spawnLocalSession(sessionId, { shell, cwd, shellIntegration: getToggle("shell-integration") })).catch(() => {});
    return sessionId;
  },

  beginLocalCommand: ({ command, args, env, cwd, title, keyContent }) => {
    refuseOrThrow();
    const sessionId = crypto.randomUUID();
    addSession(set as SessionSetter, {
      ...localSessionDraft(sessionId, undefined, title),
      localCommand: command,
      localArgs: args,
    });
    settleLocalSpawn(sessionId, spawnLocalSession(sessionId, { shell: command, cwd, shellIntegration: false, args, env, keyContent })).catch(() => {});
    return sessionId;
  },

  beginEditorPane: (forSessionId) => {
    const { sessions } = get();
    const host = sessions.find((s) => s.id === forSessionId);
    if (!host) return null;
    const existing = sessions.find((s) => s.type === "editor" && s.editorFor === forSessionId);
    if (existing) return existing.id;
    const id = crypto.randomUUID();
    addSession(set as SessionSetter, { id, connectionId: host.connectionId, connectionName: host.connectionName, status: "connected", type: "editor", editorFor: forSessionId });
    return id;
  },

  connectAt: async (connectionId, cwd) => {
    if (refuseWhilePreviewing(connectionTarget(connectionId))) return;
    const ui = useUIStore.getState();
    await connectConnection(set as SessionSetter, connectionId, { initialCwd: cwd });
    goToTerminal(ui);
  },

  connectSerial: async (connectionId) => {
    if (refuseWhilePreviewing(connectionTarget(connectionId))) return;
    const connection = findConnection(connectionId);
    if (!connection) throw new Error(i18n.t("common.error.connectionNotFound"));

    const sessionId = crypto.randomUUID();
    const ui = useUIStore.getState();
    await startSerialSession(set as SessionSetter, connection, sessionId);
    goToTerminal(ui);
  },

  connectSerialEphemeral: async (initialPort?: string) => {
    if (refuseWhilePreviewing()) return;
    const sessionId = crypto.randomUUID();
    const session: TerminalSession = {
      id: sessionId,
      connectionId: "serial-ephemeral",
      connectionName: i18n.t("home.serialFallback"),
      status: "connecting",
      type: "serial",
      initialSerialPort: initialPort,
    };
    addSession(set as SessionSetter, session);
    goToTerminal();
  },

  connectSerialEphemeralFinalize: async (sessionId, params) => {
    patchSession(set, sessionId, { serialConfig: params, status: "connecting", errorMessage: undefined });
    try {
      await openSerialPort(set, sessionId, params, undefined, { status: "connected" });
    } catch (err) {
      markSessionError(set, sessionId, err);
    }
  },

  resetSerialEphemeral: (sessionId) => {
    patchSession(set, sessionId, { serialConfig: undefined, status: "connecting", errorMessage: undefined });
  },

  closeSerialPort: async (sessionId) => {
    const session = get().sessions.find((s) => s.id === sessionId);
    if (!session || session.type !== "serial") return;
    // Ordering matters: the backend reports the close as soon as the port
    // drops, and handleSessionClosed only starts the backoff loop for a session
    // that still reads 'connected'.
    markSessionDisconnected(set, sessionId);
    cancelBackoff(sessionId);
    await serialDisconnect(sessionId).catch(() => {});
  },

  setSerialAutoReconnect: async (sessionId, enabled) => {
    const session = get().sessions.find((s) => s.id === sessionId);
    if (!session) return;
    const connection = connectionForSession(session);
    if (connection) {
      await patchConnection(connection, { serial_auto_reconnect: enabled });
      return;
    }
    patchSession(set, sessionId, { autoReconnect: enabled });
  },

  setSerialLine: async (sessionId, line, level) => {
    const serialLines = await serialSetLine(sessionId, line, level);
    patchSession(set, sessionId, { serialLines });
  },

  disconnect: async (sessionId, options) => {
    cancelLoginScripts(sessionId);
    cancelBackoff(sessionId);
    const session = get().sessions.find((s) => s.id === sessionId);
    // Awaited below, after the session row is removed: the tab closes immediately
    // but disconnect() still resolves only once the port is genuinely released.
    let rawTeardown: Promise<void> | null = null;
    if (session?.type === "local") {
      await localDisconnect(sessionId);
    } else if (session?.type === "serial") {
      const conn = session.connectionId ? findConnection(session.connectionId) : undefined;
      rawTeardown = (async () => {
        try {
          if (conn) await runHostCommand(conn, "post", sessionId, "serial");
        } finally {
          await serialDisconnect(sessionId).catch(() => {});
        }
      })();
    } else if (session?.type === "telnet") {
      rawTeardown = telnetDisconnect(sessionId).catch(() => {});
    } else if (!session || isTerminalSession(session)) {
      const connection = session?.connectionId ? findConnection(session.connectionId) : undefined;
      const persist = !!session?.persist;
      const wasAttached = session?.status === "connected";
      // The tab closes immediately; kill/tombstone resolve in the background.
      // Shared sessions: another device listing this session means close only
      // detaches; otherwise the backend kills unless a client is still attached
      // there (host-side count), and confirms with the kill sentinel — only a
      // confirmed kill publishes the tombstone.
      void (async () => {
        let killed = false;
        const postCmd = connection ? resolveHostCommand(connection, "post") : null;
        try {
          if (connection && postCmd?.kind === "snippet") {
            await runHostCommand(connection, "post", sessionId, session?.type ?? "ssh");
          }
        } finally {
          try {
            let kill = !options?.detach;
            if (persist && kill) {
              const { otherDeviceListsSession } = await import("./crossDeviceSessionsStore");
              kill = !otherDeviceListsSession(sessionId);
            }
            killed = await sshDisconnect(
              sessionId,
              postCmd?.kind === "inline" ? postCmd.text : undefined,
              kill,
              wasAttached,
            );
          } catch {
            // best effort; an unreachable host means nothing was killed
          }
        }
        if (persist && killed) {
          const [{ useCrossDeviceSessionsStore }, { publishLiveSessionsNow }] = await Promise.all([
            import("./crossDeviceSessionsStore"),
            import("@/services/liveSessionPublisher"),
          ]);
          useCrossDeviceSessionsStore.getState().markClosed(sessionId, "closed");
          publishLiveSessionsNow();
        }
        if (connection) reportConnectionAudit(connection, "connection.ended");
      })();
    }
    const state = get();
    const remaining = state.sessions.filter((s) => s.id !== sessionId);
    set({
      sessions: remaining,
      activeSessionId:
        state.activeSessionId === sessionId
          ? ([...remaining].reverse().find((s) => !ownerOfSession(s.id))?.id ?? null)
      : state.activeSessionId,
    });
    useLayoutStore.getState().removeSession(sessionId);
    useTerminalCwdStore.getState().clear(sessionId);
    usePanelSftpStore.getState().closeSession(sessionId);
    if (rawTeardown) await rawTeardown;
  },

  setActive: (sessionId) => set({ activeSessionId: sessionId }),

  renameSession: (sessionId, title) =>
    set((s) => ({
      sessions: s.sessions.map((sess) =>
        sess.id === sessionId ? { ...sess, title: normalizeTabTitle(title) } : sess,
      ),
    })),

  setWebIcon: (sessionId, icon) =>
    set((s) => ({
      sessions: s.sessions.map((sess) => (sess.id === sessionId ? { ...sess, webIcon: icon } : sess)),
    })),

  setSessionsLocked: (sessionIds, locked) =>
    set((s) => ({
      sessions: s.sessions.map((sess) => (sessionIds.includes(sess.id) ? { ...sess, locked } : sess)),
    })),

  markDisconnected: (sessionId) => markSessionDisconnected(set, sessionId),

  // Steady "connecting" the auto-reconnect loop holds across attempts, so the
  // overlay shows the normal connection steps (TCP step spinning) instead of a
  // separate panel. Idempotent and clears any prior error.
  markConnecting: (sessionId) => {
    const sess = get().sessions.find((x) => x.id === sessionId);
    if (!sess || (sess.status === "connecting" && sess.errorMessage === undefined)) return;
    markSessionConnecting(set, sessionId);
  },

  setReconnectWait: (sessionId, wait) => {
    if (get().sessions.find((x) => x.id === sessionId)?.reconnectWait === wait) return;
    set((s) => ({
      sessions: s.sessions.map((sess) => (sess.id === sessionId ? { ...sess, reconnectWait: wait } : sess)),
    }));
  },

  // Rehydrate the whole session list at launch (workspace restore). Replaces
  // state wholesale — only valid while the store is empty.
  restoreSessions: (sessions, activeSessionId) =>
    set(() => ({
      sessions,
      activeSessionId: activeSessionId ?? sessions[sessions.length - 1]?.id ?? null,
    })),

  markConnected: (sessionId) =>
    patchSession(set as SessionSetter, sessionId, {
      status: "connected",
      errorMessage: undefined,
      errorCode: undefined,
      errorParams: undefined,
      reconnectWait: undefined,
      everConnected: true,
    }),

  markError: (sessionId, message, code, identityPick, params) => markSessionError(set, sessionId, message, { code, identityPick, params }),

  reconnect: async (sessionId, options) => {
    const session = get().sessions.find((s) => s.id === sessionId);
    if (!session || (session.type !== "ssh" && session.type !== "local" && session.type !== "serial" && session.type !== "telnet" && !isPaneSessionType(session.type))) return;

    if (session.type === "local") {
      if (session.localCommand) return;
      markSessionConnecting(set, sessionId);
      if (session.connectionId && session.connectionId !== "local") {
        const connection = findConnection(session.connectionId);
        if (!connection || connection.connection_type !== "local") {
          markSessionError(set, sessionId, i18n.t("common.error.connectionConfigNotFound"));
          return;
        }
        await connectLocalConnectionSession(connection, sessionId, session.localFallbackCwd);
      } else {
        await settleLocalSpawn(sessionId, spawnLocalSession(sessionId, {
          shell: session.localShell,
          cwd: useTerminalCwdStore.getState().cwds[sessionId] ?? session.localFallbackCwd,
          shellIntegration: getToggle("shell-integration"),
        })).catch(() => {});
      }
      return;
    }

    if (session.type === "serial" && session.serialConfig) {
      markSessionConnecting(set, sessionId);
      try {
        await openSerialPort(set, sessionId, session.serialConfig, findConnection(session.connectionId), { status: "connected" });
      } catch (err) {
        markSessionError(set, sessionId, err);
      }
      return;
    }
    if (session.type === "serial") {
      markSessionError(set, sessionId, i18n.t("common.error.serialPortConfigNotFound"));
      return;
    }

    const connection = findConnection(session.connectionId);
    if (!connection) {
      markSessionError(set, sessionId, i18n.t("common.error.connectionConfigNotFound"));
      return;
    }

    if (isPaneSessionType(session.type)) {
      await PANE_SESSIONS[session.type].closeForReconnect(sessionId);
      await dialPaneSession(set, sessionId, session.type, connection);
      return;
    }

    if (session.type === "telnet") {
      markSessionConnecting(set, sessionId);
      await connectTelnetSession(set, connection, sessionId, true);
      return;
    }

    markSessionConnecting(set, sessionId);
    setSkipPick(set, sessionId, !!options?.skipIdentityPick);

    try {
      const { credentials, freshShell } = await redialSsh(
        session,
        connection,
        () => resolveSessionCredentials(connection, sessionId),
        options ?? {},
      );
      setSkipPick(set, sessionId, false);
      markSshConnected(set, sessionId, credentials?.username ?? session.connectedUsername);
      if (credentials) reportConnectionAudit(connection, "connection.started", credentials);
      afterSshConnected(connection, sessionId, freshShell);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (isSessionEnded(msg)) {
        // A reconnect the user asked for never makes the tab vanish.
        const askedByUser = !options?.restore && !options?.joinShared;
        if (options?.createIfGone || askedByUser) {
          await recreateGoneSession(set, get, session, connection, (id) => resolveSessionCredentials(connection, id), { ...options, askedByUser });
          return;
        }
        const { sessionEnded } = await import("@/services/crossDeviceSessions");
        sessionEnded(sessionId, "gone");
        return;
      }
      markSessionError(set, sessionId, err);
    }
  },

  reconnectAttempt: async (sessionId, options) => {
    const session = get().sessions.find((s) => s.id === sessionId);
    if (!session) return { ok: false };
    try {
      if (session.type === "serial") {
        if (!session.serialConfig) return { ok: false, errorMessage: i18n.t("common.error.serialPortConfigNotFound") };
        await openSerialPort(set, sessionId, session.serialConfig, findConnection(session.connectionId));
        return { ok: true };
      }
      if (session.type !== "ssh" && session.type !== "telnet" && !isPaneSessionType(session.type)) return { ok: false };
      const connection = findConnection(session.connectionId);
      if (!connection) return { ok: false, errorMessage: i18n.t("common.error.connectionConfigNotFound") };
      if (session.type === "telnet") {
        await dialTelnet(connection, sessionId, true);
        return { ok: true };
      }
      if (isPaneSessionType(session.type)) {
        await PANE_SESSIONS[session.type].closeForReconnect(sessionId);
        await PANE_SESSIONS[session.type].open(connection, sessionId, false);
        return { ok: true };
      }
      // A dropped tab's xterm buffer still holds its output: replaying history would duplicate it.
      try {
        const { credentials, freshShell } = await redialSsh(
          session,
          connection,
          () => resolveConnectionCredentials(connection),
          { ...options, joinShared: true },
        );
        setSkipPick(set, sessionId, false);
        patchSession(set, sessionId, { connectedUsername: credentials?.username ?? session.connectedUsername });
        afterSshConnected(connection, sessionId, freshShell);
        return { ok: true };
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (!isSessionEnded(msg)) throw err;
        return await recreateGoneSession(set, get, session, connection, () => resolveConnectionCredentials(connection), { ...options, joinShared: true, keepTrying: true });
      }
    } catch (err) {
      return {
        ok: false,
        errorMessage: describeError(err, i18n.t),
        errorCode: backendErrorCode(err) ?? undefined,
        errorParams: backendErrorParams(err),
        identityPick: identityPickIssueOf(err),
      };
    }
  },

  reconnectWithPassphrase: async (sessionId, passphrase, save) => {
    const session = get().sessions.find((s) => s.id === sessionId);
    if (!session || session.type !== "ssh") return;
    const connection = findConnection(session.connectionId);
    if (!connection) return;

    markSessionConnecting(set, sessionId);

    let credentials: ResolvedCredentials | undefined;
    let freshShell = false;
    try {
      await withSessionConnectLock(sessionId, async () => {
        await sshDisconnectForReconnect(sessionId);
        credentials = await resolveSessionCredentials(connection, sessionId);

        const target = save ? passphraseSecretKey(connection, credentials) : null;
        if (target) await storeSecret(target, passphrase).catch(reportUploadFailure("reconnectWithPassphrase"));

        const opts = await buildSshConnectOptions(connection, sessionId);
        await armLoginScripts(sessionId, connection, credentials);
        freshShell = !!(await sshConnectOpen({
          sessionId,
          host: connection.host,
          port: connection.port,
          username: credentials.username,
          password: credentials.password,
          privateKey: credentials.privateKey,
          passphrase,
          connectionId: connection.id,
          // Manual retry of a persistent tab creates a fresh multiplexer when the old one is gone.
          attachOnly: false,
          joinShared: false,
          ...opts,
        }));
      });
      setSkipPick(set, sessionId, false);
      markSshConnected(set, sessionId, credentials?.username);
      reportConnectionAudit(connection, "connection.started", credentials && { ...credentials, passphrase });
      afterSshConnected(connection, sessionId, freshShell);
    } catch (err) {
      markSessionError(set, sessionId, err);
    }
  },

  reconnectWithHostPatch: async (sessionId, patch) => {
    const session = get().sessions.find((s) => s.id === sessionId);
    const connection = session && connectionForSession(session);
    if (!connection) return;
    try {
      await patchConnection(connection, patch);
    } catch (err) {
      markSessionError(set, sessionId, err);
      return;
    }
    await get().reconnect(sessionId);
  },

  retryConnect: async (sessionId, override, save) => {
    const session = get().sessions.find((s) => s.id === sessionId);
    if (!session || session.type !== "ssh") return;
    const connection = findConnection(session.connectionId);
    if (!connection) return;
    setSkipPick(set, sessionId, false);

    // Carry overrides across the two-step prompt flow: a username entered first
    // must survive into the subsequent auth prompt.
    const prior = connectOverrides.get(sessionId) ?? {};
    const merged: ConnectRetryOverride = { ...prior };
    for (const [k, v] of Object.entries(override)) {
      if (v !== undefined) (merged as Record<string, unknown>)[k] = v;
    }
    merged.saveAs = override.saveAs;
    connectOverrides.set(sessionId, merged);

    markSessionConnecting(set, sessionId);

    let freshShell = false;
    try {
      await sshDisconnectForReconnect(sessionId);
      const resolved = await resolveOverrideAuth(connection, merged);
      const { username, password, privateKey, passphrase } = resolved;

      requireSshUsername(username);

      // A quick-connect host becomes a saved one only once the server has let us in.
      const materialize = save && !(merged.saveAs && merged.identityId) && ephemeralConnections.has(connection.id);
      if (save && merged.saveAs && merged.identityId) {
        await saveIdentityChoice(connection, merged.saveAs, merged.identityId).catch(notifyError);
      } else if (save && !materialize) {
        await persistConnectAuth(connection, merged).catch(() => {});
      }

      const opts = await buildSshConnectOptions(connection, sessionId);
      freshShell = await withSessionConnectLock(sessionId, async () => {
        await armLoginScripts(sessionId, connection, resolved);
        return !!(await sshConnectOpen({
          sessionId,
          host: connection.host,
          port: connection.port,
          username,
          password,
          privateKey,
          passphrase,
          connectionId: connection.id,
          // Manual retry of a persistent tab creates a fresh multiplexer when the old one is gone.
          attachOnly: false,
          joinShared: false,
          ...opts,
        }));
      });
      connectOverrides.delete(sessionId);
      const conn = materialize ? await adoptSavedConnection(set, sessionId, connection, merged) : connection;
      // The overrides map is session-scoped and just went away. For an unsaved
      // quick-connect host nothing else holds this auth, so hand it to the
      // connection-scoped memory cache: duplicate and reconnect resolve
      // credentials by connection id and would otherwise dial with none.
      if (ephemeralConnections.has(conn.id)) {
        setEphemeralCredentials(conn.id, { username, password, privateKey, passphrase });
      }
      markSshConnected(set, sessionId, username);
      useConnectionStore.getState().setLastUsed(conn.id).catch(() => {});
      reportConnectionAudit(conn, "connection.started", resolved);
      afterSshConnected(conn, sessionId, freshShell);
    } catch (err) {
      markSessionError(set, sessionId, err);
    }
  },

  removeSession: (sessionId) => {
    cancelLoginScripts(sessionId);
    cancelBackoff(sessionId);
    const state = get();
    const closing = state.sessions.find((s) => s.id === sessionId);
    const remaining = state.sessions.filter((s) => s.id !== sessionId);
    // Duplicates share a connectionId: only the last session may drop the ephemeral connection.
    if (closing && !remaining.some((s) => s.connectionId === closing.connectionId)) {
      dropEphemeralConnection(closing.connectionId);
    }
    connectOverrides.delete(sessionId);
    skipPickOnce.delete(sessionId);
    replacementShells.delete(sessionId);
    set({
      sessions: remaining,
      activeSessionId:
        state.activeSessionId === sessionId
          ? ([...remaining].reverse().find((s) => !ownerOfSession(s.id))?.id ?? null)
      : state.activeSessionId,
    });
    useLayoutStore.getState().removeSession(sessionId);
    useTerminalCwdStore.getState().clear(sessionId);
    usePanelSftpStore.getState().closeSession(sessionId);
  },
}));

// Every window sees all sessions, so lookups and "already open?" checks span windows; only the active tab is per window.
export const useSessionStore = scopedStore<SessionStore, typeof mainSessionStore>(mainSessionStore, (scope) => {
  const local = createStore<SessionStore>(() => ({
    ...mainSessionStore.getState(), activeSessionId: null,
    setActive: (id) => useTerminalWindows.getState().activate(scope.id, id),
  }));
  const sync = () => {
    const { sessions } = mainSessionStore.getState();
    const activeSessionId = useTerminalWindows.getState().windows.find((w) => w.id === scope.id)?.activeSessionId ?? null;
    const previous = local.getState();
    if (previous.sessions !== sessions || previous.activeSessionId !== activeSessionId) local.setState({ sessions, activeSessionId });
  };
  sync();
  scope.cleanup.add(mainSessionStore.subscribe(sync));
  scope.cleanup.add(useTerminalWindows.subscribe(sync));
  return local;
});

/**
 * The transport a session's bytes travel over, for callers holding only an id —
 * the multiplayer relay's guest-input path. An unknown id resolves to "ssh",
 * matching the transport default everywhere else.
 */
export function getSessionTransportType(sessionId: string): TerminalSession["type"] {
  return useSessionStore.getState().sessions.find((s) => s.id === sessionId)?.type ?? "ssh";
}

/** Text as input bytes in the session's terminal encoding; UTF-8 for an unknown id. */
export function encodeSessionText(sessionId: string, text: string): Uint8Array {
  return encodeTerminalInput(text, useSessionStore.getState().sessions.find((s) => s.id === sessionId)?.encoding);
}

onConnectionsRevoked((revoked) => {
  const closing = mainSessionStore.getState().sessions.filter(
    (s) => revoked.has(s.connectionId) && s.type !== "local" && s.type !== "multiplayer",
  );
  if (closing.length === 0) return;
  for (const s of closing) void useSessionStore.getState().disconnect(s.id, { detach: true });
  const hosts = [...new Set(closing.map((s) => s.connectionName))].join(", ");
  appToast("warning", i18n.t("common.toast.hostAccessRevoked", { hosts }), { duration: 10000 });
});

useSessionStore.subscribe((state, prev) => {
  if (state.sessions === prev.sessions) return;
  for (const s of prev.sessions) {
    if (state.sessions.some((x) => x.id === s.id)) continue;
    if (s.type === "web") void closeWebPane(s.id).catch(() => {});
    if (s.type === "editor") closePaneTabs(s.id);
    if (isPaneSessionType(s.type)) void PANE_SESSIONS[s.type].release(s.id);
  }
  // A pane with unsaved edits outlives its terminal until the user closes it; deferred so no set runs inside this one.
  for (const s of state.sessions) {
    if (s.type !== "editor" || state.sessions.some((x) => x.id === s.editorFor) || paneHasUnsavedEdits(s.id)) continue;
    queueMicrotask(() => mainSessionStore.getState().removeSession(s.id));
  }
});

useMobileNavStore.subscribe((state, prev) => {
  if (state.stack === prev.stack) return;
  for (const id of droppedScreenSessions(prev.stack, state.stack)) void useSessionStore.getState().disconnect(id);
});
