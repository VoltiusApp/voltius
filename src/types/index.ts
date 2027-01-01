import type { KeepalivePreset } from "@/utils/keepalive";
import type { DetectedPortsMode } from "@/utils/detectedPorts";
import type { BackendErrorCode } from "@/services/backendErrors";
import type { IdentityPickIssue } from "@/services/credentialPlan";

export type AuthType = "password" | "key";

/** Where a new vault object starts: a folder and the vault that holds it. */
export interface NewObjectPlacement {
  folderId: string;
  vaultId: string;
}

export interface Folder {
  id: string;
  name: string;
  created_at: string;
  parent_folder_id?: string;
  object_type: string;
  vault_id: string;
  color?: string;
  icon?: string;
  pinned?: boolean;
  updated_at: string;
  deleted_at?: string;
  sort_key?: string;
  clocks: Record<string, string>;
}

export interface FolderFormData {
  name: string;
  parent_folder_id?: string;
  object_type: string;
  vault_id?: string;
  color?: string;
  icon?: string;
  pinned?: boolean;
}

export interface SshKey {
  id: string;
  name?: string;
  key_type?: string;
  /** OpenSSH certificate (`*-cert.pub`) for this key, signed by a CA the servers trust. */
  certificate?: string;
  tags: string[];
  created_at: string;
  folder_id?: string;
  vault_id: string;
  pinned?: boolean;
  updated_at: string;
  deleted_at?: string;
  sort_key?: string;
  clocks: Record<string, string>;
}

export interface SshKeyFormData {
  name?: string;
  key_type?: string;
  certificate?: string;
  tags: string[];
  folder_id?: string;
  vault_id?: string;
  pinned?: boolean;
}

export interface Identity {
  id: string;
  name?: string;
  username: string;
  key_id?: string;
  tags: string[];
  created_at: string;
  folder_id?: string;
  vault_id: string;
  pinned?: boolean;
  updated_at: string;
  deleted_at?: string;
  sort_key?: string;
  clocks: Record<string, string>;
}

export interface IdentityFormData {
  name?: string;
  username: string;
  key_id?: string;
  tags: string[];
  folder_id?: string;
  vault_id?: string;
  pinned?: boolean;
}

export interface JumpHost {
  id: string;
  // Live reference to a managed connection. Host/port/username/credentials are
  // resolved dynamically from this connection at use time — see resolveJumpHosts.
  connection_id: string;
  // Snapshot fields, kept only as a fallback when the referenced connection is
  // missing (deleted) or for jump hosts imported from external formats (e.g.
  // Termius) that have no managed connection. Not written for managed references.
  host?: string;
  port?: number;
  username?: string;
  identity_id?: string;
}

export interface EnvVar {
  id: string;
  key: string;
  value: string;
}

export type CustomProxyMode = "socks5" | "http" | "https";
export type ProxyMode = "direct" | "system" | CustomProxyMode;

/** Wake-on-LAN for a host that sleeps. `broadcast` is an IP address (the local network's when unset). */
export interface WakeOnLanSettings {
  mac: string;
  broadcast?: string;
  port?: number;
  /** Send the packet before every connect, then wait `wait_secs`. */
  on_connect?: boolean;
  wait_secs?: number;
}

export interface PortKnockSettings {
  enabled: boolean;
  delay_ms?: number;
  settle_ms?: number;
  window_secs?: number;
}

/** Public device-flow settings from the NetBird administrator. */
export interface NetbirdSettings {
  issuer: string;
  client_id: string;
  scope: string;
  audience: string;
  token_type: "access_token" | "id_token";
  /** SHA256 fingerprint of the peer's SSH host key, checked before any token is sent. */
  fingerprint: string;
}

export interface ProxyOverride {
  mode: ProxyMode;
  host?: string;
  port?: number;
  username?: string;
  /**
   * OpenSSH's `ProxyCommand`, run on this device to reach the host. Takes
   * precedence over `mode`, which stays `direct` so versions without proxy
   * commands connect directly instead of failing to read the host.
   */
  command?: string;
}

