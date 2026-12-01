import { emit } from "@tauri-apps/api/event";
import i18n from "@/i18n";
import { invoke } from "@/lib/invoke";
import { WAKE_STEP } from "@/components/terminal/connection-overlay/constants";
import { probeTarget } from "@/services/ping/probe";
import { getPlatform } from "@/utils/platform";
import type { Connection, WakeOnLanSettings } from "@/types";

/** The longest a connect waits for a host it just woke. */
export const MAX_WAKE_WAIT_SECS = 120;
export const DEFAULT_WAKE_PORT = 9;
/** How often a waking host is asked whether its SSH port answers yet. */
export const WAKE_POLL_MS = 2_000;

/** Twelve hex digits, separated by `:`, `-` or `.` anywhere or not at all: what the backend reads. */
export const isMacAddress = (text: string): boolean => /^[0-9a-f]{12}$/i.test(text.trim().replace(/[:.-]/g, ""));

const IPV4 = /^((25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\.){3}(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)$/;

/** The backend sends to an IPv4 address only, never to a name. */
export const isIpv4 = (text: string): boolean => IPV4.test(text.trim());

/** iOS sends broadcasts only with an entitlement Apple grants on request, which Voltius doesn't have. */
export const wakeBlockedOn = (os: string | null): boolean => os === "ios";

/** What the form saves: a complete setting, or nothing while the MAC or broadcast address is unfinished. */
export function normalizeWakeOnLan(s: WakeOnLanSettings): WakeOnLanSettings | undefined {
  if (!isMacAddress(s.mac)) return undefined;
  const broadcast = s.broadcast?.trim();
  if (broadcast && !isIpv4(broadcast)) return undefined;
  const wait = s.wait_secs && Math.min(Math.max(Math.round(s.wait_secs), 0), MAX_WAKE_WAIT_SECS);
  return {
    mac: s.mac.trim(),
    ...(broadcast ? { broadcast } : {}),
    ...(s.port && s.port !== DEFAULT_WAKE_PORT ? { port: s.port } : {}),
    ...(s.on_connect ? { on_connect: true } : {}),
    ...(wait ? { wait_secs: wait } : {}),
  };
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
  onWaiting?: (waitedSecs: number, maxSecs: number) => void;
}

export function reportWakeStep(stepEvent: string, host: string): NonNullable<WakeDeps["onWaiting"]> {
  return (waited, max) => {
    void emit(stepEvent, { step: WAKE_STEP, detail: i18n.t("terminal.overlay.steps.wakingDetail", { host, waited, max }) });
  };
}

/** Only a host whose SSH port doesn't answer gets the packet; the connect then waits until it does, at most `wait_secs`.
 *  A probe that can't tell sends without waiting; a host with reachability checks off gets the whole wait. */
export async function wakeBeforeConnect(
  conn: Connection,
  { answers: probe = answers, sleep = pause, now = Date.now, onWaiting }: WakeDeps = {},
): Promise<void> {
  const wol = conn.wake_on_lan && normalizeWakeOnLan(conn.wake_on_lan);
  if (!wol?.on_connect || conn.jump_hosts?.length) return;
  if (wakeBlockedOn(await getPlatform())) return;
  const first = conn.ping_disabled ? "unprobed" : await probe(conn);
  if (first === "up") return;
  try {
    await sendWakePacket(wol);
  } catch {
    return;
  }
  if (first === "unknown") return;
  const maxSecs = wol.wait_secs ?? 0;
  const start = now();
  const deadline = start + maxSecs * 1000;
  const report = () => onWaiting?.(Math.min(Math.round((now() - start) / 1000), maxSecs), maxSecs);
  if (maxSecs > 0) report();
  while (now() < deadline) {
    await sleep(Math.min(WAKE_POLL_MS, deadline - now()));
    report();
    if (now() >= deadline) return;
    if (first === "down" && (await probe(conn)) === "up") return;
  }
}
