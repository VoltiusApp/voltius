// @vitest-environment jsdom
import { beforeEach, expect, test, vi } from "vitest";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(async () => null) }));
vi.mock("@/services/sync", () => ({ scheduleSync: vi.fn() }));

import { useAdminDefaultsStore } from "./adminDefaultsStore";
import { useAppSettingsTimestampStore } from "./appSettingsTimestampStore";
import { migrateAutoForwardToggle } from "./autoForwardMigration";
import { useConnectivitySettingsStore } from "./connectivitySettingsStore";
import { useSyncPrefsStore } from "./syncPrefsStore";
import { useToggleSettingsStore } from "./toggleSettingsStore";

const OLD = "appSettings.toggles.auto-forward";
const T1 = "2030-01-01T00:00:00.000Z";
const stored = (values: Record<string, boolean>) => useToggleSettingsStore.setState({ values } as never);
const mode = () => useConnectivitySettingsStore.getState().detectedPorts;

beforeEach(() => {
  stored({});
  useConnectivitySettingsStore.setState({ detectedPorts: "ask" });
  useAppSettingsTimestampStore.setState({ updatedAt: T1, clocks: {} });
  useSyncPrefsStore.setState({ settingSyncOverrides: {} });
  useAdminDefaultsStore.setState({ applied: {}, touched: {} });
});

test("someone who never touched the toggle gets the new default", () => {
  migrateAutoForwardToggle();
  expect(mode()).toBe("ask");
});

test.each([[true, "auto"], [false, "off"]])("a chosen %s becomes %s and the toggle goes away", (on, expected) => {
  stored({ "auto-forward": on, "sftp-tar": false });
  migrateAutoForwardToggle();
  expect(mode()).toBe(expected);
  expect(useToggleSettingsStore.getState().values).toEqual({ "sftp-tar": false });
});

test("the choice keeps its edit time and its sync preference", () => {
  stored({ "auto-forward": false });
  useAppSettingsTimestampStore.setState({ clocks: { "toggles.auto-forward": T1 } });
  useSyncPrefsStore.setState({ settingSyncOverrides: { [OLD]: false } });
  migrateAutoForwardToggle();
  expect(useAppSettingsTimestampStore.getState().clocks.detectedPorts).toBe(T1);
  expect(useSyncPrefsStore.getState().settingSyncOverrides["appSettings.detectedPorts"]).toBe(false);
});

test("a value an admin default wrote is not taken for a choice", () => {
  stored({ "auto-forward": true });
  useAdminDefaultsStore.setState({ applied: { [OLD]: true } });
  migrateAutoForwardToggle();
  expect(mode()).toBe("ask");
  expect(useAdminDefaultsStore.getState().applied).toEqual({});
});