export type ConnectionType = "ssh" | "serial" | "ftp" | "webdav" | "web" | "database" | "vnc" | "rdp" | "telnet" | "local";

/** A Telnet host's local echo override; unset follows the server. */
export type TelnetLocalEcho = "on" | "off";

/** The session types whose terminal talks to a transport of its own. */
export type TerminalTransport = "ssh" | "local" | "serial" | "telnet";

export type DatabaseEngine = "postgres" | "mysql" | "mariadb" | "mssql" | "sqlite";
export type DatabaseTlsMode = "verify" | "no_verify" | "disable";
export type DatabaseEnvironment = "development" | "staging" | "production";

export interface DatabaseSettings {
  engine: DatabaseEngine;
  database?: string;
  tls_mode?: DatabaseTlsMode;
  ca_pem?: string;
  /** Its private key is a secret of the host (`key:<id>`), never stored here. */
  client_cert_pem?: string;
  read_only?: boolean;
  environment?: DatabaseEnvironment;
  sqlite_path?: string;
  /** Reached on the container's current address, looked up on the last jump host at connect time. */
  container?: DatabaseContainer;
  /** Absent on a host saved before the setting: only its own database. */
  show_all_databases?: boolean;
  shown_databases?: string[];
}

export interface VncSettings {
  view_only?: boolean;
}

/** A local terminal: shell to start, working directory, and a command typed after startup. */
export interface LocalSettings {
  /** Shell path; unset uses the app's preferred shell. */
  shell?: string;
  /** Working directory; unset starts in the home directory. Supports `~` and `$HOME`. */
  cwd?: string;
  /** Typed into the shell once it starts, e.g. a tmux attach command. */
  startup_command?: string;
}

export interface RdpSettings {
  domain?: string;
  kdc?: string;
  view_only?: boolean;
}

export interface RdpGateway {
  /** host[:port], 443 when no port is given. */
  host: string;
  /** Signs in to the gateway instead of the host's own credentials. */
  identity_id?: string;
}

/** Signs in with the SSH agent of the device that connects, not with a stored key. */
export interface SshAgentLogin {
  /** `algorithm base64` of the key to use; unset offers what the agent holds. */
  key?: string;
}

export interface DatabaseContainer {
  name: string;
  runtime: ContainerEngine;
  port: number;
}

/** What a login script types instead of its own text: a value saved with the host (`secret` is one kept
 *  encrypted for that script alone), or nothing but the Enter key. */
export type LoginScriptSource = "username" | "password" | "secret" | "enter";

/** One Tabby-style login script: wait for output matching `expect`, then send `send`. */
export interface LoginScript {
  id: string;
  /** Case-sensitive regular expression; empty sends right after the connection opens. */
  expect: string;
  /** Saved as plain text; empty when `source` says what to send. */
  send: string;
  source?: LoginScriptSource;
}

/** Where a host's session pre-command comes from: the global default, or its own fields. */
export type HostCommandMode = "inherit" | "custom";

