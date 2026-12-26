import type { TFunction } from "i18next";
import { expect, test } from "vitest";
import { quickConnectLabel } from "./quickConnectLabel";

const t = ((key: string, options?: { host?: string; port?: number }) =>
  key === "omni.quickConnect.openWeb" ? `Open ${options?.host}:${options?.port}` : key) as unknown as TFunction;

test.each([
  { kind: "web", secure: true },
  { kind: "desktop", protocol: "vnc" },
  { kind: "telnet" },
] as const)("a $kind address keeps an IPv6 host and its port apart", (intent) => {
  expect(quickConnectLabel({ ...intent, host: "fd00::5", port: 2323 }, t).title).toBe("Open [fd00::5]:2323");
  expect(quickConnectLabel({ ...intent, host: "web-01", port: 2323 }, t).title).toBe("Open web-01:2323");
});
