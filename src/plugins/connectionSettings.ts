// The per-host settings plugins and agents can set, beyond the fields every
// connection has. No imports by value: the MCP bundle pulls this in.
import type { ConnectionFormData } from "@/types";

/** Make something run on the host or on this machine: writing one needs host:exec. */
export const EXECUTING_SETTINGS = [
  "pre_command", "post_command", "pre_snippet_id", "post_snippet_id", "login_scripts", "env_vars", "proxy",
] as const;

/** May hold a secret, so no read verb returns them. */
export const WRITE_ONLY_SETTINGS = ["env_vars", "login_scripts", "notes"] as const;

export const CONNECTION_SETTING_KEYS = [
  ...EXECUTING_SETTINGS,
  "notes", "key_id", "ask_vars_each_time", "terminal_encoding", "agent_forwarding", "legacy_algorithms",
  "shell_integration", "persist_session", "share_connection", "keepalive_preset", "auth_timeout_secs",
  "detected_ports", "forward_ports", "ping_disabled", "port_knock", "wake_on_lan", "icon", "pinned",
] as const;

export type ConnectionSettingKey = (typeof CONNECTION_SETTING_KEYS)[number];

/** null puts a setting back to its default. */
export type PluginConnectionSettings = { [K in ConnectionSettingKey]?: ConnectionFormData[K] | null };

export function applyConnectionSettings(base: ConnectionFormData, settings: PluginConnectionSettings = {}): ConnectionFormData {
  const next: Record<string, unknown> = { ...base };
  for (const [key, value] of Object.entries(settings)) {
    if (!(CONNECTION_SETTING_KEYS as readonly string[]).includes(key)) throw new Error(`Unknown connection setting "${key}"`);
    next[key] = value ?? undefined;
  }
  return next as unknown as ConnectionFormData;
}

export const runsSomething = (settings: PluginConnectionSettings = {}): boolean =>
  EXECUTING_SETTINGS.some((key) => settings[key] !== undefined);

export function readableSettings(conn: object): PluginConnectionSettings {
  const hidden: readonly string[] = WRITE_ONLY_SETTINGS;
  const record = conn as Record<string, unknown>;
  return Object.fromEntries(
    CONNECTION_SETTING_KEYS.filter((k) => !hidden.includes(k) && record[k] != null).map((k) => [k, record[k]]),
  );
}