export interface Connection {
  id: string;
  name?: string;
  host: string;
  port: number;
  username: string;
  auth_type: AuthType;
  tags: string[];
  created_at: string;
  last_used_at: string | null;
  distro?: string;
  icon?: string;
  identity_id?: string;
  key_id?: string;
  folder_id?: string;
  vault_id: string;
  jump_hosts?: JumpHost[];
  env_vars?: EnvVar[];
  ssh_agent?: SshAgentLogin;
  agent_forwarding?: boolean;
  legacy_algorithms?: boolean;
  pre_command?: string;
  post_command?: string;
  pre_snippet_id?: string;
  /** `inherit` runs the global session pre-command; absent on a host saved before it existed. */
  pre_command_mode?: HostCommandMode;
  post_snippet_id?: string;
  ask_vars_each_time?: boolean;
  login_scripts?: LoginScript[];
  /** The whole list instead of `login_scripts`, once one of them has a `source`; see `loginScriptFields`. */
  login_steps?: LoginScript[];
  terminal_encoding?: string;
  pinned?: boolean;
  ping_disabled?: boolean;
  /** New tabs reuse a connection another tab of this host holds (ControlMaster). */
  share_connection?: boolean;
  shell_integration?: boolean;
  keepalive_preset?: KeepalivePreset;
  auth_timeout_secs?: number;
  detected_ports?: DetectedPortsMode;
  forward_ports?: string;
  persist_session?: boolean;
  proxy?: ProxyOverride;
  connection_type?: ConnectionType;
  ftp_secure?: boolean;
  webdav_url?: string;
  web_secure?: boolean;
  database?: DatabaseSettings;
  vnc?: VncSettings;
  rdp?: RdpSettings;
  rdp_gateway?: RdpGateway;
  /** Local terminal settings. */
  local?: LocalSettings;
  port_knock?: PortKnockSettings;
  netbird?: NetbirdSettings;
  wake_on_lan?: WakeOnLanSettings;
  notes?: string;
  serial_port?: string;
  serial_baud?: number;
  serial_data_bits?: number;
  serial_parity?: string;
  serial_stop_bits?: number;
  serial_flow_control?: string;
  serial_auto_reconnect?: boolean;
  /** Telnet only: overrides the negotiated local echo; unset follows the server. */
  telnet_local_echo?: TelnetLocalEcho;
  updated_at: string;
  deleted_at?: string;
  sort_key?: string;
  clocks: Record<string, string>;
}

export interface ConnectionFormData {
  name?: string;
  host?: string;
  port?: number;
  username?: string;
  auth_type?: AuthType;
  tags: string[];
  identity_id?: string;
  key_id?: string;
  folder_id?: string;
  vault_id?: string;
  jump_hosts?: JumpHost[];
  env_vars?: EnvVar[];
  ssh_agent?: SshAgentLogin;
  agent_forwarding?: boolean;
  legacy_algorithms?: boolean;
  pre_command?: string;
  post_command?: string;
  pre_snippet_id?: string;
  /** `inherit` runs the global session pre-command; absent on a host saved before it existed. */
  pre_command_mode?: HostCommandMode;
  post_snippet_id?: string;
  ask_vars_each_time?: boolean;
  login_scripts?: LoginScript[];
  /** The whole list instead of `login_scripts`, once one of them has a `source`; see `loginScriptFields`. */
  login_steps?: LoginScript[];
  terminal_encoding?: string;
  distro?: string;
  icon?: string;
  pinned?: boolean;
  ping_disabled?: boolean;
  /** New tabs reuse a connection another tab of this host holds (ControlMaster). */
  share_connection?: boolean;
  shell_integration?: boolean;
  keepalive_preset?: KeepalivePreset;
  auth_timeout_secs?: number;
  detected_ports?: DetectedPortsMode;
  forward_ports?: string;
  persist_session?: boolean;
  proxy?: ProxyOverride;
  connection_type?: ConnectionType;
  ftp_secure?: boolean;
  webdav_url?: string;
  web_secure?: boolean;
  database?: DatabaseSettings;
  vnc?: VncSettings;
  rdp?: RdpSettings;
  rdp_gateway?: RdpGateway;
  local?: LocalSettings;
  port_knock?: PortKnockSettings;
  netbird?: NetbirdSettings;
  wake_on_lan?: WakeOnLanSettings;
  notes?: string;
  serial_port?: string;
  serial_baud?: number;
  serial_data_bits?: number;
  serial_parity?: string;
  serial_stop_bits?: number;
  serial_flow_control?: string;
  serial_auto_reconnect?: boolean;
  /** Telnet only: overrides the negotiated local echo; unset follows the server. */
  telnet_local_echo?: TelnetLocalEcho;
}

