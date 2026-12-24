// @vitest-environment jsdom
import { beforeEach, expect, test, vi } from "vitest";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(async () => null) }));
vi.mock("@/services/sync", () => ({ scheduleSync: vi.fn() }));

import { appSettingsHandler } from "./appSettings";
import { useAppSettingsTimestampStore } from "@/stores/appSettingsTimestampStore";
import { useConnectivitySettingsStore } from "@/stores/connectivitySettingsStore";
import { useSyncPrefsStore } from "@/stores/syncPrefsStore";

const T1 = "2030-01-01T00:00:00.000Z";
const T2 = "2030-01-02T00:00:00.000Z";
const mode = () => useConnectivitySettingsStore.getState().detectedPorts;

beforeEach(() => {
  useConnectivitySettingsStore.setState({ detectedPorts: "ask" });
  useSyncPrefsStore.setState({ syncSettingDomains: {}, settingSyncOverrides: { "appSettings.detectedPorts": true } });
  useAppSettingsTimestampStore.setState({ updatedAt: T1, clocks: {} });
});

test("exports and imports the mode, ignoring unknown ones", async () => {
  useConnectivitySettingsStore.setState({ detectedPorts: "off" });
  const data = appSettingsHandler.export() as { detectedPorts?: string };
  expect(data.detectedPorts).toBe("off");
  useConnectivitySettingsStore.setState({ detectedPorts: "ask" });
  await appSettingsHandler.import(data);
  expect(mode()).toBe("off");
  await appSettingsHandler.import({ detectedPorts: "sometimes" });
  expect(mode()).toBe("off");
});

test("exports and imports the port list, ignoring an invalid one", async () => {
  useConnectivitySettingsStore.setState({ forwardPorts: "3000, 8000-8999" });
  const data = appSettingsHandler.export() as { forwardPorts?: string };
  useConnectivitySettingsStore.setState({ forwardPorts: "" });
  await appSettingsHandler.import(data);
  expect(useConnectivitySettingsStore.getState().forwardPorts).toBe("3000, 8000-8999");
  await appSettingsHandler.import({ forwardPorts: "all of them" });
  expect(useConnectivitySettingsStore.getState().forwardPorts).toBe("3000, 8000-8999");
});

test("a newer edit of the old toggle on an older device wins the merge", () => {
  const local = { detectedPorts: "ask", clocks: { detectedPorts: T1 } };
  const remote = { toggles: { "auto-forward": false }, clocks: { "toggles.auto-forward": T2 } };
  const { value } = appSettingsHandler.merge(local, remote, T1, T2);
  expect(value).toMatchObject({ detectedPorts: "off", clocks: { detectedPorts: T2 } });
});

test("an undated old toggle turns forwarding off but never on", () => {
  const local = { detectedPorts: "off", clocks: { detectedPorts: T1 } };
  const merged = (on: boolean, mode: string) =>
    (appSettingsHandler.merge({ ...local, detectedPorts: mode }, { toggles: { "auto-forward": on } }, T1, T2).value as { detectedPorts: string }).detectedPorts;
  expect(merged(true, "off")).toBe("off");
  expect(merged(false, "auto")).toBe("off");
});
