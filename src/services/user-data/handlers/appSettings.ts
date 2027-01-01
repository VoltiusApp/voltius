import { invoke } from "@/lib/invoke";
import i18n from "@/i18n";
import { useSftpSettingsStore } from "@/stores/sftpSettingsStore";
import { CURSOR_STYLES, useTerminalSettingsStore, type TerminalCursorStyle } from "@/stores/terminalSettingsStore";
import { usePluginRegistryStore } from "@/stores/pluginRegistryStore";
import { useToggleSettingsStore, TOGGLE_DEFS, type ToggleId } from "@/stores/toggleSettingsStore";
import { useHostCommandSettingsStore, globalPreCommand } from "@/stores/hostCommandSettingsStore";
import { leavesOf, useAppSettingsTimestampStore } from "@/stores/appSettingsTimestampStore";
import { useSyncPrefsStore } from "@/stores/syncPrefsStore";
import { remoteApplyTimestamp } from "@/stores/remoteApplyGuard";
import { getPath, hasPath, setPath } from "@/utils/dotPath";
import {
  useConnectivitySettingsStore,
  DETACHED_TTL_HOURS,
  GLOBAL_PROXY_MODES,
  MAX_AUTH_TIMEOUT_SECS,
  MIN_AUTH_TIMEOUT_SECS,
  type DetachedTtlHours,
  type GlobalProxy,
  type GlobalProxyMode,
} from "@/stores/connectivitySettingsStore";
import { useLocaleStore, SUPPORTED_LOCALES, TIME_FORMATS, type Locale, type TimeFormat } from "@/stores/localeStore";
import { AUTO_FORWARD_TOGGLE, isDetectedPortsMode, modeFromAutoForward, normalizePortList, type DetectedPortsMode } from "@/utils/detectedPorts";
import { KEEPALIVE_PRESETS, type KeepalivePreset } from "@/utils/keepalive";
import { joinKeywordRules, splitKeywordRules, type KeywordRule, type SyncedPatternRule } from "@/utils/keywordMatcher";
import { sanitizeExtraKeys, upgradeExtraKeys, type ExtraKeyEntry } from "@/components/mobile/extraKeysCore";
import { lastWriteWins, type UserDataHandler } from "../handler";
import { keysForDomain, relPaths } from "../settingKeys";

interface AppSettingsData {
  sftp?: { autoRefreshIntervalMs?: number };
  terminal?: { preferredShell?: string | null; cursorStyle?: TerminalCursorStyle; keywordRules?: KeywordRule[]; keywordPatterns?: SyncedPatternRule[]; extraKeys?: ExtraKeyEntry[] };
  plugins?: { overrides?: Record<string, boolean> };
  toggles?: Partial<Record<string, boolean>>;
  keepalivePreset?: KeepalivePreset;
  /** The session pre-command every host that follows the global one runs. */
  preCommand?: string;
  authTimeoutSecs?: number;
  detachedTtlHours?: DetachedTtlHours;
  detectedPorts?: DetectedPortsMode;
  forwardPorts?: string;
  locale?: Locale;
  timeFormat?: TimeFormat;
  proxy?: GlobalProxy;
  /** Set by versions whose key row can hold the passwords key. */
  passwordsKey?: true;
  // Absent from peers that predate per-leaf clocks: every leaf then carries the section's clock.
  clocks?: Record<string, string>;
}

function leafClock(data: AppSettingsData, sectionTs: string, leaf: string): string {
  if (!data.clocks) return sectionTs;
  const at = data.clocks[leaf];
  return typeof at === "string" ? at : "";
}

/** Older versions send the mode as the auto-forward toggle, with that toggle's clock. */
function withDetectedPorts(data: AppSettingsData): AppSettingsData {
  const on = data.toggles?.[AUTO_FORWARD_TOGGLE];
  if (typeof on !== "boolean" || data.detectedPorts !== undefined) return data;
  // Undated, "on" may be an old default: it must not undo a later Off.
  if (on && !data.clocks) return data;
  const clock = data.clocks?.[`toggles.${AUTO_FORWARD_TOGGLE}`];
  return {
    ...data,
    detectedPorts: modeFromAutoForward(on),
    ...(clock !== undefined && { clocks: { ...data.clocks, detectedPorts: clock } }),
  };
}