export interface KnownHost {
  id: string;
  host: string;
  port: number;
  fingerprint: string;
  name?: string;
  vault_id: string;
  created_at: string;
  updated_at: string;
  deleted_at?: string;
  key_type?: string;
  learned?: boolean;
  clocks: Record<string, string>;
}

export interface SerialConnectParams {
  sessionId: string;
  port: string;
  baud: number;
  dataBits?: number;
  parity?: string;
  stopBits?: number;
  flowControl?: string;
}

export type SerialLine = "dtr" | "rts";

export type SerialLines = Record<SerialLine, boolean>;

export type IdentitySaveAs = "pick" | "vault-default";

/** Overlay-supplied auth; a field left undefined resolves from the host's stored config. */
export interface ConnectRetryOverride {
  username?: string;
  identityId?: string | null;
  keyId?: string | null;
  password?: string;
  privateKey?: string;
  passphrase?: string;
  saveAs?: IdentitySaveAs;
}

export type TailscaleAuth = { state: "authenticating" } | { state: "verify"; url: string; banner: string; autoOpen: boolean };

export interface NetbirdChallenge {
  verificationUri: string;
  userCode: string;
}

export interface TerminalSession {
  /** Browser check for the current SSH attempt. Never persisted. */
  tailscaleAuth?: TailscaleAuth;
  id: string;
  connectionId: string;
  connectionName: string;
  /** User-given tab name. Unset falls back to connectionName (see sessionLabel). */
  title?: string;
  status: "connecting" | "connected" | "disconnected" | "error";
  /** SSH only: persistence (remote tmux/screen) was active at connect time. */
  persist?: boolean;
  /** The multiplexer session exists on the host (a connect succeeded, or the
   * session came from restore/join). Reconnects then attach-only — they must
   * never recreate a dead session; only a fresh initial connect creates. */
  everConnected?: boolean;
  type: "ssh" | "local" | "multiplayer" | "serial" | "telnet" | "web" | "database" | "desktop" | "editor";
  /** Editor only: the terminal whose files it edits; it closes with that terminal. */
  editorFor?: string;
  errorMessage?: string;
  /** Set when the failure was the vault itself, so the overlay can offer to unlock
   * rather than ask for credentials. The message is translated and cannot be matched. */
  errorCode?: BackendErrorCode;
  /** The values that came with `errorCode`, e.g. the exact proxy command a device refused. */
  errorParams?: Record<string, string>;
  /** NetBird device code for the current SSH attempt. Never persisted. */
  netbirdChallenge?: NetbirdChallenge;
  identityPick?: IdentityPickIssue;
  skipIdentityPick?: boolean;
  connectedUsername?: string;
  /** Why the auto-reconnect loop is holding off: no network, or past its fast retries. */
  reconnectWait?: "offline" | "slow";
  encoding?: string;
  localShell?: string;
  /** Local saved host only: tracked directory used when the host sets no cwd. Not part of trust. */
  localFallbackCwd?: string;
  /** Local only: a non-shell command tab (e.g. the local sftp client). Never snapshot-restored. */
  localCommand?: string;
  localArgs?: string[];
  serialConfig?: SerialConnectParams;
  /** Serial only: DTR/RTS as last set on the currently open port. */
  serialLines?: SerialLines;
  /** Serial only, ephemeral sessions: the auto-reconnect preference has no
   * connection to live on, so it is held here for the session's lifetime. */
  autoReconnect?: boolean;
  /** Serial only: port typed at quick-connect time, prefilled into the config overlay. */
  initialSerialPort?: string;
  containerExec?: ContainerExec;
  /** Web only: the page the tab shows. */
  webUrl?: string;
  /** Web only: the page's icon as a `data:` URL, once fetched. */
  webIcon?: string;
  locked?: boolean;
}

/** `lxcVmid`: the docker daemon runs inside that LXC. */
export type ContainerEngine = "docker" | "podman";

