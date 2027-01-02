// @vitest-environment jsdom
import { beforeEach, expect, test } from "vitest";
import { useUIStore } from "@/stores/uiStore";
import { uiPreferencesHandler } from "./uiPreferences";

beforeEach(() => useUIStore.setState({ homeAllFolders: false }));

test("showing hosts from all folders follows to another device, on and off", async () => {
  useUIStore.getState().setHomeAllFolders(true);
  const exported = uiPreferencesHandler.export();
  useUIStore.setState({ homeAllFolders: false });
  await uiPreferencesHandler.import(exported);
  expect(useUIStore.getState().homeAllFolders).toBe(true);
  await uiPreferencesHandler.import({ homeAllFolders: false });
  expect(useUIStore.getState().homeAllFolders).toBe(false);
});

test("settings from a version without the switch leave it alone", async () => {
  useUIStore.setState({ homeAllFolders: true });
  await uiPreferencesHandler.import({ homeLayoutMode: "list" });
  expect(useUIStore.getState().homeAllFolders).toBe(true);
});
