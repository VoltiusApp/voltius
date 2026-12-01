import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Connection, WakeOnLanSettings } from "@/types";

const { invoke } = vi.hoisted(() => ({ invoke: vi.fn(async (..._args: unknown[]) => undefined) }));
vi.mock("@/lib/invoke", () => ({ invoke }));
vi.mock("@/services/ping/probe", () => ({ probeTarget: vi.fn() }));
const platform = vi.hoisted(() => ({ os: null as string | null }));
vi.mock("@/utils/platform", () => ({ getPlatformSync: () => platform.os }));

import { MAX_WAKE_WAIT_SECS, WAKE_POLL_MS, isMacAddress, normalizeWakeOnLan, submittedWakeOnLan, wakeBeforeConnect } from "./wakeOnLan";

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

describe("normalizeWakeOnLan", () => {
  it("keeps only what differs from the defaults and caps the wait", () => {
    expect(normalizeWakeOnLan({ mac: ` ${MAC} `, broadcast: " ", port: 9, on_connect: false, wait_secs: 0 })).toEqual({ mac: MAC });
    expect(normalizeWakeOnLan({ mac: "001a2b3c4d5e", broadcast: "192.168.1.255", port: 7, on_connect: true, wait_secs: 999 }))
      .toEqual({ mac: "001a2b3c4d5e", broadcast: "192.168.1.255", port: 7, on_connect: true, wait_secs: MAX_WAKE_WAIT_SECS });
  });
});

describe("submittedWakeOnLan", () => {
  const saved = { mac: MAC, on_connect: true };
  it("saves a complete edit", () => {
    expect(submittedWakeOnLan({ mac: "001a2b3c4d5f", on_connect: true }, saved)).toEqual({ mac: "001a2b3c4d5f", on_connect: true });
  });
  it("keeps the saved setting while the MAC is still being typed", () => {
    expect(submittedWakeOnLan({ mac: "00:1a" }, saved)).toBe(saved);
    expect(submittedWakeOnLan({ mac: "00:1a" }, undefined)).toBeUndefined();
  });
  it("clears it once turned off", () => {
    expect(submittedWakeOnLan(undefined, saved)).toBeUndefined();
  });
});

describe("wakeBeforeConnect", () => {
  const wol = { mac: MAC, broadcast: "10.0.0.255", port: 7, on_connect: true, wait_secs: 30 };

  it("leaves a host whose SSH port answers alone: no packet, no wait", async () => {
    const sleep = vi.fn(async () => {});
    await wakeBeforeConnect(host(wol), { answers: async () => true, sleep });
    expect(invoke).not.toHaveBeenCalled();
    expect(sleep).not.toHaveBeenCalled();
  });

  it("wakes a sleeping host and waits only until its port answers", async () => {
    const answers = vi.fn<(c: Connection) => Promise<boolean>>()
      .mockResolvedValueOnce(false)
      .mockResolvedValueOnce(false)
      .mockResolvedValueOnce(true);
    const sleep = vi.fn(async () => {});
    await wakeBeforeConnect(host(wol), { answers, sleep });
    expect(invoke).toHaveBeenCalledWith("wake_on_lan", { mac: MAC, broadcast: "10.0.0.255", port: 7 });
    expect(sleep).toHaveBeenCalledTimes(2);
  });

  it("gives up after wait_secs, then connects anyway", async () => {
    const sleep = vi.fn(async (_ms: number) => {});
    await wakeBeforeConnect(host({ ...wol, wait_secs: 5 }), { answers: async () => false, sleep });
    const waited = sleep.mock.calls.reduce((sum, [ms]) => sum + ms, 0);
    expect(waited).toBe(5_000);
    expect(sleep.mock.calls.every(([ms]) => ms <= WAKE_POLL_MS)).toBe(true);
  });

  it("doesn't wait when the packet can't leave this device", async () => {
    invoke.mockRejectedValueOnce(new Error("network unreachable"));
    const sleep = vi.fn(async () => {});
    await expect(wakeBeforeConnect(host(wol), { answers: async () => false, sleep })).resolves.toBeUndefined();
    expect(sleep).not.toHaveBeenCalled();
  });

  it("a host without reachability checks gets the packet and the whole wait, unprobed", async () => {
    const answers = vi.fn(async () => true);
    const sleep = vi.fn(async () => {});
    await wakeBeforeConnect(host(wol, { ping_disabled: true }), { answers, sleep });
    expect(answers).not.toHaveBeenCalled();
    expect(invoke).toHaveBeenCalledOnce();
    expect(sleep).toHaveBeenCalledWith(30_000);
  });

  it("does nothing for a host that only wakes by hand, has no valid MAC, or on iOS", async () => {
    const answers = vi.fn(async () => false);
    await wakeBeforeConnect(host({ mac: MAC, wait_secs: 15 }), { answers });
    await wakeBeforeConnect(host({ mac: "nope", on_connect: true }), { answers });
    await wakeBeforeConnect(host(), { answers });
    platform.os = "ios";
    await wakeBeforeConnect(host(wol), { answers });
    expect(invoke).not.toHaveBeenCalled();
    expect(answers).not.toHaveBeenCalled();
  });
});
