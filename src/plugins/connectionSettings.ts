// The per-host settings plugins and agents can set, beyond the fields every
// connection has. No imports by value: the MCP bundle pulls this in.
import type { ConnectionFormData, LoginScript } from "@/types";

/** Make something run on the host or on this machine, or lend the host the user's SSH agent. */
const EXECUTING_SETTINGS = [
  "pre_command", "post_command", "pre_snippet_id", "post_snippet_id", "login_scripts", "env_vars", "proxy",
  "agent_forwarding",
] as const;

/** Open listening ports on this machine. */
const PORT_SETTINGS = ["detected_ports", "forward_ports"] as const;

/** May hold a secret, so no read verb returns them. */
export const WRITE_ONLY_SETTINGS = ["env_vars", "login_scripts", "notes"] as const;

export const CONNECTION_SETTING_KEYS = [
  ...EXECUTING_SETTINGS, ...PORT_SETTINGS,
  "notes", "key_id", "ask_vars_each_time", "terminal_encoding", "legacy_algorithms",
  "shell_integration", "persist_session", "share_connection", "keepalive_preset", "auth_timeout_secs",
  "ping_disabled", "port_knock", "wake_on_lan", "icon", "pinned",
] as const;

export type ConnectionSettingKey = (typeof CONNECTION_SETTING_KEYS)[number];

/** null puts a setting back to its default. */
export type PluginConnectionSettings = { [K in ConnectionSettingKey]?: ConnectionFormData[K] | null };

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
    // An absent icon keeps the saved one; only an empty string clears it.
    next[key] = value ?? (key === "icon" ? "" : undefined);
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
  return Object.fromEntries(
    CONNECTION_SETTING_KEYS.filter((k) => !hidden.includes(k) && record[k] != null).map((k) => [k, record[k]]),
  );
}
