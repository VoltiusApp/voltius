import { test, expect, vi, afterEach } from "vitest";
import { render, cleanup, screen } from "@testing-library/react";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (k: string) => k }),
  initReactI18next: { type: "3rdParty", init: () => {} },
}));
vi.mock("@iconify/react", () => ({ Icon: () => null }));
vi.mock("@/lib/invoke", () => ({ invoke: vi.fn(async () => undefined) }));
vi.mock("@/services/ping/probe", () => ({ probeTarget: vi.fn() }));
const platform = vi.hoisted(() => ({ os: "linux" as string | null }));
vi.mock("@/utils/platform", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/utils/platform")>()),
  usePlatform: () => platform.os,
}));

import WakeOnLanPanel from "./WakeOnLanPanel";

afterEach(() => {
  cleanup();
  platform.os = "linux";
});

const MAC = "00:1a:2b:3c:4d:5e";

function renderPanel(settings: Parameters<typeof WakeOnLanPanel>[0]["settings"], viaJumpHosts = false) {
  render(<WakeOnLanPanel settings={settings} viaJumpHosts={viaJumpHosts} onChange={vi.fn()} onBack={() => {}} />);
}

const onConnectToggle = () => screen.getAllByRole("switch")[1] as HTMLButtonElement;
const sendNow = () => screen.getByText("connections.wakeOnLan.sendNow") as HTMLButtonElement;

test("a broadcast address that isn't IPv4 is flagged and blocks sending", () => {
  renderPanel({ mac: MAC, broadcast: "nas.local" });
  expect(screen.getByText("connections.wakeOnLan.broadcastInvalid")).toBeTruthy();
  expect(sendNow().disabled).toBe(true);
});

test("behind jump hosts, waking on connect is greyed out with the reason", () => {
  renderPanel({ mac: MAC, on_connect: true }, true);
  expect(onConnectToggle().disabled).toBe(true);
  expect(screen.getByText("connections.wakeOnLan.jumpHostsNote")).toBeTruthy();
  expect(sendNow().disabled).toBe(false);
});

test("on iOS the settings stay visible but sending is greyed out with the reason", () => {
  platform.os = "ios";
  renderPanel({ mac: MAC, on_connect: true });
  expect(screen.getByText("connections.wakeOnLan.iosNote")).toBeTruthy();
  expect(onConnectToggle().disabled).toBe(true);
  expect(sendNow().disabled).toBe(true);
});
