// @vitest-environment jsdom
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";

const h = vi.hoisted(() => ({
  status: "bound" as string,
  protection: null as string | null,
  policy: true,
  platform: "windows" as string | null,
  bindNow: vi.fn(async (_r: string) => "ok" as string),
}));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (k: string) => k }),
  initReactI18next: { type: "3rdParty", init: () => {} },
}));
vi.mock("@iconify/react", () => ({ Icon: () => null }));
vi.mock("@/services/appLock", () => ({ systemAuthAvailable: async () => true }));
vi.mock("@/services/tpmPolicy", async () => ({
  ...(await vi.importActual<typeof import("@/services/tpmPolicy")>("@/services/tpmPolicy")),
  useRequiresTpm: () => h.policy,
}));
vi.mock("@/services/vaultSecret", () => ({ keepsPlainPassword: async () => true, keyProtection: async () => h.protection }));
vi.mock("@/services/vaultBinding", () => ({
  bindingStatus: vi.fn(async () => h.status),
  enableBinding: vi.fn(),
  disableBinding: vi.fn(),
  disableWithPassword: vi.fn(),
  bindNow: h.bindNow,
}));
vi.mock("@/utils/platform", async () => ({
  ...(await vi.importActual<typeof import("@/utils/platform")>("@/utils/platform")),
  usePlatform: () => h.platform,
  useIsAndroid: () => false, useIsMobile: () => false,
}));

import { SessionSecuritySettings } from "./SessionSecuritySettings";
import { useSecurityStore } from "@/stores/securityStore";
import { resetPolicy } from "@/test/policy";

const SA = "settings.account.sessionSecurity.systemAuth";
const flush = () => act(async () => { await new Promise((r) => setTimeout(r, 0)); });
const bindBtn = () => screen.getByText(`${SA}.bindNow`) as HTMLButtonElement;

beforeEach(() => {
  vi.clearAllMocks();
  h.status = "bound";
  h.protection = null;
  h.policy = true;
  h.platform = "windows";
  useSecurityStore.setState({ sessionTimeoutMinutes: null, lockAction: "vault", systemAuthUnlock: true });
  resetPolicy();
});
afterEach(cleanup);

test("a bound software key under the policy says the team requires a TPM", async () => {
  h.protection = "software";
  render(<SessionSecuritySettings mode="local" />);
  await flush();
  expect(screen.getByText(`${SA}.tpmRequired`)).toBeTruthy();
  expect(screen.queryByText(`${SA}.keyProtection.software`)).toBeNull();
});

test("an unchecked key under the policy says it could not be checked", async () => {
  h.protection = "unknown";
  render(<SessionSecuritySettings mode="local" />);
  await flush();
  expect(screen.getByText(`${SA}.tpmUnchecked`)).toBeTruthy();
});

test("an unbound device with a software key cannot bind", async () => {
  h.status = "unbound";
  h.protection = "software";
  render(<SessionSecuritySettings mode="local" />);
  await flush();
  expect(bindBtn().disabled).toBe(true);
  expect(bindBtn().title).toBe(`${SA}.tpmRequired`);
});

test("a hardware key keeps the usual line and an enabled Bind", async () => {
  h.status = "unbound";
  h.protection = "hardware";
  render(<SessionSecuritySettings mode="local" />);
  await flush();
  expect(bindBtn().disabled).toBe(false);
  expect(screen.getByText(`${SA}.status.unbound`)).toBeTruthy();
});

test("a Bind refused as not-hardware shows the TPM message", async () => {
  h.status = "unbound";
  h.bindNow.mockResolvedValueOnce("not-hardware");
  render(<SessionSecuritySettings mode="local" />);
  await flush();
  fireEvent.click(bindBtn());
  await flush();
  expect(screen.getByText(`${SA}.tpmRequired`)).toBeTruthy();
});

test("without the policy a software key reads as before", async () => {
  h.policy = false;
  h.protection = "software";
  render(<SessionSecuritySettings mode="local" />);
  await flush();
  expect(screen.getByText(`${SA}.keyProtection.software`)).toBeTruthy();
});

test("an unknown platform is held to the policy, as the unlock is", async () => {
  h.platform = "unknown";
  h.protection = "software";
  render(<SessionSecuritySettings mode="local" />);
  await flush();
  expect(screen.getByText(`${SA}.tpmRequired`)).toBeTruthy();
});

test("nothing is said before the platform is known", async () => {
  h.platform = null;
  h.protection = "software";
  render(<SessionSecuritySettings mode="local" />);
  await flush();
  expect(screen.queryByText(`${SA}.tpmRequired`)).toBeNull();
});