/** Older versions send their untouched default key row, which lacks the passwords key. */
function withPasswordsKey(data: AppSettingsData): AppSettingsData {
  const keys = data.terminal?.extraKeys;
  if (data.passwordsKey || !Array.isArray(keys)) return data;
  return { ...data, terminal: { ...data.terminal, extraKeys: upgradeExtraKeys(sanitizeExtraKeys(keys)) } };
}

const readPeer = (data: unknown) => withPasswordsKey(withDetectedPorts(data as AppSettingsData));

const mergeAppSettings: UserDataHandler["merge"] = (local, remote, localTs, remoteTs) => {
  if (!local || !remote) return lastWriteWins(local, remote, localTs, remoteTs);
  const l = local as AppSettingsData;
  const r = readPeer(remote);
  const value = JSON.parse(JSON.stringify(l)) as AppSettingsData;
  const clocks: Record<string, string> = {};
  const { isSettingSynced } = useSyncPrefsStore.getState();
  let updated = false;
  let updatedAt = localTs;
  for (const { id, leaf } of keysForDomain("appSettings").flatMap((key) => relPaths(key).map((leaf) => ({ id: key.id, leaf })))) {
    const localAt = leafClock(l, localTs, leaf);
    const remoteAt = leafClock(r, remoteTs, leaf);
    if (isSettingSynced(id) && hasPath(r, leaf) && remoteAt > localAt) {
      setPath(value, leaf, getPath(r, leaf));
      clocks[leaf] = remoteAt;
      if (remoteAt > updatedAt) updatedAt = remoteAt;
      updated = true;
    } else if (localAt) {
      clocks[leaf] = localAt;
    }
  }
  value.clocks = clocks;
  return { value, updated, updatedAt };
};

// Sync input is untrusted: rebuild a fresh object field-by-field instead of
// trusting the sender's types, so a bad host/port never reaches the Rust IPC.
export function normalizeGlobalProxy(raw: unknown): GlobalProxy | null {
  if (!raw || typeof raw !== "object") return null;
  const { mode, host, port, username } = raw as Record<string, unknown>;
  if (typeof mode !== "string" || !GLOBAL_PROXY_MODES.includes(mode as GlobalProxyMode)) return null;
  const out: GlobalProxy = { mode: mode as GlobalProxyMode };
  if (typeof host === "string" && host.trim()) out.host = host.trim();
  if (typeof port === "number" && Number.isInteger(port) && port >= 1 && port <= 65535) out.port = port;
  if (typeof username === "string" && username.trim()) out.username = username.trim();
  return out;
}

