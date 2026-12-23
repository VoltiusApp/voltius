import { isMissingUsernameError, isNoAuthError, isPassphraseError } from "@/components/terminal/connection-overlay/utils";
import { createWakeableSleeps } from "@/lib/wakeableSleep";
import type { BackendErrorCode } from "@/services/backendErrors";
import type { IdentityPickIssue } from "@/services/credentialPlan";
import type { TerminalSession } from "@/types";

/** Failures retrying cannot fix. Wrong credentials stay wrong, and retrying them
 * only gets the host banned by fail2ban/sshguard. */
const FINAL_CODES: ReadonlySet<BackendErrorCode> = new Set<BackendErrorCode>([
  "vault-unreadable",
  "vault-locked",
  "ssh-key-rejected",
  "ssh-key-certificate-mismatch",
  "ssh-key-certificate-expired",
  "ssh-key-certificate-rejected",
  "ssh-security-key-unsupported",
  "ssh-agent-unavailable",
  "ssh-agent-empty",
  "ssh-agent-key-missing",
  "ssh-agent-key-rejected",
  "ssh-agent-too-many-keys",
  "ssh-agent-refused",
  "ssh-password-rejected",
  "ssh-password-expired",
  "ssh-prompt-unanswerable",
  "ssh-prompt-cancelled",
  "ssh-no-usable-auth-method",
  "ssh-tailscale-check-denied",
  "ssh-tailscale-check-timeout",
  "ssh-tailscale-check-required",
  "ssh-netbird-sso-required",
  "ssh-netbird-settings-invalid",
  "ssh-netbird-endpoint-origin",
  "ssh-netbird-device-flow-declined",
  "ssh-netbird-expired",
  "ssh-netbird-denied",
  "ssh-netbird-rejected",
  "ssh-netbird-pin-mismatch",
  "ssh-host-certificate-required",
  "ssh-host-certificate-expired",
  "ssh-host-certificate-wrong-host",
  "ssh-host-certificate-invalid",
  "device-file-access-off",
  "device-access-denied",
  "device-approval-timed-out",
  "device-access-expired",
  "device-forgotten",
  "knock-via-proxy-command",
  "proxy-command-not-trusted",
  "proxy-command-unsupported",
  "proxy-command-empty",
  "proxy-command-hidden-characters",
  "proxy-command-token",
  "proxy-command-no-user",
  "proxy-command-name",
  "proxy-command-start-failed",
  "proxy-command-quit-early",
  "proxy-command-with-jump-hosts",
  "desktop-sign-in-refused",
  "desktop-gateway-sign-in-refused",
  "desktop-gateway-not-allowed",
  "desktop-maybe-gateway",
]);

/**
 * A failure retrying cannot fix: the user must supply something, the credentials
 * were refused, or the vault cannot be read. Matched on the code where there is
 * one — a coded failure's message is translated.
 */
export function stopsRetrying(msg?: string, code?: BackendErrorCode): boolean {
  if (code && FINAL_CODES.has(code)) return true;
  return isPassphraseError(msg) || isNoAuthError(msg) || isMissingUsernameError(msg) || isHostKeyRejected(msg) || isAuthRejected(msg);
}

// Still matched as text for failures that arrive uncoded, e.g. wrapped by a jump host.
function isAuthRejected(msg?: string): boolean {
  return !!msg && /authentication rejected|FIDO2 security key|No usable authentication method|can't be answered automatically|requires a new password|FTP login failed/.test(msg);
}

// Retrying would re-open the host-key prompt the user just turned down, or, where
// there is no prompt (standalone SFTP), meet the same changed key again.
function isHostKeyRejected(msg?: string): boolean {
  return !!msg && (msg.includes("Connection aborted by user.") || msg.includes("Host key changed for"));
}

export function isSessionEnded(msg?: string): boolean {
  return !!msg?.includes("SESSION_ENDED");
}