export type ContainerTarget =
  | { kind: "docker"; containerId: string; lxcVmid?: number; engine?: ContainerEngine }
  | { kind: "lxc"; vmid: number }
  | { kind: "kubernetes"; namespace: string; pod: string; container: string; lxcVmid?: number };

export type ContainerExec = ContainerTarget & { parentSessionId: string };

export interface KubernetesPodRef {
  namespace: string;
  pod: string;
  container: string;
}

/** A vault option for context menu move/copy actions. id is the stored team ID or "personal". */
export interface VaultOption {
  id: string;
  name: string;
}

export type TransferEndpoint = "local" | "remote";
export type TransferMode = "copy" | "move";
export type TransferConflict = "overwrite" | "skip" | "fail";

export type SnippetStep =
  | { kind: "script"; content: string }
  | {
      kind: "transfer";
      from: TransferEndpoint;
      to: TransferEndpoint;
      from_path: string;
      to_path: string;
      is_dir: boolean;
      mode: TransferMode;
      on_conflict: TransferConflict;
    }
  | { kind: "snippet"; snippet_id: string };

/** Marks a snippet as a saved database query; `connection_id` absent means every database host. */
export interface SnippetDatabaseScope {
  connection_id?: string;
  database?: string;
}

/** A tag in one vault, as common ones like "prod" exist in several. */
export interface SnippetTargetTag {
  tag: string;
  /** The snippet's own vault when absent. */
  vault_id?: string;
}

/** Saved hosts of a snippet: those listed plus those carrying one of the tags. Absent means it asks each time. */
export interface SnippetTargets {
  connection_ids: string[];
  tags: SnippetTargetTag[];
  /** Runs without a terminal and shows one result per host. */
  background?: boolean;
}

export interface Snippet {
  id: string;
  name: string;
  steps: SnippetStep[];
  description?: string;
  database?: SnippetDatabaseScope;
  targets?: SnippetTargets;
  tags: string[];
  folder_id?: string;
  favorite: boolean;
  only_for_connection_tags: string[];
  only_for_distros: string[];
  created_at: string;
  updated_at: string;
  deleted_at?: string;
  vault_id: string;
  sort_key?: string;
  clocks: Record<string, string>;
}

export interface SnippetFormData {
  name: string;
  steps: SnippetStep[];
  description?: string;
  database?: SnippetDatabaseScope;
  targets?: SnippetTargets;
  tags: string[];
  folder_id?: string;
  favorite: boolean;
  only_for_connection_tags: string[];
  only_for_distros: string[];
  vault_id?: string;
}

export type TunnelType = "local" | "remote" | "dynamic";

export interface PortForwardingRule {
  id: string;
  name: string;
  local_port: number;
  remote_port: number;
  remote_host: string;
  tunnel_type: TunnelType;
  bind_host: string;
  target_host: string;
  description?: string;
  connection_ids: string[];
  folder_id?: string;
  vault_id: string;
  created_at: string;
  updated_at: string;
  deleted_at?: string;
  sort_key?: string;
  clocks: Record<string, string>;
}

export interface PortForwardingRuleFormData {
  name: string;
  local_port: number;
  remote_port: number;
  remote_host: string;
  tunnel_type: TunnelType;
  bind_host: string;
  target_host: string;
  description?: string;
  connection_ids: string[];
  folder_id?: string;
  vault_id?: string;
}

export type TunnelOrigin =
  | { type: "auto" }
  | { type: "detected" }
  | { type: "ad_hoc" }
  | { type: "rule"; rule_id: string; rule_name: string };

export type TunnelState = "active" | { error: string };

export interface ActiveTunnel {
  id: string;
  tunnel_type: TunnelType;
  local_port: number;
  remote_port: number;
  remote_host: string;
  bind_host?: string;
  target_host?: string;
  origin: TunnelOrigin;
  state: TunnelState;
  bytes_transferred: number;
  /** null/undefined = unknown, not "nothing listening". */
  remote_listening?: boolean | null;
}
