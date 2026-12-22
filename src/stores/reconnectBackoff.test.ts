import {
  CATCH_UP_DELAYS_MS,
  FAST_DELAYS_MS,
  SLOW_RETRY_MS,
  cancelBackoff,
  handleSessionClosed,
  retryDelay,
  stopsRetrying,
  runBackoff,
  strandedByNetwork,
  wakeBackoff,
  type BackoffStore,
  type ReconnectWait,
  type SessionStatus,
} from "./reconnectBackoffCore.ts";
import type { BackendErrorCode } from "@/services/backendErrors";
import { test, vi } from "vitest";

test("reconnectBackoff", async () => {
function assertEqual<T>(actual: T, expected: T, msg: string): void {
  if (JSON.stringify(actual) !== JSON.stringify(expected)) {
    console.error(`FAIL ${msg}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
    throw new Error(msg);
  }
}

// --- schedule (pure) ---
const delays = FAST_DELAYS_MS;
assertEqual(delays.slice(0, 4), [1500, 3000, 5000, 8000], "fast initial backoff steps");
assertEqual(delays.every((d) => d <= 10000), true, "no single fast delay exceeds 10s");
const total = delays.reduce((a, b) => a + b, 0);
assertEqual(total >= 180000, true, "fast phase spans at least ~3 minutes");
assertEqual(retryDelay(delays.length), SLOW_RETRY_MS, "past the fast phase, retries slow down instead of stopping");
assertEqual(retryDelay(delays.length + 500), SLOW_RETRY_MS, "the slow phase has no end");

// --- loop behavior via injected store ---
// Fire timers immediately so the schedule runs without real waits.
const realSetTimeout = globalThis.setTimeout;
// @ts-expect-error test stub
globalThis.setTimeout = (fn: () => void) => { fn(); return 0 as unknown as ReturnType<typeof setTimeout>; };

type Attempt = () => Promise<{ ok: boolean; errorMessage?: string; errorCode?: BackendErrorCode }>;

function makeStore(opts: {
  status: () => SessionStatus;
  exists?: () => boolean;
  online?: () => boolean;
  attempt?: Attempt;
}): BackoffStore & { attempts: number; reconnecting: number; connected: number; errors: string[]; codes: (BackendErrorCode | undefined)[]; ended: string[]; waits: (ReconnectWait | undefined)[] } {
  const userAttempt = opts.attempt;
  const s = {
    attempts: 0,
    reconnecting: 0,
    connected: 0,
    errors: [] as string[],
    codes: [] as (BackendErrorCode | undefined)[],
    ended: [] as string[],
    waits: [] as (ReconnectWait | undefined)[],
    status: opts.status,
    online: () => (opts.online ? opts.online() : true),
    setWait: (_id: string, wait: ReconnectWait | undefined) => { s.waits.push(wait); },
    exists: () => (opts.exists ? opts.exists() : true),
    markReconnecting: () => { s.reconnecting++; },
    markConnected: () => { s.connected++; },
    markError: (_id: string, msg: string, code?: BackendErrorCode) => { s.errors.push(msg); s.codes.push(code); },
    attempt: async () => {
      s.attempts++;
      return userAttempt ? userAttempt() : { ok: false };
    },
    sessionEnded: (id: string) => { s.ended.push(id); },
  };
  return s;
}

await (async () => {
  // Recovered elsewhere (e.g. manual retry) before the first wake.
  const store = makeStore({ status: () => "connected" });
  const ok = await runBackoff("s-connected", store);
  assertEqual(ok, true, "returns true when already connected");
  assertEqual(store.attempts, 0, "does not attempt when already connected");
})();

await (async () => {
  const store = makeStore({ status: () => undefined, exists: () => false });
  const ok = await runBackoff("s-gone", store);
  assertEqual(ok, false, "bails false when session is gone");
  assertEqual(store.attempts, 0, "does not attempt when session gone");
})();

await (async () => {
  const store = makeStore({ status: () => "disconnected", attempt: async () => ({ ok: true }) });
  const ok = await runBackoff("s-ok", store);
  assertEqual(ok, true, "returns true once an attempt succeeds");
  assertEqual(store.reconnecting, 1, "marks reconnecting once at the start");
  assertEqual(store.connected, 1, "marks connected on success");
  assertEqual(store.attempts, 1, "stops attempting after success");
})();

await (async () => {
  // Transient failures must stay calm: keep retrying, surface no error.
  let n = 0;
  const store = makeStore({
    status: () => "disconnected",
    attempt: async () => (++n >= 3 ? { ok: true } : { ok: false, errorMessage: "host unreachable" }),
  });
  const ok = await runBackoff("s-transient", store);
  assertEqual(ok, true, "recovers after transient failures");
  assertEqual(store.attempts, 3, "retries through transient failures");
  assertEqual(store.errors, [], "never surfaces a transient error to the overlay");
})();

await (async () => {
  const store = makeStore({
    status: () => "disconnected",
    attempt: async () => ({ ok: false, errorMessage: "The key is encrypted" }),
  });
  const ok = await runBackoff("s-passphrase", store);
  assertEqual(ok, false, "stops on interactive passphrase error");
  assertEqual(store.attempts, 1, "attempts exactly once before bailing on passphrase error");
  assertEqual(store.errors, ["The key is encrypted"], "surfaces the interactive error so the prompt renders");
})();

await (async () => {
  // An unreadable vault will not heal on a timer, and each attempt re-runs the decrypt.
  const store = makeStore({
    status: () => "disconnected",
    attempt: async () => ({ ok: false, errorMessage: "Coffre illisible", errorCode: "vault-unreadable" }),
  });
  const ok = await runBackoff("s-vault", store);
  assertEqual(ok, false, "stops when the vault cannot be read");
  assertEqual(store.attempts, 1, "attempts exactly once before bailing on a vault error");
  assertEqual(store.errors, ["Coffre illisible"], "surfaces the vault error so its panel renders");
  // Dropping the code sent the reconnect path to the generic panel.
  assertEqual(store.codes, ["vault-unreadable"], "carries the code, not just the message");
})();

await (async () => {
  // The multiplexer session is gone on the host: terminal, tear down, no retry.
  const store = makeStore({
    status: () => "disconnected",
    attempt: async () => ({ ok: false, errorMessage: "SESSION_ENDED" }),
  });
  const ok = await runBackoff("s-ended", store);
  assertEqual(ok, false, "stops when the session ended on the host");
  assertEqual(store.attempts, 1, "attempts exactly once before tearing down");
  assertEqual(store.ended, ["s-ended"], "tears the session down");
  assertEqual(store.errors, [], "no error overlay for an ended session");
})();

await (async () => {
  // A long outage must never strand the tab on an error.
  const failures = delays.length + 20;
  const store = makeStore({
    status: () => "disconnected",
    attempt: async () => (store.attempts > failures ? { ok: true } : { ok: false, errorMessage: "Network is unreachable" }),
  });
  const ok = await runBackoff("s-long-outage", store);
  assertEqual(ok, true, "keeps retrying past the fast phase and recovers");
  assertEqual(store.attempts, failures + 1, "never stops on a transient failure");
  assertEqual(store.errors, [], "never surfaces an error for a transient failure");
  assertEqual(store.waits.includes("slow"), true, "tells the overlay once it has slowed down");
  assertEqual(store.waits.indexOf("slow"), delays.length, "slows down only after the fast phase");
})();

await (async () => {
  let checks = 0;
  const store = makeStore({
    status: () => "disconnected",
    online: () => ++checks > 3,
    attempt: async () => ({ ok: true }),
  });
  const ok = await runBackoff("s-offline", store);
  assertEqual(ok, true, "reconnects once the network is back");
  assertEqual(store.attempts, 1, "makes no attempt while offline");
  assertEqual(store.waits, [undefined, "offline", "offline", "offline"], "tells the overlay it is waiting for the network");
})();

await (async () => {
  // Newer loop supersedes the older one; older bails on its next wake.
  const store = makeStore({ status: () => "disconnected" });
  const older = runBackoff("s-dup", store);
  const newer = await runBackoff("s-dup", makeStore({ status: () => "connected" }));
  assertEqual(newer, true, "newer loop runs to completion");
  const olderResult = await older;
  assertEqual(olderResult, false, "older loop bails after being superseded");
})();

await (async () => {
  const store = makeStore({ status: () => "disconnected" });
  const loop = runBackoff("s-cancel", store);
  cancelBackoff("s-cancel");
  const ok = await loop;
  assertEqual(ok, false, "cancelBackoff stops a mid-schedule loop");
  assertEqual(store.attempts, 0, "cancelled loop performs no attempts");
})();

await (async () => {
  // A tab that never connected may be a typo: a few attempts, then its error again.
  let n = 0;
  const store = makeStore({
    status: () => "error",
    attempt: async () => ({ ok: false, errorMessage: `unreachable ${++n}` }),
  });
  const ok = await runBackoff("s-catch-up", store, CATCH_UP_DELAYS_MS);
  assertEqual(ok, false, "a catch-up gives up");
  assertEqual(store.attempts, CATCH_UP_DELAYS_MS.length, "a catch-up makes only its scheduled attempts");
  assertEqual(store.errors, [`unreachable ${CATCH_UP_DELAYS_MS.length}`], "the latest failure is shown again");
  assertEqual(store.waits.includes("slow"), false, "a catch-up never claims to be retrying slowly");
})();

await (async () => {
  let n = 0;
  const store = makeStore({
    status: () => "error",
    attempt: async () => (++n >= 2 ? { ok: true } : { ok: false, errorMessage: "DHCP not done" }),
  });
  assertEqual(await runBackoff("s-catch-up-ok", store, CATCH_UP_DELAYS_MS), true, "a catch-up connects once the network settles");
})();

await (async () => {
  const store = makeStore({
    status: () => "disconnected",
    attempt: async () => ({ ok: false, errorMessage: "Connection aborted by user." }),
  });
  assertEqual(await runBackoff("s-host-key", store), false, "stops after the user refuses a changed host key");
  assertEqual(store.attempts, 1, "does not re-open the host-key prompt on every retry");
})();

for (const errorMessage of [
  "Password authentication rejected — check the username and password.",
  "Jump host failed: The key is a FIDO2 security key (such as a YubiKey), which Voltius can't sign in with yet.",
  "The server requires a new password — sign in once from a terminal and change it there.",
]) {
  const store = makeStore({
    status: () => "disconnected",
    attempt: async () => ({ ok: false, errorMessage }),
  });
  assertEqual(await runBackoff("s-auth-rejected", store), false, `stops on: ${errorMessage}`);
  assertEqual(store.attempts, 1, `not retried into a fail2ban ban: ${errorMessage}`);
}

await (async () => {
  // Coded, the message is the translation: only the code can say "rejected".
  const store = makeStore({
    status: () => "disconnected",
    attempt: async () => ({ ok: false, errorMessage: "Authentification par mot de passe refusée", errorCode: "ssh-password-rejected" }),
  });
  assertEqual(await runBackoff("s-auth-rejected-fr", store), false, "stops on a coded rejection in any language");
  assertEqual(store.attempts, 1, "a coded rejection is not retried either");
})();

globalThis.setTimeout = realSetTimeout;

await (async () => {
  vi.useFakeTimers();
  try {
    let fail = true;
    const store = makeStore({ status: () => "disconnected", attempt: async () => (fail ? { ok: false } : { ok: true }) });
    const loop = runBackoff("s-wake", store);
    for (const d of delays) await vi.advanceTimersByTimeAsync(d);
    const before = store.attempts;
    assertEqual(before, delays.length, "fast phase ran");
    await vi.advanceTimersByTimeAsync(1000);
    assertEqual(store.attempts, before, "slow phase is waiting");
    fail = false;
    assertEqual(wakeBackoff("s-wake"), true, "wake reaches the sleeping loop");
    assertEqual(await loop, true, "woken loop attempts immediately and reconnects");
    assertEqual(store.attempts, before + 1, "one attempt on wake, without waiting out the slow delay");
    assertEqual(wakeBackoff("s-wake"), false, "nothing left to wake once connected");
  } finally {
    vi.useRealTimers();
  }
})();

await (async () => {
  vi.useFakeTimers();
  try {
    const store = makeStore({ status: () => "disconnected", attempt: async () => ({ ok: false }) });
    const loop = runBackoff("s-wake-reset", store);
    await vi.advanceTimersByTimeAsync(1500);
    await vi.advanceTimersByTimeAsync(3000);
    assertEqual(store.attempts, 2, "two fast attempts");
    wakeBackoff("s-wake-reset");
    await vi.advanceTimersByTimeAsync(0);
    assertEqual(store.attempts, 3, "wake attempts at once");
    await vi.advanceTimersByTimeAsync(3000);
    assertEqual(store.attempts, 4, "wake restarts the schedule: 3s next, not the 5s it had reached");
    cancelBackoff("s-wake-reset");
    assertEqual(await loop, false, "cancel wakes the loop so it exits without waiting out its delay");
  } finally {
    vi.useRealTimers();
  }
})();

// --- strandedByNetwork: which errored tabs the network coming back should revive ---
(() => {
  const base = { type: "ssh", status: "error" as SessionStatus, everConnected: true, errorMessage: "Network is unreachable" };
  assertEqual(strandedByNetwork(base), true, "a restored ssh tab that failed offline is revived");
  assertEqual(strandedByNetwork({ ...base, everConnected: false }), true, "a tab whose first connect failed offline is revived too");
  assertEqual(strandedByNetwork({ ...base, errorMessage: "Connection aborted by user." }), false, "a refused host key is not asked again");
  assertEqual(strandedByNetwork({ ...base, status: "connecting" }), false, "a live loop is not restarted");
  assertEqual(strandedByNetwork({ ...base, type: "serial" }), false, "serial does not depend on the network");
  assertEqual(strandedByNetwork({ ...base, errorMessage: "The key is encrypted" }), false, "a passphrase prompt is not dismissed");
  assertEqual(strandedByNetwork({ ...base, errorCode: "vault-unreadable" }), false, "a vault error is not retried");
  assertEqual(strandedByNetwork({ ...base, errorCode: "host-unreachable" }), true, "a coded network failure is revived");
  assertEqual(strandedByNetwork({ ...base, errorMessage: "SESSION_ENDED" }), false, "an ended session is not resurrected");
})();

// --- handleSessionClosed: start reconnect only on an unexpected close ---
(() => {
  const calls: string[] = [];
  const deps = (status: SessionStatus, autoReconnect = true) => ({
    status: () => status,
    autoReconnect: () => autoReconnect,
    markDisconnected: () => calls.push("disconnect"),
    reconnectWithBackoff: () => calls.push("backoff"),
    endSession: () => calls.push("end"),
  });

  calls.length = 0;
  handleSessionClosed("ssh", "s1", deps("connected"));
  assertEqual(calls, ["backoff"], "ssh close on a connected session starts reconnect");

  calls.length = 0;
  handleSessionClosed("serial", "s1", deps("connected"));
  assertEqual(calls, ["backoff"], "serial close on a connected session starts reconnect");

  calls.length = 0;
  handleSessionClosed("ssh", "s1", deps("disconnected"));
  assertEqual(calls, [], "close while already reconnecting is ignored (no second loop)");

  calls.length = 0;
  handleSessionClosed("ssh", "s1", deps("connecting"));
  assertEqual(calls, [], "close mid-connect is ignored");

  calls.length = 0;
  handleSessionClosed("local", "s1", deps("connected"));
  assertEqual(calls, ["disconnect"], "local close marks disconnected without reconnecting");

  // `exit` with status 0 closes the tab like it does over ssh; a shell that
  // fails (broken rc file, bad shell path) keeps the tab so its error stays readable.
  calls.length = 0;
  handleSessionClosed("local", "s1", deps("connected"), true);
  assertEqual(calls, ["end"], "a clean local exit ends the session");

  calls.length = 0;
  handleSessionClosed("local", "s1", deps("connected"), false);
  assertEqual(calls, ["disconnect"], "a failed local exit keeps the tab");

  // Auto-reconnect turned off for this serial device (#192): a drop must leave
  // the port free — the loop would otherwise reclaim /dev/ttyUSB0 every 10s and
  // fight the flashing tool the user just started.
  calls.length = 0;
  handleSessionClosed("serial", "s1", deps("connected", false));
  assertEqual(calls, ["disconnect"], "serial close with auto-reconnect off marks disconnected without reconnecting");

  calls.length = 0;
  handleSessionClosed("ssh", "s1", deps("connected", false));
  assertEqual(calls, ["disconnect"], "auto-reconnect off suppresses the ssh loop too");

  // The remote shell exited on purpose (`exit`): the channel carried an
  // exit-status, so this is not a drop and reconnecting would resurrect a
  // session the user just closed (#180).
  calls.length = 0;
  handleSessionClosed("ssh", "s1", deps("connected"), true);
  assertEqual(calls, ["end"], "a clean remote exit ends the session instead of reconnecting");

  // A dropped link carries no exit-status.
  calls.length = 0;
  handleSessionClosed("ssh", "s1", deps("connected"), false);
  assertEqual(calls, ["backoff"], "a drop with no exit-status still reconnects");

  calls.length = 0;
  handleSessionClosed("desktop", "s1", deps("connected"));
  assertEqual(calls, ["backoff"], "a dropped remote desktop reconnects");

  calls.length = 0;
  handleSessionClosed("desktop", "s1", deps("connecting"));
  assertEqual(calls, [], "a desktop close inside a reconnect attempt is ignored");

  calls.length = 0;
  handleSessionClosed("database", "s1", deps("connected"));
  assertEqual(calls, ["disconnect"], "other pane sessions do not start the loop");

  assertEqual(stopsRetrying("Authentication failed: x", "desktop-sign-in-refused"), true, "a refused desktop sign-in is never retried");
  assertEqual(stopsRetrying("The remote desktop did not answer in time"), false, "a desktop timeout is retried");
})();

});