export const FAST_DELAYS_MS: readonly number[] = (() => {
  const delays = [1500, 3000, 5000, 8000];
  let total = delays.reduce((a, b) => a + b, 0);
  while (total < 180_000) {
    delays.push(10_000);
    total += 10_000;
  }
  return delays;
})();

export const SLOW_RETRY_MS = 30_000;

/** A tab that never connected gets these attempts when the network returns, then shows its error again. */
export const CATCH_UP_DELAYS_MS: readonly number[] = [300, 2000, 5000];

export function retryDelay(step: number): number {
  return FAST_DELAYS_MS[step] ?? SLOW_RETRY_MS;
}

/** How long a connection must hold before its next drop starts the schedule from the top. */
export const STABLE_CONNECTION_MS = 30_000;

/** Wait before auto-retry number `attempt` of a failed connect, or null when no retry can fix it. */
export function connectRetryDelay(attempt: number, msg?: string, code?: BackendErrorCode): number | null {
  return stopsRetrying(msg, code) ? null : retryDelay(attempt);
}

export type SessionStatus = "connected" | "connecting" | "disconnected" | "error" | undefined;

export type ReconnectWait = NonNullable<TerminalSession["reconnectWait"]>;

export interface StrandableSession {
  type: string;
  status: SessionStatus;
  everConnected?: boolean;
  errorMessage?: string;
  errorCode?: BackendErrorCode;
  identityPick?: IdentityPickIssue;
}

/** Session types that dial over the network, so going offline pauses their retries. */
export const NETWORK_SESSION_TYPES: ReadonlySet<string> = new Set(["ssh", "desktop", "telnet"]);

const RECONNECTING_SESSION_TYPES: ReadonlySet<string> = new Set([...NETWORK_SESSION_TYPES, "serial"]);

/** An ssh tab showing a failure the network returning can fix. Desktop tabs show ended sessions as errors too. */
export function strandedByNetwork(s: StrandableSession): boolean {
  return (
    s.type === "ssh" &&
    s.status === "error" &&
    !s.identityPick &&
    !isSessionEnded(s.errorMessage) &&
    !stopsRetrying(s.errorMessage, s.errorCode)
  );
}

export interface ReconnectAttemptResult {
  ok: boolean;
  errorMessage?: string;
  errorCode?: BackendErrorCode;
  errorParams?: Record<string, string>;
  identityPick?: IdentityPickIssue;
}

export interface BackoffStore {
  status(sessionId: string): SessionStatus;
  exists(sessionId: string): boolean;
  /** Steady "reconnecting" state held for the whole loop. Maps to 'connecting'
   * so the overlay shows the normal connection steps (TCP step spinning). */
  markReconnecting(sessionId: string): void;
  markConnected(sessionId: string): void;
  markError(sessionId: string, message: string, code?: BackendErrorCode, identityPick?: IdentityPickIssue, params?: Record<string, string>): void;
  setWait(sessionId: string, wait: ReconnectWait | undefined): void;
  online(sessionId: string): boolean;
  /** Silent connect attempt: mutates no visible status, returns the outcome. */
  attempt(sessionId: string): Promise<ReconnectAttemptResult>;
  /** The multiplexer session is gone on the host (attach-only probe failed):
   * tear the session down — retrying can never succeed. */
  sessionEnded(sessionId: string): void;
}

/** Per-session generation counter: a newer loop supersedes any older one. */
const generations = new Map<string, number>();

/** Cancel any live backoff loop for sessionId so it bails at its next check. */
export function cancelBackoff(sessionId: string): void {
  generations.set(sessionId, (generations.get(sessionId) ?? 0) + 1);
  wakeBackoff(sessionId);
}

const sleeps = createWakeableSleeps();

/** Cut the current wait of sessionId's loop short and restart its schedule. */
export function wakeBackoff(sessionId: string): boolean {
  return sleeps.wake(sessionId);
}

export function sleepingBackoffs(): string[] {
  return sleeps.sleeping();
}

