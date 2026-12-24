// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from "vitest";
import {
  resolveDetachedTtlSecs,
  resolveHostKeepalive,
  resolveHostAuthTimeout,
  resolveHostLoginScripts,
  getGlobalKeepalivePreset,
  useConnectivitySettingsStore,
} from "./connectivitySettingsStore";
import { useToggleSettingsStore } from "./toggleSettingsStore";
import { writeUnlessLocked } from "./policyStore";
import { resetPolicy, withPolicy } from "@/test/policy";

const KA = "appSettings.keepalivePreset";
const AT = "appSettings.authTimeoutSecs";

describe("connectivity readers under policy", () => {
  beforeEach(() => {
    resetPolicy();
    useConnectivitySettingsStore.setState({ keepalivePreset: "balanced", detachedTtlHours: 72, authTimeoutSecs: 30, loginScripts: [{ id: "g", expect: "", send: "global" }] } as never);
    useToggleSettingsStore.setState({ values: { "detached-session-ttl": false } } as never);
  });

  it("writeUnlessLocked skips the write under an enforced lock", () => {
    let n = 0;
    writeUnlessLocked(KA, () => n++);
    withPolicy({ [KA]: "tolerant" });
    writeUnlessLocked(KA, () => n++);
    expect(n).toBe(1);
  });

  it("setter is a no-op under a lock", () => {
    withPolicy({ [KA]: "tolerant" });
    useConnectivitySettingsStore.getState().setKeepalivePreset("off");
    expect(useConnectivitySettingsStore.getState().keepalivePreset).toBe("balanced");
    expect(getGlobalKeepalivePreset()).toBe("tolerant");
  });

  it("host keepalive is bounded by the global range", () => {
    withPolicy({ [KA]: { $range: { allowed: ["balanced", "tolerant"] } } });
    expect(resolveHostKeepalive("off")).toBe("balanced");
    expect(resolveHostKeepalive("tolerant")).toBe("tolerant");
  });

  it("host keepalive cannot bypass a lock", () => {
    withPolicy({ [KA]: "tolerant" });
    expect(resolveHostKeepalive("off")).toBe("tolerant");
  });

  it("host keepalive falls back to global without policy", () => {
    expect(resolveHostKeepalive(undefined)).toBe("balanced");
    expect(resolveHostKeepalive("off")).toBe("off");
  });

  it("host auth timeout inherits the global value when unset", () => {
    expect(resolveHostAuthTimeout(undefined)).toBe(30);
  });

  it("host auth timeout overrides the global value", () => {
    expect(resolveHostAuthTimeout(90)).toBe(90);
  });

  it("host auth timeout outside the policy range falls back to global", () => {
    withPolicy({ [AT]: { $range: { min: 10, max: 60 } } });
    expect(resolveHostAuthTimeout(90)).toBe(30);
    expect(resolveHostAuthTimeout(45)).toBe(45);
  });

  it("host auth timeout cannot bypass a lock", () => {
    withPolicy({ [AT]: 120 });
    expect(resolveHostAuthTimeout(45)).toBe(120);
  });

  it("ttl range forces expiry on and bounds the stored hours", () => {
    withPolicy({ "appSettings.detachedTtlHours": { $range: { max: 24 } } });
    expect(resolveDetachedTtlSecs()).toBe(86400);
  });

  it("ttl plain lock forces expiry on with the locked hours", () => {
    withPolicy({ "appSettings.detachedTtlHours": 6 });
    expect(resolveDetachedTtlSecs()).toBe(6 * 3600);
  });

  it("ttl is off when stored off and nothing is set", () => {
    expect(resolveDetachedTtlSecs()).toBeNull();
  });

  it("host login scripts inherit the global list when unset", () => {
    expect(resolveHostLoginScripts(undefined)).toEqual([{ id: "g", expect: "", send: "global" }]);
  });

  it("host login scripts override the global list, including an empty list", () => {
    const own = [{ id: "h", expect: "\\$ ", send: "host" }];
    expect(resolveHostLoginScripts(own)).toEqual(own);
    expect(resolveHostLoginScripts([])).toEqual([]);
  });

  it("a malformed host list disables login scripts instead of shifting rows", () => {
    expect(resolveHostLoginScripts([{ id: "h", expect: "", send: 1 } as never])).toEqual([]);
  });

});
