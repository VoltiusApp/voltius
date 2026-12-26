import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";

const h = vi.hoisted(() => ({ check: vi.fn(async () => {}) }));

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(async () => undefined) }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(async () => () => {}) }));
vi.mock("@tauri-apps/api/app", () => ({ getVersion: async () => "1.0.0" }));
vi.mock("@tauri-apps/plugin-opener", () => ({ openUrl: vi.fn() }));
vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (k: string, o?: Record<string, unknown>) => (o ? `${k} ${JSON.stringify(o)}` : k) }),
  initReactI18next: { type: "3rdParty", init: () => {} },
}));
vi.mock("@iconify/react", () => ({ Icon: () => null }));
vi.mock("@/utils/platform", async () => ({
  ...(await vi.importActual<typeof import("@/utils/platform")>("@/utils/platform")),
  useIsMobile: () => false,
}));
vi.mock("@/services/updater", () => ({
  useUpdaterStatus: () => ({ status: "idle" }),
  getUpdaterState: () => ({ status: "idle" }),
  checkForUpdate: h.check,
  downloadUpdate: vi.fn(async () => {}),
  installUpdate: vi.fn(async () => {}),
  openDownloadPage: vi.fn(async () => {}),
  getAutoUpdate: vi.fn(async () => true),
  setAutoUpdate: vi.fn(async () => {}),
}));

import AboutSection from "./AboutSection";
import { resetPolicy, withPolicy } from "@/test/policy";

const checkButton = () => screen.getByRole("button", { name: "settings.about.checkForUpdate" });
const autoDownload = () => screen.getAllByRole("switch")[0];

beforeEach(() => {
  resetPolicy();
  h.check.mockClear();
});
afterEach(cleanup);

test("without a policy the check button and the auto-download switch work", () => {
  render(<AboutSection />);
  expect(checkButton().matches(":disabled")).toBe(false);
  expect(autoDownload().matches(":disabled")).toBe(false);
  expect(screen.queryByText("common.policy.managed")).toBeNull();
});

test("checks turned off by policy grey out the check button and the switch, with the reason shown once", () => {
  withPolicy({ "updates.check": false, "updates.autoDownload": true });
  render(<AboutSection />);
  expect(checkButton().matches(":disabled")).toBe(true);
  expect(autoDownload().matches(":disabled")).toBe(true);
  expect(screen.getAllByText("common.policy.managed")).toHaveLength(1);
});

test("a locked auto-download leaves the manual check alone", () => {
  withPolicy({ "updates.autoDownload": false });
  render(<AboutSection />);
  expect(checkButton().matches(":disabled")).toBe(false);
  expect(autoDownload().matches(":disabled")).toBe(true);
  expect(screen.getAllByText("common.policy.managed")).toHaveLength(1);
});