/** Reconnect a dropped session while holding a single steady "reconnecting"
 * state. Per-attempt failures are silent; it never gives up on a transient
 * failure, and holds off while store.online says the link is down.
 * Terminal outcomes: success → connected, interactive-auth needed → error.
 * With `catchUp`, only those attempts are made and the last failure is shown. */
export async function runBackoff(
  sessionId: string,
  store: BackoffStore,
  catchUp?: readonly number[],
): Promise<boolean> {
  const delay = (step: number) => (catchUp ? catchUp[step] : retryDelay(step));
  const gen = (generations.get(sessionId) ?? 0) + 1;
  generations.set(sessionId, gen);
  const superseded = () => generations.get(sessionId) !== gen;

  store.markReconnecting(sessionId);
  store.setWait(sessionId, undefined);

  let step = 0;
  for (;;) {
    const woken = await sleeps.sleep(sessionId, delay(step));
    if (superseded()) return false;
    if (!store.exists(sessionId)) return false;
    // Recovered through another path (e.g. a manual retry) — nothing to do.
    if (store.status(sessionId) === "connected") return true;
    if (woken) step = 0;
    if (!store.online(sessionId)) {
      store.setWait(sessionId, "offline");
      step = 0;
      continue;
    }

    const { ok, errorMessage, errorCode, errorParams, identityPick } = await store.attempt(sessionId);
    if (superseded()) return false;
    if (!store.exists(sessionId)) return false;
    if (ok) {
      store.markConnected(sessionId);
      return true;
    }
    // The session no longer exists on the host: terminal, tear down.
    if (isSessionEnded(errorMessage)) {
      store.sessionEnded(sessionId);
      return false;
    }
    // Nothing a retry can fix. The code must travel with the message, or the overlay
    // falls back to the generic panel.
    if (identityPick || stopsRetrying(errorMessage, errorCode)) {
      store.markError(sessionId, errorMessage ?? "Authentication required", errorCode, identityPick, errorParams);
      return false;
    }
    // Transient failure (host unreachable, refused): stay reconnecting, retry.
    step++;
    if (catchUp && step >= catchUp.length) {
      store.markError(sessionId, errorMessage ?? "", errorCode, undefined, errorParams);
      return false;
    }
    store.setWait(sessionId, !catchUp && retryDelay(step) === SLOW_RETRY_MS ? "slow" : undefined);
  }
}

/** Route a session whose channel just closed.
 *
 * ssh/serial/desktop: start the reconnect backoff, but ONLY when the session was still
 * 'connected'. A close arriving while we're already reconnecting — a duplicate
 * event, or the intentional disconnect performed inside an attempt — is ignored
 * so the steady overlay never flickers and no second loop spawns. The loop owns
 * the 'reconnecting' (connecting) state, so we don't set it here.
 *
 * `remoteExit` means the backend saw the shell end on purpose (the user typed
 * `exit`), not a dropped link, so reconnecting would resurrect it (#180). For a
 * persistent session it has already checked that the multiplexer session is gone.
 *
 * Auto-reconnect turned off (serial devices that must release the port, #192):
 * the drop just marks the session disconnected, leaving the port free and the
 * reopen button armed.
 *
 * local: just mark disconnected (no reconnect). */
export function handleSessionClosed(
  sessionType: string,
  sessionId: string,
  deps: {
    status: (id: string) => SessionStatus;
    autoReconnect: (id: string) => boolean;
    markDisconnected: (id: string) => void;
    reconnectWithBackoff: (id: string) => void;
    endSession: (id: string) => void;
  },
  remoteExit = false,
): void {
  if (!RECONNECTING_SESSION_TYPES.has(sessionType)) {
    if (sessionType === "local" && remoteExit) deps.endSession(sessionId);
    else deps.markDisconnected(sessionId);
    return;
  }
  if (deps.status(sessionId) !== "connected") return;
  if (!deps.autoReconnect(sessionId)) {
    deps.markDisconnected(sessionId);
    return;
  }
  if (remoteExit) {
    deps.endSession(sessionId);
    return;
  }
  deps.reconnectWithBackoff(sessionId);
}
