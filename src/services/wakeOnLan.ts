import { invoke } from "@/lib/invoke";
import { probeTarget } from "@/services/ping/probe";
import { getPlatformSync } from "@/utils/platform";
import type { Connection, WakeOnLanSettings } from "@/types";

/** The longest a connect waits for a host it just woke. */
export const MAX_WAKE_WAIT_SECS = 120;
export const DEFAULT_WAKE_PORT = 9;
/** How often a waking host is asked whether its SSH port answers yet. */
export const WAKE_POLL_MS = 2_000;
export const WAKE_POLL_JUMP_MS = 10_000;

/** Twelve hex digits, separated by `:`, `-` or `.` anywhere or not at all: what the backend reads. */
export const isMacAddress = (text: string): boolean => /^[0-9a-f]{12}$/i.test(text.trim().replace(/[:.-]/g, ""));

/**
 * iOS sends to broadcast addresses only with an entitlement Apple grants on
 * request, which Voltius doesn't have: there the feature is hidden and skipped.
 */
export const wakeSupported = (): boolean => getPlatformSync() !== "ios";

/** What the form saves: a complete setting, or nothing while the MAC is unfinished. */
export function normalizeWakeOnLan(s: WakeOnLanSettings): WakeOnLanSettings | undefined {
  if (!isMacAddress(s.mac)) return undefined;
  const broadcast = s.broadcast?.trim();
  const wait = s.wait_secs && Math.min(Math.max(Math.round(s.wait_secs), 0), MAX_WAKE_WAIT_SECS);
  return {
    mac: s.mac.trim(),
    ...(broadcast ? { broadcast } : {}),
    ...(s.port && s.port !== DEFAULT_WAKE_PORT ? { port: s.port } : {}),
    ...(s.on_connect ? { on_connect: true } : {}),
    ...(wait ? { wait_secs: wait } : {}),
  };
}

/**
 * The host's setting as the form submits it: the edited one once its MAC is
 * complete, the saved one while it is still being typed, nothing once turned off.
 */
export function submittedWakeOnLan(
  edited: WakeOnLanSettings | undefined,
  saved: WakeOnLanSettings | undefined,
): WakeOnLanSettings | undefined {
  if (!edited) return undefined;
  return normalizeWakeOnLan(edited) ?? saved;
}

export function sendWakePacket(s: WakeOnLanSettings): Promise<void> {
  return invoke<void>("wake_on_lan", { mac: s.mac.trim(), broadcast: s.broadcast?.trim() || null, port: s.port ?? null });
}

const pause = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** What a probe could tell: the port answers, it doesn't, or it can't tell (port knocking, a timeout). */
export type Answer = "up" | "down" | "unknown";

/** Whether the host's SSH port answers, the same probe as the reachability dot. */
async function answers(conn: Connection): Promise<Answer> {
  const target = { key: `wake:${conn.id}`, host: conn.host, port: conn.port, connectionIds: [conn.id], sessionId: null, connection: conn };
  const { status } = await probeTarget(target);
  return status === "up" ? "up" : status === "down" ? "down" : "unknown";
}

export interface WakeDeps {
  answers?: (conn: Connection) => Promise<Answer>;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
}

/**
 * Wakes a host set to be woken on connect.
 * - Its SSH port answers: no packet, no wait.
 * - It doesn't: the packet goes out, and the connect waits until the port
 *   answers, at most `wait_secs` by the clock.
 * - The probe can't tell (a port-knock host, a timeout): the packet goes out
 *   without a wait, since nothing would tell when the host is up.
 * - Reachability checks are off for the host: it isn't probed, and gets the
 *   packet and the whole wait.
 * A packet that can't leave this device boots nothing, so the connect goes
 * ahead at once.
 */
export async function wakeBeforeConnect(
  conn: Connection,
  { answers: probe = answers, sleep = pause, now = Date.now }: WakeDeps = {},
): Promise<void> {
  const wol = conn.wake_on_lan;
  if (!wol?.on_connect || !isMacAddress(wol.mac) || !wakeSupported()) return;
  const first = conn.ping_disabled ? "unprobed" : await probe(conn);
  if (first === "up") return;
  try {
    await sendWakePacket(wol);
  } catch {
    return;
  }
  const budget = Math.min(Math.max(wol.wait_secs ?? 0, 0), MAX_WAKE_WAIT_SECS) * 1000;
  if (first === "unprobed") {
    if (budget > 0) await sleep(budget);
    return;
  }
  if (first === "unknown") return;
  // Through jump hosts every probe signs in to the first one, so ask less often.
  const every = conn.jump_hosts?.length ? WAKE_POLL_JUMP_MS : WAKE_POLL_MS;
  const deadline = now() + budget;
  while (now() < deadline) {
    await sleep(Math.min(every, deadline - now()));
    if (now() >= deadline || (await probe(conn)) === "up") return;
  }
}
