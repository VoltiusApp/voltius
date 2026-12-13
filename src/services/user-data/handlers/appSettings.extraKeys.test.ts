// @vitest-environment jsdom
import { beforeEach, describe, expect, test, vi } from "vitest";
import { appSettingsHandler } from "./appSettings";
import { settingKey } from "../settingKeys";
import { useTerminalSettingsStore } from "@/stores/terminalSettingsStore";
import { DEFAULT_EXTRA_KEYS, type ExtraKeyEntry } from "@/components/mobile/extraKeysCore";
import { isPolicyEnforced, policyKeyDef } from "@/services/policy/policyKeys";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn().mockResolvedValue(undefined) }));

const custom: ExtraKeyEntry[] = [{ key: "Backspace", alt: "Delete" }, { key: "^W" }];

describe("extra-keys layout setting", () => {
  beforeEach(() => useTerminalSettingsStore.setState({ extraKeys: DEFAULT_EXTRA_KEYS.map((e) => ({ ...e })) }));

  test("the store starts at the default row and sanitises what it is given", () => {
    expect(useTerminalSettingsStore.getState().extraKeys).toEqual(DEFAULT_EXTRA_KEYS);
    useTerminalSettingsStore.getState().setExtraKeys([{ key: "Nope" as never }]);
    expect(useTerminalSettingsStore.getState().extraKeys).toEqual(DEFAULT_EXTRA_KEYS);
    useTerminalSettingsStore.getState().setExtraKeys([{ key: "Backspace" }]);
    expect(useTerminalSettingsStore.getState().extraKeys).toEqual([{ key: "Backspace" }]);
  });

  test("the layout is a synced setting with no admin lock", () => {
    expect(settingKey("appSettings.terminal.extraKeys")).toMatchObject({ labelKey: "settings.terminal.extraKeys.title" });
    expect(settingKey("appSettings.terminal.extraKeys")?.deviceScoped).toBeUndefined();
    expect(policyKeyDef("appSettings.terminal.extraKeys")).toMatchObject({ type: "json", lock: "never" });
    expect(isPolicyEnforced("appSettings.terminal.extraKeys")).toBe(false);
  });

  test("export carries the layout", () => {
    useTerminalSettingsStore.setState({ extraKeys: custom });
    const data = appSettingsHandler.export() as unknown as { terminal: { extraKeys: ExtraKeyEntry[] } };
    expect(data.terminal.extraKeys).toEqual(custom);
  });

  test("import applies and sanitises a peer's layout", async () => {
    await appSettingsHandler.import({ terminal: { extraKeys: [{ key: "F13" }, ...custom] } });
    expect(useTerminalSettingsStore.getState().extraKeys).toEqual(custom);
  });

  test("an absent or malformed leaf leaves the local layout alone", async () => {
    useTerminalSettingsStore.setState({ extraKeys: custom });
    await appSettingsHandler.import({ terminal: { cursorStyle: "bar" } });
    await appSettingsHandler.import({ terminal: { extraKeys: "error" } });
    expect(useTerminalSettingsStore.getState().extraKeys).toEqual(custom);
  });
});
