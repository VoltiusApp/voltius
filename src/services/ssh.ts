import { DEFAULT_DETECTED_PORTS, type DetectedPortsMode, type PortRange } from "@/utils/detectedPorts";
import type { ContainerTarget, NetbirdChallenge, NetbirdSettings, TailscaleAuth } from "@/types";
import { Channel, invoke } from "@/lib/invoke";
import { listen, UnlistenFn } from "@tauri-apps/api/event";
import { withAuthPrompts } from "@/services/authPrompt";
import type { ProxySpec } from "@/services/proxy";
import { onTerminalClosed, onTerminalOutput } from "@/services/terminalOutput";
import type { KnockSpec } from "@/services/portKnock";
import { currentTerminalColors, type TerminalColors } from "@/utils/terminalColors";

export interface JumpHostConnect {
  host: string;
  port: number;
  username: string;
  password?: string;
  privateKey?: string;
  passphrase?: string;
  authTimeoutSecs?: number;
}

export async function sshConnect(params: {
  sessionId: string;
  host: string;
  port: number;
  username: string;
  password?: string;
  privateKey?: string;
  passphrase?: string;
  connectionId?: string;
  jumpHosts?: JumpHostConnect[];
  envVars?: [string, string][];
  agentForwarding?: boolean;
  legacyAlgorithms?: boolean;
  authTimeoutSecs?: number;
  preCommand?: string;
  /** The backend probes whether a persistent session already exists only when login scripts need it. */
  needFreshShell?: boolean;
  detectedPorts?: DetectedPortsMode;
  forwardPorts?: PortRange[];
  shellIntegration?: boolean;
  keepaliveIntervalSecs: number;
  keepaliveMax: number;
  persist?: boolean;
  detachedTtlSecs?: number | null;
  restore?: boolean;
  /** Re-attach/join an existing multiplexer session; never creates one.
   * Rejects with SESSION_ENDED when the session is gone on the host. */
  attachOnly?: boolean;
  cols?: number;
  rows?: number;
  /** Directory the shell starts in. First connect only — a reconnect must not
   * move a session the user has since navigated elsewhere. */
  initialCwd?: string;
  /** Line a new shell prints before its first prompt. */
  startNotice?: string;
  proxy?: ProxySpec | null;
  knock?: KnockSpec | null;
  onVerification?: (state?: TailscaleAuth) => void;
  netbird?: NetbirdSettings;
  onNetbirdChallenge?: (challenge?: NetbirdChallenge) => void;
  /** Open this container's shell instead of the login shell. */
  container?: ContainerTarget;
  /** Open the shell on a connection another tab of this host already holds, when there is one. */
  shareConnection?: boolean;
  /** False dials a new connection even when another tab's connection could be shared. */
  joinShared?: boolean;
}): Promise<boolean> {
  const { onVerification, netbird, onNetbirdChallenge } = params;
  const channel = onVerification ? new Channel<TailscaleAuth | { state: "idle" }>((msg) => onVerification(msg.state === "idle" ? undefined : msg)) : null;
  const challenges = netbird && onNetbirdChallenge
    ? new Channel<NetbirdChallenge | null>((challenge) => onNetbirdChallenge(challenge ?? undefined))
    : null;
  const connection = async () => {
    if (!params.connectionId) return undefined;
    const { useConnectionStore } = await import("@/stores/connectionStore");
    return useConnectionStore.getState().connections.find((c) => c.id === params.connectionId);
  };
  return withAuthPrompts("ssh-auth-prompt", params.sessionId, connection, () => invoke<boolean>("ssh_connect", {
    onVerification: channel,
    netbird: challenges ? netbird : null,
    onNetbirdChallenge: challenges,
    sessionId: params.sessionId,
    host: params.host,
    port: params.port,
    username: params.username,
    password: params.password ?? null,
    privateKey: params.privateKey ?? null,
    passphrase: params.passphrase ?? null,
    connectionId: params.connectionId ?? null,
    jumpHosts: params.jumpHosts && params.jumpHosts.length > 0 ? params.jumpHosts : null,
    envVars: params.envVars && params.envVars.length > 0 ? params.envVars : null,
    agentForwarding: params.agentForwarding ?? false,
    legacyAlgorithms: params.legacyAlgorithms ?? false,
    authTimeoutSecs: params.authTimeoutSecs ?? null,
    preCommand: params.preCommand ?? null,
    needFreshShell: params.needFreshShell ?? false,
    detectedPorts: params.detectedPorts ?? DEFAULT_DETECTED_PORTS,
    forwardPorts: params.forwardPorts ?? [],
    shellIntegration: params.shellIntegration ?? null,
    keepaliveIntervalSecs: params.keepaliveIntervalSecs,
    keepaliveMax: params.keepaliveMax,
    persist: params.persist ?? null,
    detachedTtlSecs: params.detachedTtlSecs ?? null,
    restore: params.restore ?? null,
    attachOnly: params.attachOnly ?? null,
    cols: params.cols ?? null,
    rows: params.rows ?? null,
    initialCwd: params.initialCwd ?? null,
    startNotice: params.startNotice ?? null,
    proxy: params.proxy ?? null,
    knock: params.knock ?? null,
    terminalColors: currentTerminalColors(),
    container: params.container ?? null,
    shareConnection: params.shareConnection ?? false,
    joinShared: params.joinShared ?? true,
  })).finally(() => {
    for (const c of [channel, challenges]) if (c) c.onmessage = () => {};
    onVerification?.();
    onNetbirdChallenge?.();
  });
}