export const appSettingsHandler: UserDataHandler = {
  key: "appSettings",
  icon: "lucide:settings",

  export(): AppSettingsData {
    const sftp = useSftpSettingsStore.getState();
    const terminal = useTerminalSettingsStore.getState();
    const plugins = usePluginRegistryStore.getState();
    const { values } = useToggleSettingsStore.getState();
    return {
      sftp: { autoRefreshIntervalMs: sftp.autoRefreshIntervalMs },
      terminal: {
        preferredShell: terminal.preferredShell,
        cursorStyle: terminal.cursorStyle,
        keywordRules: terminal.keywordRules,
        extraKeys: terminal.extraKeys,
      },
      plugins: { overrides: plugins.overrides },
      toggles: { ...values },
      keepalivePreset: useConnectivitySettingsStore.getState().keepalivePreset,
      preCommand: globalPreCommand(),
      authTimeoutSecs: useConnectivitySettingsStore.getState().authTimeoutSecs,
      detachedTtlHours: useConnectivitySettingsStore.getState().detachedTtlHours,
      detectedPorts: useConnectivitySettingsStore.getState().detectedPorts,
      forwardPorts: useConnectivitySettingsStore.getState().forwardPorts,
      locale: useLocaleStore.getState().locale,
      timeFormat: useLocaleStore.getState().timeFormat,
      proxy: useConnectivitySettingsStore.getState().proxy,
      passwordsKey: true,
      clocks: { ...useAppSettingsTimestampStore.getState().clocks },
    };
  },

  toWire(data: unknown): AppSettingsData {
    const { terminal, ...rest } = data as AppSettingsData;
    if (!terminal?.keywordRules) return data as AppSettingsData;
    return { ...rest, terminal: { ...terminal, ...splitKeywordRules(terminal.keywordRules) } };
  },

  async import(data: unknown): Promise<void> {
    const d = readPeer(data);
    if (d.sftp) {
      const s = useSftpSettingsStore.getState();
      if (d.sftp.autoRefreshIntervalMs != null) s.setAutoRefreshIntervalMs(d.sftp.autoRefreshIntervalMs);
    }
    if (d.terminal && typeof d.terminal === "object") {
      const s = useTerminalSettingsStore.getState();
      // An absent leaf means "held back by the sender", not "cleared": a device
      // filtering preferredShell out of its push must not reset every other
      // device's shell to the default.
      if ("preferredShell" in d.terminal) s.setPreferredShell(d.terminal.preferredShell ?? null);
      const style = d.terminal.cursorStyle;
      if (style && CURSOR_STYLES.includes(style)) s.setCursorStyle(style);
      const { keywordRules, keywordPatterns } = d.terminal;
      if (Array.isArray(keywordPatterns)) s.setKeywordRules(joinKeywordRules(s.keywordRules, keywordRules, keywordPatterns));
      else if (Array.isArray(keywordRules)) s.setKeywordRules(keywordRules);
      if (Array.isArray(d.terminal.extraKeys)) s.setExtraKeys(d.terminal.extraKeys);
    }
    const overrides = d.plugins?.overrides;
    if (overrides) usePluginRegistryStore.setState({ overrides });
    if (d.toggles) {
      const { set } = useToggleSettingsStore.getState();
      for (const [id, value] of Object.entries(d.toggles)) {
        if (id in TOGGLE_DEFS && value != null) set(id as ToggleId, value);
      }
    }
    if (d.keepalivePreset && d.keepalivePreset in KEEPALIVE_PRESETS) {
      useConnectivitySettingsStore.setState({ keepalivePreset: d.keepalivePreset });
    }
    if (typeof d.preCommand === "string") {
      useHostCommandSettingsStore.getState().setGlobalPreCommand(d.preCommand);
    }
    const authTimeout = d.authTimeoutSecs;
    if (typeof authTimeout === "number" && Number.isInteger(authTimeout) && authTimeout >= MIN_AUTH_TIMEOUT_SECS && authTimeout <= MAX_AUTH_TIMEOUT_SECS) {
      useConnectivitySettingsStore.setState({ authTimeoutSecs: authTimeout });
    }
    if (DETACHED_TTL_HOURS.includes(d.detachedTtlHours as DetachedTtlHours)) {
      useConnectivitySettingsStore.setState({ detachedTtlHours: d.detachedTtlHours });
    }
    if (isDetectedPortsMode(d.detectedPorts)) {
      useConnectivitySettingsStore.setState({ detectedPorts: d.detectedPorts });
    }
    const forwardPorts = normalizePortList(d.forwardPorts);
    if (forwardPorts !== null) useConnectivitySettingsStore.setState({ forwardPorts });
    if (d.locale && SUPPORTED_LOCALES.some((l) => l.value === d.locale)) {
      useLocaleStore.getState().setLocale(d.locale);
    }
    if (TIME_FORMATS.includes(d.timeFormat as TimeFormat)) {
      useLocaleStore.getState().setTimeFormat(d.timeFormat as TimeFormat);
    }
    const proxy = normalizeGlobalProxy(d.proxy);
    if (proxy) useConnectivitySettingsStore.setState({ proxy });
    if (d.clocks && typeof d.clocks === "object" && remoteApplyTimestamp() !== null) {
      useAppSettingsTimestampStore.getState().adoptClocks(d.clocks);
    }
    if (overrides) await invoke("plugin_registry_save", { overrides }).catch(() => {});
  },

  merge: mergeAppSettings,

  getTimestamp(): string {
    return useAppSettingsTimestampStore.getState().updatedAt;
  },

  touch(path?: string): void {
    useAppSettingsTimestampStore.getState().touch(path ? leavesOf(path) : undefined);
  },

  describe(): string {
    const { preferredShell } = useTerminalSettingsStore.getState();
    return preferredShell
      ? i18n.t("importExport.userData.describe.appSettingsShell", { shell: preferredShell })
      : i18n.t("importExport.userData.describe.appSettingsDefault");
  },
};
