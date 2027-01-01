import { TOGGLE_DEFS } from "@/stores/toggleDefs";

export interface SettingKeyDef {
  /** Dotted path into the bundle; the first segment is the handler key. */
  id: string;
  labelKey: string;
  /** A property of the machine, not of the person: not synced unless the user opts in. */
  deviceScoped?: boolean;
  /** A second path within the section that holds part of the value while it syncs, with its own clock. */
  alsoAt?: string;
}

// Only leaves a user can plausibly want to pin to one device belong here.
// A domain with no entry is controlled by its domain toggle alone.
const HAND_WRITTEN: SettingKeyDef[] = [
  {
    id: "appSettings.terminal.preferredShell",
    labelKey: "settings.sync.settingKey.preferredShell",
    // A filesystem path that is wrong on another OS by construction.
    deviceScoped: true,
  },
  { id: "appSettings.terminal.cursorStyle", labelKey: "settings.terminal.cursorStyle.title" },
  {
    id: "appSettings.terminal.keywordRules",
    labelKey: "settings.terminal.keywordHighlight.title",
    // Regex rules. Versions that don't know them would turn the patterns into lower-case keywords.
    alsoAt: "terminal.keywordPatterns",
  },
  { id: "appSettings.terminal.extraKeys", labelKey: "settings.terminal.extraKeys.title" },
  { id: "appSettings.sftp.autoRefreshIntervalMs", labelKey: "settings.sftp.filePanel.refreshInterval.title" },
  { id: "appSettings.plugins.overrides", labelKey: "settings.sync.settingKey.pluginOverrides" },
  { id: "appSettings.keepalivePreset", labelKey: "settings.hosts.keepalive.title" },
  { id: "appSettings.preCommand", labelKey: "settings.sync.settingKey.preCommand" },
  { id: "appSettings.authTimeoutSecs", labelKey: "settings.hosts.authTimeout.title" },
  { id: "appSettings.detachedTtlHours", labelKey: "settings.hosts.detachedTtl.durationTitle" },
  { id: "appSettings.detectedPorts", labelKey: "settings.portForwarding.detectedPorts.title" },
  { id: "appSettings.forwardPorts", labelKey: "settings.portForwarding.forwardPorts.title" },
  {
    id: "appSettings.locale",
    labelKey: "settings.appearance.language.title",
    // Each saved account carries its own copy, so a synced locale flips the UI on every switch.
    deviceScoped: true,
  },
  { id: "appSettings.timeFormat", labelKey: "settings.appearance.timeFormat.title" },
  {
    id: "appSettings.proxy",
    labelKey: "settings.hosts.proxy.title",
    // The network a machine sits on, not a preference about the app.
    deviceScoped: true,
  },
  {
    id: "themes.location",
    labelKey: "settings.sync.settingKey.themeLocation",
    // Where the person physically is, not a preference about the app.
    deviceScoped: true,
  },
];

export const SETTING_KEYS: SettingKeyDef[] = [
  ...HAND_WRITTEN,
  ...Object.entries(TOGGLE_DEFS).map(([id, def]) => ({
    id: `appSettings.toggles.${id}`,
    labelKey: def.labelKey,
  })),
];

const BY_ID = new Map(SETTING_KEYS.map((k) => [k.id, k]));

export function settingKey(id: string): SettingKeyDef | undefined {
  return BY_ID.get(id);
}

export function domainOf(id: string): string {
  return id.slice(0, id.indexOf("."));
}

/** The path within the section's data, i.e. the id minus its domain. */
export function relPath(id: string): string {
  return id.slice(id.indexOf(".") + 1);
}

/** Every path within the section's data that holds a part of this setting. */
export function relPaths({ id, alsoAt }: SettingKeyDef): string[] {
  return alsoAt ? [relPath(id), alsoAt] : [relPath(id)];
}

export function keysForDomain(domain: string): SettingKeyDef[] {
  return SETTING_KEYS.filter((k) => domainOf(k.id) === domain);
}

/** Held back only by the registry default, with no explicit choice from the user. */
export function isDeviceScopedDefault(id: string, overrides: Record<string, boolean>): boolean {
  return overrides[id] === undefined && !!settingKey(id)?.deviceScoped;
}