/** Resolves to whether the persistent multiplexer session was confirmed
 * killed on the host (shared sessions: kill happens only when no other
 * client/device uses it; `attached` = our own channel is still attached). */
export async function sshDisconnect(
  sessionId: string,
  postCommand?: string,
  killPersistent?: boolean,
  attached?: boolean,
  reconnecting?: boolean,
): Promise<boolean> {
  return invoke("ssh_disconnect", {
    sessionId,
    postCommand: postCommand ?? null,
    killPersistent: killPersistent ?? null,
    attached: attached ?? null,
    reconnecting: reconnecting ?? null,
  });
}

/** Drop the SSH connection as the first half of a reconnect under the same
 * session id. Keeps the session's port forwards up: they are re-armed by the
 * matching `sshConnect`, so ad-hoc tunnels survive the round trip. */
export async function sshDisconnectForReconnect(sessionId: string): Promise<void> {
  await sshDisconnect(sessionId, undefined, undefined, undefined, true).catch(() => {});
}

export async function sshSendInput(sessionId: string, data: Uint8Array): Promise<void> {
  return invoke("ssh_send_input", { sessionId, data: Array.from(data) });
}

export async function sshResize(sessionId: string, cols: number, rows: number): Promise<void> {
  return invoke("ssh_resize", { sessionId, cols, rows });
}

export async function sshDetectDistro(sessionId: string): Promise<string> {
  return invoke("ssh_detect_distro", { sessionId });
}

export interface SystemInfo {
  pretty_name: string;
  version_id: string;
  kernel: string;
  arch: string;
}

export async function sshGetSystemInfo(sessionId: string): Promise<SystemInfo> {
  return invoke("ssh_get_system_info", { sessionId });
}

export interface SshExecResult {
  stdout: string;
  stderr: string;
  /** null when the channel closed without ever reporting an exit status — treat as a failure, not as 0. */
  exit_code: number | null;
}

/** A host reached by a one-shot connection (no PTY, no jump hosts). */
export interface OneShotTarget {
  host: string;
  port: number;
  username: string;
  password?: string;
  privateKey?: string;
  passphrase?: string;
  legacyAlgorithms?: boolean;
  authTimeoutSecs?: number;
  proxy?: ProxySpec | null;
  knock?: KnockSpec | null;
}

function oneShotTarget(t: OneShotTarget) {
  return {
    host: t.host,
    port: t.port,
    username: t.username,
    password: t.password ?? null,
    privateKey: t.privateKey ?? null,
    passphrase: t.passphrase ?? null,
    legacyAlgorithms: t.legacyAlgorithms ?? false,
    authTimeoutSecs: t.authTimeoutSecs ?? null,
    proxy: t.proxy ?? null,
    knock: t.knock ?? null,
  };
}

export async function sshExecCommand(params: OneShotTarget & { command: string }): Promise<SshExecResult> {
  return invoke("ssh_exec_command", { target: oneShotTarget(params), command: params.command });
}

export async function sshKillPersistent(params: OneShotTarget & { sessionId: string }): Promise<boolean> {
  return invoke("ssh_kill_persistent", { target: oneShotTarget(params), sessionId: params.sessionId });
}

export async function sshDetectDistroDirect(target: OneShotTarget): Promise<string> {
  return invoke("ssh_detect_distro_direct", { target: oneShotTarget(target) });
}

export async function onSshOutput(
  sessionId: string,
  callback: (data: Uint8Array) => void,
): Promise<UnlistenFn> {
  return onTerminalOutput(sessionId, false, callback);
}

/** `remoteExit` is true when the session ended on the host (the shell exited, and
 * for a persistent session its multiplexer session is gone) — not a drop or detach. */
export async function onSshClosed(
  sessionId: string,
  callback: (remoteExit: boolean) => void,
): Promise<UnlistenFn> {
  return onTerminalClosed(sessionId, false, callback);
}

export async function sshSetOutputPaused(sessionId: string, paused: boolean): Promise<void> {
  return invoke("ssh_set_output_paused", { sessionId, paused });
}

export async function sshSetTerminalColors(sessionId: string, colors: TerminalColors): Promise<void> {
  return invoke("ssh_set_terminal_colors", { sessionId, colors });
}

export interface MuxModeEvent {
  control: boolean;
  tmux: string;
  fallback: string | null;
}

export async function onSshMuxMode(
  sessionId: string,
  callback: (mode: MuxModeEvent) => void,
): Promise<UnlistenFn> {
  return listen<MuxModeEvent>(`ssh-mux-mode-${sessionId}`, (event) => {
    callback(event.payload);
  });
}

// Backend-polled cwd for persistent sessions, where the tmux/screen multiplexer
// swallows the shell's OSC 7 so the terminal's own OSC 7 handler never sees it.
export async function onSshCwd(
  sessionId: string,
  callback: (cwd: string) => void,
): Promise<UnlistenFn> {
  return listen<string>(`ssh-cwd-${sessionId}`, (event) => {
    callback(event.payload);
  });
}
