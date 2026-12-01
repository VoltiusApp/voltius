import { invoke } from "@/lib/invoke";
import type { Connection, WakeOnLanSettings } from "@/types";

/** The longest a connect waits for a host it just woke. */
export const MAX_WAKE_WAIT_SECS = 120;
export const DEFAULT_WAKE_PORT = 9;

const MAC = /^(?:[0-9a-f]{2}([:-]?)(?:[0-9a-f]{2}\1){4}[0-9a-f]{2}|[0-9a-f]{4}\.[0-9a-f]{4}\.[0-9a-f]{4})$/i;

/** `aa:bb:cc:dd:ee:ff`, `aa-bb-…`, `aabb.ccdd.eeff` or `aabbccddeeff`, as the backend reads them. */
export const isMacAddress = (text: string): boolean => MAC.test(text.trim());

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

export function sendWakePacket(s: WakeOnLanSettings): Promise<void> {
  return invoke<void>("wake_on_lan", { mac: s.mac.trim(), broadcast: s.broadcast?.trim() || null, port: s.port ?? null });
}

const pause = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * Wakes a host set to be woken on connect, then gives it its time to boot. A
 * packet that can't leave this device doesn't stop the connect: the host may be
 * awake already.
 */
export async function wakeBeforeConnect(conn: Pick<Connection, "wake_on_lan">, sleep = pause): Promise<void> {
  const wol = conn.wake_on_lan;
  if (!wol?.on_connect || !isMacAddress(wol.mac)) return;
  await sendWakePacket(wol).catch(() => {});
  const secs = Math.min(Math.max(wol.wait_secs ?? 0, 0), MAX_WAKE_WAIT_SECS);
  if (secs > 0) await sleep(secs * 1000);
}
