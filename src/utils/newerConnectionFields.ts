import type { Connection } from "@/types";

const KNOWN_FIELDS = new Set<string>(Object.keys({
  id: true, name: true, host: true, port: true, username: true, auth_type: true, tags: true,
  created_at: true, last_used_at: true, distro: true, icon: true, identity_id: true, key_id: true,
  folder_id: true, vault_id: true, jump_hosts: true, env_vars: true, ssh_agent: true, agent_forwarding: true,
  legacy_algorithms: true, pre_command: true, post_command: true, pre_snippet_id: true,
  post_snippet_id: true, ask_vars_each_time: true, pre_command_mode: true, login_scripts: true, login_steps: true, terminal_encoding: true, pinned: true,
  ping_disabled: true, share_connection: true, shell_integration: true, keepalive_preset: true,
  auth_timeout_secs: true, detected_ports: true, forward_ports: true, persist_session: true, proxy: true, connection_type: true, ftp_secure: true, webdav_url: true,
  web_secure: true, database: true, vnc: true, rdp: true, rdp_gateway: true, local: true, port_knock: true, netbird: true, wake_on_lan: true, notes: true,
  serial_port: true, serial_baud: true, serial_data_bits: true, serial_parity: true,
  serial_stop_bits: true, serial_flow_control: true, serial_auto_reconnect: true, telnet_local_echo: true, updated_at: true,
  deleted_at: true, sort_key: true, clocks: true,
} satisfies Record<keyof Connection, true>));

/** Fields a newer version saved on the host, to write back unchanged. */
export function newerConnectionFields(c: Connection | undefined): Record<string, unknown> {
  if (!c) return {};
  return Object.fromEntries(Object.entries(c).filter(([key]) => !KNOWN_FIELDS.has(key)));
}
