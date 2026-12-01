import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Connection, WakeOnLanSettings } from "@/types";

const { invoke } = vi.hoisted(() => ({ invoke: vi.fn(async (..._args: unknown[]) => undefined) }));
vi.mock("@/lib/invoke", () => ({ invoke }));
vi.mock("@/services/ping/probe", () => ({ probeTarget: vi.fn() }));
const platform = vi.hoisted(() => ({ os: null as string | null }));
vi.mock("@/utils/platform", () => ({ getPlatform: async () => platform.os ?? "linux" }));
const { emit } = vi.hoisted(() => ({ emit: vi.fn(async () => {}) }));
vi.mock("@tauri-apps/api/event", () => ({ emit }));
vi.mock("@/i18n", () => ({ default: { t: (k: string, o: Record<string, unknown>) => `${k} ${JSON.stringify(o)}` } }));

import { MAX_WAKE_WAIT_SECS, WAKE_POLL_MS, isIpv4, isMacAddress, normalizeWakeOnLan, reportWakeStep, wakeBeforeConnect, type Answer } from "./wakeOnLan";

const MAC = "00:1a:2b:3c:4d:5e";

beforeEach(() => {
  invoke.mockReset();
  invoke.mockResolvedValue(undefined);
  platform.os = null;
});

const host = (wake_on_lan?: WakeOnLanSettings, extra: Partial<Connection> = {}) =>
  ({ id: "c1", host: "nas", port: 22, wake_on_lan, ...extra }) as Connection;

describe("isMacAddress", () => {
  it.each([MAC, "00-1A-2B-3C-4D-5E", "001a.2b3c.4d5e", "001A2B3C4D5E", " 00:1a:2b:3c:4d:5e ", "00:1a-2b:3c:4d:5e"])("reads %s like the backend", (mac) => {
    expect(isMacAddress(mac)).toBe(true);
  });
  it.each(["", "00:1a:2b:3c:4d", "zz:1a:2b:3c:4d:5e", "00 1a 2b 3c 4d 5e", "00:1a:2b:3c:4d:5e:6f"])("refuses %j", (mac) => {
    expect(isMacAddress(mac)).toBe(false);
  });
});

describe("isIpv4", () => {
  it.each(["192.168.1.255", " 10.0.0.255 ", "255.255.255.255", "0.0.0.0"])("reads %s", (ip) => {
    expect(isIpv4(ip)).toBe(true);
  });
  it.each(["", "nas.local", "256.1.1.1", "192.168.1", "ff02::1", "1.2.3.4.5", "01.2.3.4"])("refuses %j", (ip) => {
    expect(isIpv4(ip)).toBe(false);
  });
});

describe("normalizeWakeOnLan", () => {
  it("is unfinished while the broadcast address isn't an IPv4 address", () => {
    expect(normalizeWakeOnLan({ mac: MAC, broadcast: "nas.local" })).toBeUndefined();
  });

  it("keeps only what differs from the defaults and caps the wait", () => {
    expect(normalizeWakeOnLan({ mac: ` ${MAC} `, broadcast: " ", port: 9, on_connect: false, wait_secs: 0 })).toEqual({ mac: MAC });
    expect(normalizeWakeOnLan({ mac: "001a2b3c4d5e", broadcast: "192.168.1.255", port: 7, on_connect: true, wait_secs: 999 }))
      .toEqual({ mac: "001a2b3c4d5e", broadcast: "192.168.1.255", port: 7, on_connect: true, wait_secs: MAX_WAKE_WAIT_SECS });
  });
});

