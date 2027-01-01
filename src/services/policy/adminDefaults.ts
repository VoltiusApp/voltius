import { useAdminDefaultsStore, isAdminDefaulted } from "@/stores/adminDefaultsStore";
import { useAppSettingsTimestampStore, withAdminDefaultWrite } from "@/stores/appSettingsTimestampStore";
import { useConnectivitySettingsStore } from "@/stores/connectivitySettingsStore";
import { useLocaleStore } from "@/stores/localeStore";
import { adminDefault, isLocked } from "@/stores/policyStore";
import { usePluginRegistryStore } from "@/stores/pluginRegistryStore";
import { useHostCommandSettingsStore } from "@/stores/hostCommandSettingsStore";
import { useSftpSettingsStore } from "@/stores/sftpSettingsStore";
import { useTerminalSettingsStore } from "@/stores/terminalSettingsStore";
import { useThemeStore } from "@/stores/themeStore";
import { TOGGLE_DEFS, type ToggleId } from "@/stores/toggleDefs";
import { toggleKey } from "@/stores/toggleSettingsStore";
import { importSetting, readSetting, sameValue } from "@/services/user-data/settingAccess";
import { SETTING_KEYS, domainOf, relPath } from "@/services/user-data/settingKeys";

const BUILT_IN: Record<string, () => unknown> = {
  "appSettings.terminal.preferredShell": () => useTerminalSettingsStore.getInitialState().preferredShell,
  "appSettings.terminal.cursorStyle": () => useTerminalSettingsStore.getInitialState().cursorStyle,
  "appSettings.terminal.keywordRules": () => useTerminalSettingsStore.getInitialState().keywordRules,
  "appSettings.terminal.extraKeys": () => useTerminalSettingsStore.getInitialState().extraKeys,
  "appSettings.sftp.autoRefreshIntervalMs": () => useSftpSettingsStore.getInitialState().autoRefreshIntervalMs,
  "appSettings.plugins.overrides": () => usePluginRegistryStore.getInitialState().overrides,
  "appSettings.keepalivePreset": () => useConnectivitySettingsStore.getInitialState().keepalivePreset,
  "appSettings.preCommand": () => useHostCommandSettingsStore.getInitialState().globalPreCommand,
  "appSettings.authTimeoutSecs": () => useConnectivitySettingsStore.getInitialState().authTimeoutSecs,
  "appSettings.detachedTtlHours": () => useConnectivitySettingsStore.getInitialState().detachedTtlHours,
  "appSettings.detectedPorts": () => useConnectivitySettingsStore.getInitialState().detectedPorts,
  "appSettings.forwardPorts": () => useConnectivitySettingsStore.getInitialState().forwardPorts,
  "appSettings.locale": () => useLocaleStore.getInitialState().locale,
  "appSettings.timeFormat": () => useLocaleStore.getInitialState().timeFormat,
  "appSettings.proxy": () => useConnectivitySettingsStore.getInitialState().proxy,
  "themes.location": () => useThemeStore.getInitialState().location,
};

// An unset toggle is absent from the export, so it has no entry and its built-in is undefined.
export const builtIn = (id: string): unknown => BUILT_IN[id]?.();

let toggleBuiltIns: Map<string, boolean> | undefined;
const toggleBuiltIn = (id: string) =>
  (toggleBuiltIns ??= new Map(Object.entries(TOGGLE_DEFS).map(([t, def]) => [toggleKey(t as ToggleId), def.default]))).get(id);

// What the app shows for a setting nobody has set, toggles included.
export const effectiveBuiltIn = (id: string): unknown => toggleBuiltIn(id) ?? builtIn(id);

const neverSet = (id: string): boolean =>
  !isAdminDefaulted(id) &&
  !useAdminDefaultsStore.getState().touched[id] &&
  !isLocked(id) &&
  (domainOf(id) !== "appSettings" || !useAppSettingsTimestampStore.getState().clocks[relPath(id)]) &&
  sameValue(readSetting(id), builtIn(id));

// Written without a sync clock so a value chosen on another device wins the merge.
export function applySettingDefaults(): void {
  for (const { id } of SETTING_KEYS) {
    const value = adminDefault(id);
    if (value === undefined || !neverSet(id)) continue;
    try {
      withAdminDefaultWrite(() => void importSetting(id, value)?.catch((e) => console.warn("[policy] default not applied:", id, e)));
    } catch (e) {
      console.warn("[policy] default not applied:", id, e);
      continue;
    }
    if (sameValue(readSetting(id), value)) useAdminDefaultsStore.getState().markApplied(id);
  }
}
