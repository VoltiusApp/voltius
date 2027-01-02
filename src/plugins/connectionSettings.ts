// The per-host settings plugins and agents can set, beyond the fields every
// connection has. No imports by value: the MCP bundle pulls this in.
import type { ConnectionFormData, ConnectionType, LoginScript } from "@/types";

/** The host types a plugin or agent can create. */
export const PLUGIN_CONNECTION_TYPES = ["ssh", "database", "telnet", "ftp", "web", "vnc", "rdp"] as const satisfies readonly ConnectionType[];
export type PluginConnectionType = (typeof PLUGIN_CONNECTION_TYPES)[number];

/** What a new host of a type starts with, and what null puts back. */
export const TYPE_DEFAULTS: { [T in ConnectionType]?: Partial<ConnectionFormData> } = { web: { web_secure: true } };

/** Make something run on the host or on this machine, or lend the host the user's SSH agent. */
const EXECUTING_SETTINGS = [
  "pre_command", "post_command", "pre_snippet_id", "post_snippet_id", "login_scripts", "env_vars", "proxy",
  "agent_forwarding",
] as const;

/** Open listening ports on this machine. */
const PORT_SETTINGS = ["detected_ports", "forward_ports"] as const;

/** May hold a secret, so no read verb returns them. */
export const WRITE_ONLY_SETTINGS = ["env_vars", "login_scripts", "notes"] as const;

/** Exist on one type of host only. */
const ONE_TYPE_SETTINGS = ["telnet_local_echo", "ftp_secure", "web_secure", "vnc", "rdp"] as const;

export const CONNECTION_SETTING_KEYS = [
  ...EXECUTING_SETTINGS, ...PORT_SETTINGS,
  "notes", "key_id", "ask_vars_each_time", "terminal_encoding", "legacy_algorithms",
  "shell_integration", "persist_session", "share_connection", "keepalive_preset", "auth_timeout_secs",
  "ping_disabled", "port_knock", "wake_on_lan", "icon", "pinned",
  ...ONE_TYPE_SETTINGS,
] as const;

export type ConnectionSettingKey = (typeof CONNECTION_SETTING_KEYS)[number];

/** null puts a setting back to its default. */
export type PluginConnectionSettings = { [K in ConnectionSettingKey]?: ConnectionFormData[K] | null };

const ANY_TYPE: readonly ConnectionSettingKey[] = ["notes", "icon", "pinned", "ping_disabled"];
const ROUTE: readonly ConnectionSettingKey[] = ["proxy", "port_knock", "wake_on_lan"];

/** All that the host form saves for these types. */
const TYPE_SETTINGS: { [T in ConnectionType]?: readonly ConnectionSettingKey[] } = {
  telnet: [...ANY_TYPE, ...ROUTE, "telnet_local_echo", "terminal_encoding", "login_scripts"],
  ftp: [...ANY_TYPE, "ftp_secure"],
  web: [...ANY_TYPE, "web_secure"],
  vnc: [...ANY_TYPE, ...ROUTE, "vnc"],
  rdp: [...ANY_TYPE, ...ROUTE, "rdp"],
};

const takes = (type: ConnectionType, key: ConnectionSettingKey): boolean =>
  TYPE_SETTINGS[type]?.includes(key) ?? !(ONE_TYPE_SETTINGS as readonly ConnectionSettingKey[]).includes(key);

/** Why this input doesn't fit the type of host it is for. */
export function misfit(type: ConnectionType = "ssh", input: {
  auth_type?: unknown; identity_id?: unknown; jump_hosts?: readonly unknown[]; settings?: PluginConnectionSettings;
}): string | undefined {
  if (TYPE_SETTINGS[type] && input.auth_type === "key") return `${type} hosts sign in with a password, not a key`;
  if ((type === "ftp" || type === "web") && (input.identity_id || input.jump_hosts?.length)) {
    return `${type} hosts take no identity and no jump hosts`;
  }
  const { settings = {} } = input;
  const key = CONNECTION_SETTING_KEYS.find((k) => settings[k] != null && !takes(type, k));
  return key && `${key} does not apply to ${type} hosts`;
}

const overlay = (saved: object | undefined, given: object) =>
  Object.fromEntries(Object.entries({ ...saved, ...given }).filter(([, value]) => value !== ""));

export function applyConnectionSettings(base: ConnectionFormData, settings: PluginConnectionSettings = {}): ConnectionFormData {
  const next: Record<string, unknown> = { ...base };
  for (const [key, value] of Object.entries(settings)) {
    if (!(CONNECTION_SETTING_KEYS as readonly string[]).includes(key)) throw new Error(`Unknown connection setting "${key}"`);
    if (value === undefined) continue;
    if (key === "login_scripts") {
      // The plugin could read a saved password back from the terminal it was typed into.
      if ((value as LoginScript[] | null)?.some((s) => s.source)) {
        throw new Error("login_scripts can only send text, not a saved value");
      }
      next.login_steps = undefined;
    }
    if (key === "pre_command" || key === "pre_snippet_id") {
      // A command written here must run even on a host that follows the global one;
      // a null clears the marker so the host falls back to its remaining fields.
      next.pre_command_mode = value == null ? undefined : "custom";
    }
    if ((key === "vnc" || key === "rdp") && value) {
      next[key] = overlay(base[key], value as object);
      continue;
    }
    const defaults: Record<string, unknown> = TYPE_DEFAULTS[base.connection_type ?? "ssh"] ?? {};
    // An absent icon keeps the saved one; only an empty string clears it.
    next[key] = value ?? defaults[key] ?? (key === "icon" ? "" : undefined);
  }
  return next as unknown as ConnectionFormData;
}

/** The permissions writing these settings takes, beyond connections:write. */
export function settingPermissions(settings: PluginConnectionSettings = {}): string[] {
  const writes = (keys: readonly ConnectionSettingKey[]) => keys.some((key) => settings[key] !== undefined);
  return [
    ...(writes(EXECUTING_SETTINGS) ? ["host:exec"] : []),
    ...(writes(PORT_SETTINGS) ? ["port_forwarding:write"] : []),
  ];
}

export function readableSettings(conn: object): PluginConnectionSettings {
  const hidden: readonly string[] = WRITE_ONLY_SETTINGS;
  const record = conn as Record<string, unknown>;
  const type = (record.connection_type ?? "ssh") as ConnectionType;
  return Object.fromEntries(
    CONNECTION_SETTING_KEYS.filter((k) => !hidden.includes(k) && takes(type, k) && record[k] != null).map((k) => [k, record[k]]),
  );
}