describe("wakeBeforeConnect", () => {
  const wol = { mac: MAC, broadcast: "10.0.0.255", port: 7, on_connect: true, wait_secs: 30 };
  /** A clock that only moves when the code sleeps or a probe takes its time. */
  const clock = (probeMs = 0, results: Answer[] = []) => {
    let t = 0;
    const sleep = vi.fn(async (ms: number) => { t += ms; });
    const answers = vi.fn(async (): Promise<Answer> => { t += probeMs; return results.shift() ?? "down"; });
    return { sleep, answers, now: () => t, elapsed: () => t };
  };

  it("leaves a host whose SSH port answers alone: no packet, no wait", async () => {
    const c = clock(0, ["up"]);
    await wakeBeforeConnect(host(wol), c);
    expect(invoke).not.toHaveBeenCalled();
    expect(c.sleep).not.toHaveBeenCalled();
  });

  it("wakes a sleeping host and waits only until its port answers", async () => {
    const c = clock(0, ["down", "down", "up"]);
    await wakeBeforeConnect(host(wol), c);
    expect(invoke).toHaveBeenCalledWith("wake_on_lan", { mac: MAC, broadcast: "10.0.0.255", port: 7 });
    expect(c.sleep).toHaveBeenCalledTimes(2);
    expect(c.elapsed()).toBe(2 * WAKE_POLL_MS);
  });

  it("gives up after wait_secs by the clock, even when probes are slow", async () => {
    const c = clock(1_500);
    await wakeBeforeConnect(host({ ...wol, wait_secs: 10 }), c);
    // The first probe (1.5 s) runs before the packet; then at most the budget.
    expect(c.elapsed()).toBeLessThanOrEqual(1_500 + 10_000 + 1_500);
    expect(c.sleep.mock.calls.every(([ms]) => ms <= WAKE_POLL_MS)).toBe(true);
  });

  it("leaves a host behind jump hosts alone: the packet can't reach its network", async () => {
    const c = clock(0, ["down"]);
    await wakeBeforeConnect(host(wol, { jump_hosts: [{ id: "j", host: "b", port: 22, username: "u", connection_id: "c2" } as never] }), c);
    expect(c.answers).not.toHaveBeenCalled();
    expect(invoke).not.toHaveBeenCalled();
  });

  it("skips a host whose broadcast address isn't IPv4", async () => {
    const c = clock(0, ["down"]);
    await wakeBeforeConnect(host({ ...wol, broadcast: "nas.local" }), c);
    expect(c.answers).not.toHaveBeenCalled();
    expect(invoke).not.toHaveBeenCalled();
  });

  it("a host the probe can't read (port knocking, a timeout) gets the packet without a wait", async () => {
    const c = clock(0, ["unknown"]);
    await wakeBeforeConnect(host(wol), c);
    expect(invoke).toHaveBeenCalledOnce();
    expect(c.sleep).not.toHaveBeenCalled();
  });

  it("doesn't wait when the packet can't leave this device", async () => {
    invoke.mockRejectedValueOnce(new Error("network unreachable"));
    const c = clock();
    await expect(wakeBeforeConnect(host(wol), c)).resolves.toBeUndefined();
    expect(c.sleep).not.toHaveBeenCalled();
  });

  it("a host without reachability checks gets the packet and the whole wait, unprobed", async () => {
    const c = clock();
    await wakeBeforeConnect(host(wol, { ping_disabled: true }), c);
    expect(c.answers).not.toHaveBeenCalled();
    expect(invoke).toHaveBeenCalledOnce();
    expect(c.elapsed()).toBe(30_000);
    expect(c.sleep.mock.calls.every(([ms]) => ms <= WAKE_POLL_MS)).toBe(true);
  });

  it("reports the seconds waited so far while the host boots, and nothing when there is no wait", async () => {
    const c = clock(0, ["down", "down", "up"]);
    const onWaiting = vi.fn();
    await wakeBeforeConnect(host(wol), { ...c, onWaiting });
    expect(onWaiting.mock.calls).toEqual([[0, 30], [2, 30], [4, 30]]);

    const quiet = vi.fn();
    await wakeBeforeConnect(host({ ...wol, wait_secs: 0 }), { ...clock(0, ["down"]), onWaiting: quiet });
    await wakeBeforeConnect(host(wol), { ...clock(0, ["unknown"]), onWaiting: quiet });
    expect(quiet).not.toHaveBeenCalled();
  });

  it("does nothing for a host that only wakes by hand, has no valid MAC, or on iOS", async () => {
    const c = clock();
    await wakeBeforeConnect(host({ mac: MAC, wait_secs: 15 }), c);
    await wakeBeforeConnect(host({ mac: "nope", on_connect: true }), c);
    await wakeBeforeConnect(host(), c);
    platform.os = "ios";
    await wakeBeforeConnect(host(wol), c);
    expect(invoke).not.toHaveBeenCalled();
    expect(c.answers).not.toHaveBeenCalled();
  });
});

describe("reportWakeStep", () => {
  it("shows the wait as the waking step of the overlay listening on the event", () => {
    reportWakeStep("ssh-step-s1", "nas")(4, 30);
    expect(emit).toHaveBeenCalledWith("ssh-step-s1", {
      step: "waking",
      detail: 'terminal.overlay.steps.wakingDetail {"host":"nas","waited":4,"max":30}',
    });
  });
});
