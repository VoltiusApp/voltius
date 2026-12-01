import { beforeEach, describe, expect, it, vi } from "vitest";

const { invoke } = vi.hoisted(() => ({ invoke: vi.fn(async (..._args: unknown[]) => undefined) }));
vi.mock("@/lib/invoke", () => ({ invoke }));

import { MAX_WAKE_WAIT_SECS, isMacAddress, normalizeWakeOnLan, wakeBeforeConnect } from "./wakeOnLan";

beforeEach(() => invoke.mockClear());

describe("isMacAddress", () => {
  it.each(["00:1a:2b:3c:4d:5e", "00-1A-2B-3C-4D-5E", "001a.2b3c.4d5e", "001A2B3C4D5E", " 00:1a:2b:3c:4d:5e "])("reads %s", (mac) => {
    expect(isMacAddress(mac)).toBe(true);
  });
  it.each(["", "00:1a:2b:3c:4d", "00:1a-2b:3c:4d:5e", "zz:1a:2b:3c:4d:5e", "00 1a 2b 3c 4d 5e"])("refuses %j", (mac) => {
    expect(isMacAddress(mac)).toBe(false);
  });
});

describe("normalizeWakeOnLan", () => {
  it("keeps only what differs from the defaults and caps the wait", () => {
    expect(normalizeWakeOnLan({ mac: " 00:1a:2b:3c:4d:5e ", broadcast: " ", port: 9, on_connect: false, wait_secs: 0 })).toEqual({ mac: "00:1a:2b:3c:4d:5e" });
    expect(normalizeWakeOnLan({ mac: "001a2b3c4d5e", broadcast: "192.168.1.255", port: 7, on_connect: true, wait_secs: 999 }))
      .toEqual({ mac: "001a2b3c4d5e", broadcast: "192.168.1.255", port: 7, on_connect: true, wait_secs: MAX_WAKE_WAIT_SECS });
  });
  it("saves nothing while the MAC is unfinished", () => {
    expect(normalizeWakeOnLan({ mac: "00:1a" })).toBeUndefined();
  });
});

describe("wakeBeforeConnect", () => {
  it("wakes a host set to wake on connect, then waits its time", async () => {
    const sleep = vi.fn(async () => {});
    await wakeBeforeConnect({ wake_on_lan: { mac: "00:1a:2b:3c:4d:5e", broadcast: "10.0.0.255", port: 7, on_connect: true, wait_secs: 15 } }, sleep);
    expect(invoke).toHaveBeenCalledWith("wake_on_lan", { mac: "00:1a:2b:3c:4d:5e", broadcast: "10.0.0.255", port: 7 });
    expect(sleep).toHaveBeenCalledWith(15_000);
  });

  it("does nothing for a host that only wakes by hand, or has no valid MAC", async () => {
    const sleep = vi.fn(async () => {});
    await wakeBeforeConnect({ wake_on_lan: { mac: "00:1a:2b:3c:4d:5e", wait_secs: 15 } }, sleep);
    await wakeBeforeConnect({ wake_on_lan: { mac: "nope", on_connect: true, wait_secs: 15 } }, sleep);
    await wakeBeforeConnect({}, sleep);
    expect(invoke).not.toHaveBeenCalled();
    expect(sleep).not.toHaveBeenCalled();
  });

  it("still connects when the packet can't leave this device", async () => {
    invoke.mockRejectedValueOnce(new Error("network unreachable"));
    await expect(wakeBeforeConnect({ wake_on_lan: { mac: "00:1a:2b:3c:4d:5e", on_connect: true } }, vi.fn())).resolves.toBeUndefined();
  });
});
