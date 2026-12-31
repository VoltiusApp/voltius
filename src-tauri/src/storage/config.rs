use crate::commands::raw_entities::RawEntityFile;
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::fs;
use std::path::PathBuf;
use std::sync::OnceLock;

pub const APP_IDENTIFIER: &str = "com.voltius.app";

/// Overrides the base config directory. Set once at startup on platforms where
/// `dirs::config_dir()` doesn't resolve to writable, app-scoped storage — most
/// importantly Android, where it falls back to an unwritable cwd ("/"). When
/// set, `config_dir()` uses this instead. See `set_config_dir`.
static CONFIG_DIR_OVERRIDE: OnceLock<PathBuf> = OnceLock::new();

/// Pin the base config directory (e.g. to Tauri's `app_data_dir()` on Android).
/// Must be called before any storage access; later calls are ignored.
#[cfg(target_os = "android")]
pub fn set_config_dir(dir: PathBuf) {
    let _ = CONFIG_DIR_OVERRIDE.set(dir);
}

fn default_folder_object_type() -> String {
    "connection".to_string()
}
fn default_personal() -> String {
    "personal".to_string()
}
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq, Default)]
#[serde(rename_all = "snake_case")]
pub enum AuthType {
    #[default]
    Password,
    Key,
}

#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub enum ConnectionType {
    #[default]
    Ssh,
    Serial,
    Ftp,
    Webdav,
    /// A web UI (HTTP/HTTPS) opened in a webview instead of a terminal.
    Web,
    Database,
    Vnc,
    Rdp,
    /// A plaintext Telnet terminal (RFC 854), for equipment without SSH.
    Telnet,
    /// A terminal on this computer, running a local shell.
    Local,
    /// A type from a newer version, written back unchanged so a save never turns it into SSH.
    Other(String),
}

impl ConnectionType {
    const KNOWN: [Self; 10] = [
        Self::Ssh,
        Self::Serial,
        Self::Ftp,
        Self::Webdav,
        Self::Web,
        Self::Database,
        Self::Vnc,
        Self::Rdp,
        Self::Telnet,
        Self::Local,
    ];

    pub fn as_str(&self) -> &str {
        match self {
            Self::Ssh => "ssh",
            Self::Serial => "serial",
            Self::Ftp => "ftp",
            Self::Webdav => "webdav",
            Self::Web => "web",
            Self::Database => "database",
            Self::Vnc => "vnc",
            Self::Rdp => "rdp",
            Self::Telnet => "telnet",
            Self::Local => "local",
            Self::Other(s) => s,
        }
    }
}

impl Serialize for ConnectionType {
    fn serialize<S: serde::Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        serializer.serialize_str(self.as_str())
    }
}

impl<'de> Deserialize<'de> for ConnectionType {
    fn deserialize<D: serde::Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        let s = String::deserialize(deserializer)?;
        if s.is_empty() {
            return Err(serde::de::Error::custom("empty connection_type"));
        }
        Ok(Self::KNOWN
            .into_iter()
            .find(|known| known.as_str() == s)
            .unwrap_or(Self::Other(s)))
    }
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
pub struct VncSettings {
    #[serde(default)]
    pub view_only: bool,
}

/// A local terminal: the shell to start, where to start it, and an optional
/// command typed into the shell once its first prompt appears.
#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
pub struct LocalSettings {
    /// Shell path; unset uses the app's preferred shell.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub shell: Option<String>,
    /// Working directory; unset starts in the user's home directory.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cwd: Option<String>,
    /// Typed into the interactive shell after it starts (a tmux attach, for example).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub startup_command: Option<String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
pub struct RdpSettings {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub domain: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub kdc: Option<String>,
    #[serde(default)]
    pub view_only: bool,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
pub struct RdpGateway {
    /// host[:port], 443 when no port is given.
    pub host: String,
    /// Signs in to the gateway instead of the host's own credentials.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub identity_id: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct DatabaseSettings {
    pub engine: voltius_db::Engine,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub database: Option<String>,
    #[serde(default)]
    pub tls_mode: voltius_db::TlsMode,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ca_pem: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub client_cert_pem: Option<String>,
    #[serde(default)]
    pub read_only: bool,
    /// development, staging or production.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub environment: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub sqlite_path: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub container: Option<crate::docker::discover::ContainerRef>,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub show_all_databases: bool,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub shown_databases: Vec<String>,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum ProxyMode {
    Direct,
    System,
    Socks5,
    Http,
    Https,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct ProxyOverride {
    pub mode: ProxyMode,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub host: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub port: Option<u16>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub username: Option<String>,
    /// OpenSSH's `ProxyCommand`. Takes precedence over `mode`, which versions
    /// without proxy commands fall back to (always `direct` beside a command).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub command: Option<String>,
}

/// Signs in with the SSH agent of the device that connects, not with a stored key.
#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
pub struct SshAgentLogin {
    /// `algorithm base64` of the key to use; unset offers what the agent holds.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub key: Option<String>,
}

/// Wake-on-LAN for a host that sleeps: the magic packet goes out from the
/// host's form, and before every connect when `on_connect` is set.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct WakeOnLan {
    pub mac: String,
    /// Broadcast IP address; the local network's (255.255.255.255) when unset.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub broadcast: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub port: Option<u16>,
    #[serde(default)]
    pub on_connect: bool,
    /// Seconds to give the host after the packet before dialing it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub wait_secs: Option<u64>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct PortKnock {
    pub enabled: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub delay_ms: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub settle_ms: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub window_secs: Option<u64>,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum NetbirdTokenType {
    AccessToken,
    IdToken,
}

/// Public device-flow settings from the NetBird administrator; the token is never stored.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct NetbirdSsh {
    pub issuer: String,
    pub client_id: String,
    #[serde(default)]
    pub scope: String,
    #[serde(default)]
    pub audience: String,
    pub token_type: NetbirdTokenType,
    pub fingerprint: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct JumpHost {
    pub id: String,
    pub connection_id: String,
    // Snapshot fields, optional. Host/port/username/credentials are resolved
    // dynamically from `connection_id` at use time; these remain only as a
    // fallback for deleted connections or jump hosts imported from external
    // formats that have no managed connection.
    #[serde(default)]
    pub host: Option<String>,
    #[serde(default)]
    pub port: Option<u16>,
    #[serde(default)]
    pub username: Option<String>,
    #[serde(default)]
    pub identity_id: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct EnvVar {
    pub id: String,
    pub key: String,
    pub value: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Folder {
    pub id: String,
    pub name: String,
    pub created_at: String,
    #[serde(default)]
    pub parent_folder_id: Option<String>,
    #[serde(default = "default_folder_object_type")]
    pub object_type: String,
    #[serde(default = "default_personal")]
    pub vault_id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pinned: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub color: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub icon: Option<String>,
    pub updated_at: String,
    pub deleted_at: Option<String>,
    /// Per-field LWW clocks: field_name → RFC3339 timestamp of last write.
    /// "__deleted__" key tracks when the entity was soft-deleted.
    pub clocks: HashMap<String, String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub sort_key: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct FolderFormData {
    pub name: String,
    #[serde(default)]
    pub parent_folder_id: Option<String>,
    #[serde(default = "default_folder_object_type")]
    pub object_type: String,
    #[serde(default)]
    pub vault_id: Option<String>,
    #[serde(default)]
    pub pinned: Option<bool>,
    #[serde(default)]
    pub color: Option<String>,
    #[serde(default)]
    pub icon: Option<String>,
}

/// One Tabby-style login script: wait for output matching `expect`, then send `send`.
#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
pub struct LoginScript {
    #[serde(default)]
    pub id: String,
    /// Case-sensitive regular expression; empty sends right after the connection opens.
    #[serde(default)]
    pub expect: String,
    #[serde(default)]
    pub send: String,
    /// What to send instead of `send`: `username`, `password`, `secret` or `enter`. A plain string,
    /// so a value from a newer version doesn't make the whole file unreadable.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Connection {
    pub id: String,
    #[serde(default)]
    pub name: Option<String>,
    #[serde(default)]
    pub host: String,
    #[serde(default)]
    pub port: u16,
    #[serde(default)]
    pub username: String,
    #[serde(default)]
    pub auth_type: AuthType,
    pub tags: Vec<String>,
    pub created_at: String,
    pub last_used_at: Option<String>,
    #[serde(default)]
    pub distro: Option<String>,
    #[serde(default)]
    pub icon: Option<String>,
    #[serde(default)]
    pub identity_id: Option<String>,
    #[serde(default)]
    pub key_id: Option<String>,
    #[serde(default)]
    pub folder_id: Option<String>,
    #[serde(default = "default_personal")]
    pub vault_id: String,
    #[serde(default)]
    pub jump_hosts: Vec<JumpHost>,
    #[serde(default)]
    pub env_vars: Vec<EnvVar>,
    #[serde(default)]
    pub agent_forwarding: bool,
    /// Allow weak legacy SSH algorithms (e.g. legacy Cisco IOS) for this host.
    #[serde(default)]
    pub legacy_algorithms: bool,
    #[serde(default)]
    pub pre_command: Option<String>,
    #[serde(default)]
    pub post_command: Option<String>,
    #[serde(default)]
    pub pre_snippet_id: Option<String>,
    /// `inherit` runs the global pre-command; absent on a host saved before it existed.
    #[serde(default)]
    pub pre_command_mode: Option<String>,
    #[serde(default)]
    pub post_snippet_id: Option<String>,
    #[serde(default)]
    pub ask_vars_each_time: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub login_scripts: Option<Vec<LoginScript>>,
    /// The whole list instead of `login_scripts`, once one of them has a `source`. 0.100 and older
    /// would drop the source and press Enter at the password prompt; an unknown field they only keep.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub login_steps: Option<Vec<LoginScript>>,
    #[serde(default)]
    pub terminal_encoding: Option<String>,
    #[serde(default)]
    pub pinned: bool,
    #[serde(default)]
    pub ping_disabled: bool,
    /// New tabs of this host open their shell on a connection another tab already
    /// holds (OpenSSH's ControlMaster), instead of dialing and signing in again.
    #[serde(default)]
    pub share_connection: bool,
    /// Per-host shell-integration override. None inherits the global toggle;
    /// Some(true) forces it on, Some(false) off. Mirrors `persist_session`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub shell_integration: Option<bool>,
    /// Per-host keepalive preset; None inherits the global setting.
    #[serde(default)]
    pub keepalive_preset: Option<String>,
    /// Per-host authentication timeout in seconds; None inherits the global setting.
    #[serde(default)]
    pub auth_timeout_secs: Option<u32>,
    /// Per-host detected-ports mode; None inherits the global setting.
    #[serde(default)]
    pub detected_ports: Option<String>,
    /// Ports and ranges the `selected` mode forwards; None uses the global list.
    #[serde(default)]
    pub forward_ports: Option<String>,
    /// Per-host session persistence override. None inherits the global setting.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub persist_session: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub proxy: Option<ProxyOverride>,
    /// Plain knock settings; the port sequence lives in the secret store.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub port_knock: Option<PortKnock>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub netbird: Option<NetbirdSsh>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub wake_on_lan: Option<WakeOnLan>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ssh_agent: Option<SshAgentLogin>,
    #[serde(default)]
    pub connection_type: ConnectionType,
    #[serde(default)]
    pub serial_port: Option<String>,
    #[serde(default)]
    pub serial_baud: Option<u32>,
    #[serde(default)]
    pub serial_data_bits: Option<u8>,
    #[serde(default)]
    pub serial_parity: Option<String>,
    #[serde(default)]
    pub serial_stop_bits: Option<u8>,
    #[serde(default)]
    pub serial_flow_control: Option<String>,
    pub serial_auto_reconnect: Option<bool>,
    /// Telnet only: "on" or "off" overrides the negotiated local echo; unset follows the server.
    #[serde(default)]
    pub telnet_local_echo: Option<String>,
    /// FTP only: use explicit FTPS (AUTH TLS) instead of plain FTP.
    #[serde(default)]
    pub ftp_secure: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub webdav_url: Option<String>,
    /// Web only: use HTTPS instead of HTTP.
    #[serde(default)]
    pub web_secure: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub database: Option<DatabaseSettings>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub vnc: Option<VncSettings>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub rdp: Option<RdpSettings>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub rdp_gateway: Option<RdpGateway>,
    /// Local terminal settings (shell, working directory, startup command).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub local: Option<LocalSettings>,
    /// Free-form user notes for this host (reminders, maintenance windows, …).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub notes: Option<String>,
    pub updated_at: String,
    pub deleted_at: Option<String>,
    pub clocks: HashMap<String, String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub sort_key: Option<String>,
    /// Fields from a newer version, written back unchanged.
    #[serde(flatten)]
    pub extra: serde_json::Map<String, serde_json::Value>,
}

#[derive(Debug, Deserialize)]
pub struct ConnectionFormData {
    #[serde(default)]
    pub name: Option<String>,
    #[serde(default)]
    pub host: String,
    #[serde(default)]
    pub port: u16,
    #[serde(default)]
    pub username: String,
    #[serde(default)]
    pub auth_type: AuthType,
    #[serde(default)]
    pub tags: Vec<String>,
    #[serde(default)]
    pub identity_id: Option<String>,
    #[serde(default)]
    pub key_id: Option<String>,
    #[serde(default)]
    pub folder_id: Option<String>,
    /// None = keep existing vault on update, defaults to "personal" on create
    #[serde(default)]
    pub vault_id: Option<String>,
    #[serde(default)]
    pub jump_hosts: Vec<JumpHost>,
    #[serde(default)]
    pub env_vars: Vec<EnvVar>,
    #[serde(default)]
    pub agent_forwarding: bool,
    #[serde(default)]
    pub legacy_algorithms: bool,
    #[serde(default)]
    pub pre_command: Option<String>,
    #[serde(default)]
    pub post_command: Option<String>,
    #[serde(default)]
    pub pre_snippet_id: Option<String>,
    /// `inherit` runs the global pre-command; absent on a host saved before it existed.
    #[serde(default)]
    pub pre_command_mode: Option<String>,
    #[serde(default)]
    pub post_snippet_id: Option<String>,
    #[serde(default)]
    pub ask_vars_each_time: bool,
    #[serde(default)]
    pub login_scripts: Option<Vec<LoginScript>>,
    #[serde(default)]
    pub login_steps: Option<Vec<LoginScript>>,
    #[serde(default)]
    pub terminal_encoding: Option<String>,
    #[serde(default)]
    pub distro: Option<String>,
    #[serde(default)]
    pub icon: Option<String>,
    #[serde(default)]
    pub pinned: bool,
    #[serde(default)]
    pub ping_disabled: bool,
    /// New tabs of this host open their shell on a connection another tab already
    /// holds (OpenSSH's ControlMaster), instead of dialing and signing in again.
    #[serde(default)]
    pub share_connection: bool,
    #[serde(default)]
    pub shell_integration: Option<bool>,
    #[serde(default)]
    pub keepalive_preset: Option<String>,
    #[serde(default)]
    pub auth_timeout_secs: Option<u32>,
    #[serde(default)]
    pub detected_ports: Option<String>,
    #[serde(default)]
    pub forward_ports: Option<String>,
    #[serde(default)]
    pub persist_session: Option<bool>,
    #[serde(default)]
    pub proxy: Option<ProxyOverride>,
    #[serde(default)]
    pub port_knock: Option<PortKnock>,
    #[serde(default)]
    pub netbird: Option<NetbirdSsh>,
    #[serde(default)]
    pub wake_on_lan: Option<WakeOnLan>,
    #[serde(default)]
    pub ssh_agent: Option<SshAgentLogin>,
    #[serde(default)]
    pub connection_type: ConnectionType,
    #[serde(default)]
    pub serial_port: Option<String>,
    #[serde(default)]
    pub serial_baud: Option<u32>,
    #[serde(default)]
    pub serial_data_bits: Option<u8>,
    #[serde(default)]
    pub serial_parity: Option<String>,
    #[serde(default)]
    pub serial_stop_bits: Option<u8>,
    #[serde(default)]
    pub serial_flow_control: Option<String>,
    pub serial_auto_reconnect: Option<bool>,
    /// Telnet only: "on" or "off" overrides the negotiated local echo; unset follows the server.
    #[serde(default)]
    pub telnet_local_echo: Option<String>,
    #[serde(default)]
    pub ftp_secure: bool,
    #[serde(default)]
    pub webdav_url: Option<String>,
    #[serde(default)]
    pub web_secure: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub database: Option<DatabaseSettings>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub vnc: Option<VncSettings>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub rdp: Option<RdpSettings>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub rdp_gateway: Option<RdpGateway>,
    #[serde(default)]
    pub local: Option<LocalSettings>,
    #[serde(default)]
    pub notes: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Identity {
    pub id: String,
    #[serde(default)]
    pub name: Option<String>,
    pub username: String,
    #[serde(default)]
    pub key_id: Option<String>,
    #[serde(default)]
    pub tags: Vec<String>,
    pub created_at: String,
    #[serde(default)]
    pub folder_id: Option<String>,
    #[serde(default = "default_personal")]
    pub vault_id: String,
    #[serde(default)]
    pub pinned: bool,
    pub updated_at: String,
    pub deleted_at: Option<String>,
    pub clocks: HashMap<String, String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub sort_key: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct IdentityFormData {
    #[serde(default)]
    pub name: Option<String>,
    pub username: String,
    #[serde(default)]
    pub key_id: Option<String>,
    #[serde(default)]
    pub tags: Vec<String>,
    #[serde(default)]
    pub folder_id: Option<String>,
    #[serde(default)]
    pub vault_id: Option<String>,
    #[serde(default)]
    pub pinned: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SshKey {
    pub id: String,
    #[serde(default)]
    pub name: Option<String>,
    #[serde(default)]
    pub key_type: Option<String>,
    /// The key's OpenSSH certificate (`*-cert.pub`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub certificate: Option<String>,
    #[serde(default)]
    pub tags: Vec<String>,
    pub created_at: String,
    #[serde(default)]
    pub folder_id: Option<String>,
    #[serde(default = "default_personal")]
    pub vault_id: String,
    #[serde(default)]
    pub pinned: bool,
    pub updated_at: String,
    pub deleted_at: Option<String>,
    pub clocks: HashMap<String, String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub sort_key: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct SshKeyFormData {
    #[serde(default)]
    pub name: Option<String>,
    #[serde(default)]
    pub key_type: Option<String>,
    #[serde(default)]
    pub certificate: Option<String>,
    #[serde(default)]
    pub tags: Vec<String>,
    #[serde(default)]
    pub folder_id: Option<String>,
    #[serde(default)]
    pub vault_id: Option<String>,
    #[serde(default)]
    pub pinned: bool,
}

// ─── Backward-compat migration ───────────────────────────────────────────────

/// Migrate an entity JSON object from the old `vault_ids: [...]` format
/// to the new `vault_id: "..."` format.  No-op if already migrated.
fn migrate_vault_id(obj: &mut serde_json::Map<String, serde_json::Value>) {
    if obj.contains_key("vault_id") {
        obj.remove("vault_ids");
        return;
    }
    let vault_id = obj
        .remove("vault_ids")
        .and_then(|v| match v {
            serde_json::Value::Array(arr) => arr
                .into_iter()
                .next()
                .and_then(|e| e.as_str().map(str::to_string)),
            serde_json::Value::String(s) => Some(s),
            _ => None,
        })
        .unwrap_or_else(|| "personal".to_string());
    obj.insert("vault_id".to_string(), serde_json::Value::String(vault_id));
}

/// Fold the old disable-only flag into the tri-state `shell_integration`.
/// `shell_integration_disabled: true` means force-off, so it becomes
/// `shell_integration: false`; legacy `false` meant "follow global", which is
/// absence. An existing `shell_integration` always wins, so this is idempotent.
fn migrate_shell_integration(obj: &mut serde_json::Map<String, serde_json::Value>) {
    let legacy = obj.remove("shell_integration_disabled");
    if obj.contains_key("shell_integration") {
        return;
    }
    if legacy == Some(serde_json::Value::Bool(true)) {
        obj.insert(
            "shell_integration".to_string(),
            serde_json::Value::Bool(false),
        );
    }
}

/// Drop legacy/invalid `auth_type`/`connection_type` strings so `#[serde(default)]`
/// supplies a valid enum variant instead of the record failing to deserialize
/// (which would silently drop it). New code only ever writes valid variants.
fn migrate_enum_fields(obj: &mut serde_json::Map<String, serde_json::Value>) {
    drop_unless_valid::<AuthType>(obj, "auth_type");
    drop_unless_valid::<ConnectionType>(obj, "connection_type");
}

/// A build without `ConnectionType::Database` loads a database connection as `ssh` and
/// syncs that back under the original clock (#1080). Saving keeps `database` settings only
/// for database connections, so settings under `ssh` come from that, or from a switch to
/// SSH merged with a later edit of the settings on another device. Both read as a database.
fn migrate_lost_database_type(obj: &mut serde_json::Map<String, serde_json::Value>) {
    let is_ssh = obj.get("connection_type").and_then(|v| v.as_str()) == Some("ssh");
    if is_ssh
        && obj
            .get("database")
            .is_some_and(|db| db.get("engine").is_some())
    {
        obj.insert("connection_type".into(), "database".into());
    }
}

fn drop_unless_valid<T: serde::de::DeserializeOwned>(
    obj: &mut serde_json::Map<String, serde_json::Value>,
    key: &str,
) {
    if obj
        .get(key)
        .is_some_and(|v| serde_json::from_value::<T>(v.clone()).is_err())
    {
        obj.remove(key);
    }
}

fn parse_with_migration<T: serde::de::DeserializeOwned>(data: &str) -> Result<Vec<T>, String> {
    let raw: Vec<serde_json::Value> = serde_json::from_str(data).map_err(|e| e.to_string())?;
    Ok(raw
        .into_iter()
        .filter_map(|mut v| {
            if let serde_json::Value::Object(ref mut map) = v {
                migrate_vault_id(map);
                migrate_shell_integration(map);
                migrate_enum_fields(map);
                migrate_lost_database_type(map);
            }
            serde_json::from_value(v).ok()
        })
        .collect())
}

// ─── File helpers ────────────────────────────────────────────────────────────

#[cfg(not(test))]
fn default_config_dir() -> PathBuf {
    dirs::config_dir()
        .unwrap_or_else(|| PathBuf::from("."))
        .join("voltius")
}

// Per test thread: libtest runs each test on its own thread, and the TempDir is removed when it exits.
#[cfg(test)]
fn default_config_dir() -> PathBuf {
    thread_local! {
        static DIR: tempfile::TempDir = tempfile::tempdir().expect("test config dir");
    }
    DIR.with(|d| d.path().to_path_buf())
}

/// `name` if it is a single path component that cannot leave its directory.
pub fn plain_leaf(name: &str) -> Option<&str> {
    let ok = !name.is_empty()
        && name != "."
        && name != ".."
        && !name.contains('/')
        && !name.contains('\\');
    ok.then_some(name)
}

pub fn app_data_dir() -> Result<PathBuf, String> {
    dirs::data_dir()
        .map(|d| d.join(APP_IDENTIFIER))
        .ok_or_else(|| "Failed to get app data dir".to_string())
}

pub fn config_dir_peek() -> PathBuf {
    match CONFIG_DIR_OVERRIDE.get() {
        Some(base) => base.clone(),
        None => default_config_dir(),
    }
}

pub fn config_dir() -> PathBuf {
    let dir = config_dir_peek();
    fs::create_dir_all(&dir).ok();
    dir
}

fn connections_file() -> PathBuf {
    config_dir().join("connections.json")
}
fn identities_file() -> PathBuf {
    config_dir().join("identities.json")
}
fn keys_file() -> PathBuf {
    config_dir().join("ssh_keys.json")
}
fn folders_file() -> PathBuf {
    config_dir().join("folders.json")
}
pub fn known_hosts_file() -> PathBuf {
    config_dir().join("known_hosts.json")
}
fn host_authorities_file() -> PathBuf {
    config_dir().join("host_authorities.json")
}

// ─── Generic JSON load/save ──────────────────────────────────────────────────

/// Renames a corrupt file aside so a later save can't overwrite the only copy.
fn side_band_corrupt_file(path: &std::path::Path) {
    let Some(name) = path.file_name().and_then(|n| n.to_str()) else {
        return;
    };
    let ts = chrono::Utc::now().format("%Y%m%d%H%M%S%3f");
    let corrupt = path.with_file_name(format!("{name}.corrupt-{ts}"));
    let _ = fs::rename(path, corrupt);
}

/// `T::default()` if `path` is absent; `Err` (never a silent empty value) if it
/// exists but can't be read or parsed.
fn load_json<T: serde::de::DeserializeOwned + Default>(path: PathBuf) -> Result<T, String> {
    if !path.exists() {
        return Ok(T::default());
    }
    let data =
        fs::read_to_string(&path).map_err(|e| format!("failed to read {}: {e}", path.display()))?;
    serde_json::from_str(&data).map_err(|e| {
        side_band_corrupt_file(&path);
        format!("failed to parse {}: {e}", path.display())
    })
}

/// Like [`load_json`] but applies the `vault_ids` → `vault_id` migration to
/// each record (see [`parse_with_migration`]).
fn load_json_migrated<T: serde::de::DeserializeOwned>(path: PathBuf) -> Result<Vec<T>, String> {
    if !path.exists() {
        return Ok(Vec::new());
    }
    let data =
        fs::read_to_string(&path).map_err(|e| format!("failed to read {}: {e}", path.display()))?;
    parse_with_migration(&data).map_err(|e| {
        side_band_corrupt_file(&path);
        format!("failed to parse {}: {e}", path.display())
    })
}

/// Pretty-print `value` as JSON and write it to `path`.
fn save_json<T: Serialize + ?Sized>(path: PathBuf, value: &T) -> Result<(), String> {
    let data = serde_json::to_string_pretty(value).map_err(|e| e.to_string())?;
    super::secrets::write_atomic(&path, data.as_bytes()).map_err(String::from)
}

pub fn load_connections() -> Result<Vec<Connection>, String> {
    load_json_migrated(connections_file())
}

pub fn save_connections(connections: &[Connection]) -> Result<(), String> {
    save_json(connections_file(), connections)
}

pub fn load_identities() -> Result<Vec<Identity>, String> {
    load_json_migrated(identities_file())
}

pub fn save_identities(identities: &[Identity]) -> Result<(), String> {
    save_json(identities_file(), identities)
}

pub fn load_keys() -> Result<Vec<SshKey>, String> {
    load_json_migrated(keys_file())
}

pub fn save_keys(keys: &[SshKey]) -> Result<(), String> {
    save_json(keys_file(), keys)
}

pub fn load_folders() -> Result<Vec<Folder>, String> {
    load_json(folders_file())
}

pub fn save_folders(folders: &[Folder]) -> Result<(), String> {
    save_json(folders_file(), folders)
}

// ─── Known Hosts ─────────────────────────────────────────────────────────────

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct KnownHost {
    pub id: String,
    pub host: String,
    pub port: u16,
    pub fingerprint: String,
    #[serde(default)]
    pub name: Option<String>,
    #[serde(default = "default_personal")]
    pub vault_id: String,
    pub created_at: String,
    pub updated_at: String,
    pub deleted_at: Option<String>,
    /// Deleted by a key replacement rather than by the user, so UpdateHostKeys may learn it again.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub retired: bool,
    /// SSH key algorithm, e.g. `ssh-ed25519`; unknown for TLS pins and entries not seen since.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub key_type: Option<String>,
    /// Added by UpdateHostKeys rather than accepted by the user.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub learned: bool,
    #[serde(default)]
    pub clocks: HashMap<String, String>,
}

pub fn load_known_hosts() -> Result<Vec<KnownHost>, String> {
    load_json(known_hosts_file())
}

pub fn save_known_hosts(entries: &[KnownHost]) -> Result<(), String> {
    save_json(known_hosts_file(), entries)
}

pub fn load_host_authorities() -> Result<Vec<crate::host_authorities::HostAuthority>, String> {
    load_json(host_authorities_file())
}

pub fn save_host_authorities(
    entries: &[crate::host_authorities::HostAuthority],
) -> Result<(), String> {
    save_json(host_authorities_file(), entries)
}

// ─── Snippets ────────────────────────────────────────────────────────────────

/// Only ever read: the legacy transfer step shape, migrated away on load.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum TransferDirection {
    Upload,
    Download,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum TransferEndpoint {
    Local,
    Remote,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum TransferMode {
    Copy,
    Move,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum TransferConflict {
    Overwrite,
    Skip,
    Fail,
}

fn default_transfer_mode() -> TransferMode {
    TransferMode::Copy
}

fn default_transfer_conflict() -> TransferConflict {
    TransferConflict::Overwrite
}

/// The symmetric transfer step the app produces. Deserializing goes through
/// [`TransferStepRaw`] so the legacy `{direction,local_path,remote_path}` shape
/// still loads; it is rewritten to from/to on the way in and never written back.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(from = "TransferStepRaw")]
pub struct TransferStep {
    pub from: TransferEndpoint,
    pub to: TransferEndpoint,
    pub from_path: String,
    pub to_path: String,
    pub is_dir: bool,
    pub mode: TransferMode,
    pub on_conflict: TransferConflict,
}

#[derive(Deserialize)]
struct TransferStepRaw {
    from: Option<TransferEndpoint>,
    to: Option<TransferEndpoint>,
    from_path: Option<String>,
    to_path: Option<String>,
    #[serde(default)]
    is_dir: bool,
    #[serde(default = "default_transfer_mode")]
    mode: TransferMode,
    #[serde(default = "default_transfer_conflict")]
    on_conflict: TransferConflict,
    direction: Option<TransferDirection>,
    local_path: Option<String>,
    remote_path: Option<String>,
}

impl From<TransferStepRaw> for TransferStep {
    fn from(raw: TransferStepRaw) -> Self {
        let upload = raw.direction != Some(TransferDirection::Download);
        let (legacy_from, legacy_to) = if upload {
            (raw.local_path.clone(), raw.remote_path.clone())
        } else {
            (raw.remote_path.clone(), raw.local_path.clone())
        };
        let (legacy_from_end, legacy_to_end) = if upload {
            (TransferEndpoint::Local, TransferEndpoint::Remote)
        } else {
            (TransferEndpoint::Remote, TransferEndpoint::Local)
        };
        Self {
            from: raw.from.unwrap_or(legacy_from_end),
            to: raw.to.unwrap_or(legacy_to_end),
            from_path: raw.from_path.or(legacy_from).unwrap_or_default(),
            to_path: raw.to_path.or(legacy_to).unwrap_or_default(),
            is_dir: raw.is_dir,
            mode: raw.mode,
            on_conflict: raw.on_conflict,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum SnippetStep {
    Script { content: String },
    Transfer(TransferStep),
    Snippet { snippet_id: String },
}

/// Marks a snippet as a saved database query; no `connection_id` means every database host.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct SnippetDatabaseScope {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub connection_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub database: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SnippetTargetTag {
    pub tag: String,
    /// The snippet's own vault when absent.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub vault_id: Option<String>,
}

/// The hosts a snippet runs on in one click; absent means it asks each time.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct SnippetTargets {
    #[serde(default)]
    pub connection_ids: Vec<String>,
    #[serde(default)]
    pub tags: Vec<SnippetTargetTag>,
    /// Runs without a terminal and shows one result per host.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub background: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Snippet {
    pub id: String,
    pub name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub content: Option<String>,
    #[serde(default)]
    pub steps: Vec<SnippetStep>,
    #[serde(default)]
    pub description: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub database: Option<SnippetDatabaseScope>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub targets: Option<SnippetTargets>,
    #[serde(default)]
    pub tags: Vec<String>,
    #[serde(default)]
    pub folder_id: Option<String>,
    #[serde(default)]
    pub favorite: bool,
    #[serde(default)]
    pub only_for_connection_tags: Vec<String>,
    #[serde(default)]
    pub only_for_distros: Vec<String>,
    pub created_at: String,
    pub updated_at: String,
    pub deleted_at: Option<String>,
    #[serde(default = "default_personal")]
    pub vault_id: String,
    pub clocks: HashMap<String, String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub sort_key: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct SnippetFormData {
    pub name: String,
    #[serde(default)]
    pub steps: Vec<SnippetStep>,
    #[serde(default)]
    pub description: Option<String>,
    #[serde(default)]
    pub database: Option<SnippetDatabaseScope>,
    #[serde(default)]
    pub targets: Option<SnippetTargets>,
    #[serde(default)]
    pub tags: Vec<String>,
    #[serde(default)]
    pub folder_id: Option<String>,
    #[serde(default)]
    pub favorite: bool,
    #[serde(default)]
    pub only_for_connection_tags: Vec<String>,
    #[serde(default)]
    pub only_for_distros: Vec<String>,
    #[serde(default)]
    pub vault_id: Option<String>,
}

// ─── Port Forwarding Rules ────────────────────────────────────────────────────

fn default_localhost() -> String {
    "127.0.0.1".to_string()
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq, Default)]
#[serde(rename_all = "snake_case")]
pub enum TunnelType {
    #[default]
    Local,
    Remote,
    Dynamic,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PortForwardingRule {
    pub id: String,
    pub name: String,
    pub local_port: u16,
    pub remote_port: u16,
    #[serde(default = "default_localhost")]
    pub remote_host: String,
    #[serde(default)]
    pub tunnel_type: TunnelType,
    /// Listener address: on the server for remote tunnels, on this machine otherwise (default 127.0.0.1)
    #[serde(default = "default_localhost")]
    pub bind_host: String,
    /// Remote tunnels: local target host reached from this machine (default 127.0.0.1)
    #[serde(default = "default_localhost")]
    pub target_host: String,
    #[serde(default)]
    pub description: Option<String>,
    /// Which SSH connections this rule applies to (empty = all)
    #[serde(default)]
    pub connection_ids: Vec<String>,
    #[serde(default)]
    pub folder_id: Option<String>,
    #[serde(default = "default_personal")]
    pub vault_id: String,
    pub created_at: String,
    pub updated_at: String,
    pub deleted_at: Option<String>,
    pub clocks: HashMap<String, String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub sort_key: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct PortForwardingRuleFormData {
    pub name: String,
    pub local_port: u16,
    pub remote_port: u16,
    #[serde(default = "default_localhost")]
    pub remote_host: String,
    #[serde(default)]
    pub tunnel_type: TunnelType,
    #[serde(default = "default_localhost")]
    pub bind_host: String,
    #[serde(default = "default_localhost")]
    pub target_host: String,
    #[serde(default)]
    pub description: Option<String>,
    #[serde(default)]
    pub connection_ids: Vec<String>,
    #[serde(default)]
    pub folder_id: Option<String>,
    #[serde(default)]
    pub vault_id: Option<String>,
}

fn port_forwarding_rules_file() -> PathBuf {
    config_dir().join("port_forwarding_rules.json")
}

pub fn load_port_forwarding_rules() -> Result<Vec<PortForwardingRule>, String> {
    load_json_migrated(port_forwarding_rules_file())
}

pub fn save_port_forwarding_rules(rules: &[PortForwardingRule]) -> Result<(), String> {
    save_json(port_forwarding_rules_file(), rules)
}

/// Kept as raw JSON: the frontend owns the record shape and its CRDT stamps.
pub fn load_raw_entities(file: RawEntityFile) -> Result<Vec<serde_json::Value>, String> {
    load_json(config_dir().join(file.file_name()))
}

pub fn save_raw_entities(file: RawEntityFile, items: &[serde_json::Value]) -> Result<(), String> {
    save_json(config_dir().join(file.file_name()), items)
}

type SuppressedPorts = BTreeMap<String, BTreeSet<u16>>;

// Device-local on purpose: absent from the sync file lists.
fn pf_suppressed_ports_file() -> PathBuf {
    config_dir().join("pf_suppressed_ports.json")
}

pub fn load_pf_suppressed_ports(connection_id: &str) -> Result<BTreeSet<u16>, String> {
    let mut all: SuppressedPorts = load_json(pf_suppressed_ports_file())?;
    Ok(all.remove(connection_id).unwrap_or_default())
}

pub fn set_pf_port_suppressed(
    connection_id: &str,
    port: u16,
    suppressed: bool,
) -> Result<(), String> {
    static WRITE: std::sync::Mutex<()> = std::sync::Mutex::new(());
    let _guard = WRITE.lock().unwrap_or_else(|e| e.into_inner());
    let mut all: SuppressedPorts = load_json(pf_suppressed_ports_file())?;
    let ports = all.entry(connection_id.to_string()).or_default();
    let changed = if suppressed {
        ports.insert(port)
    } else {
        ports.remove(&port)
    };
    if !changed {
        return Ok(());
    }
    if ports.is_empty() {
        all.remove(connection_id);
    }
    save_json(pf_suppressed_ports_file(), &all)
}

fn snippets_file() -> PathBuf {
    config_dir().join("snippets.json")
}

fn migrate_snippet_steps(s: &mut Snippet) {
    if s.content.is_none() {
        return;
    }
    // Legacy record carrying `content`: fold it into steps if none exist yet.
    let content = s.content.take().unwrap_or_default();
    if s.steps.is_empty() {
        s.steps = vec![SnippetStep::Script { content }];
    }
    if let Some(c) = s.clocks.remove("content") {
        s.clocks.entry("steps".to_string()).or_insert(c);
    }
}

pub fn load_snippets() -> Result<Vec<Snippet>, String> {
    let mut snippets: Vec<Snippet> = load_json_migrated(snippets_file())?;
    let needs = snippets.iter().any(|s| s.content.is_some());
    for s in snippets.iter_mut() {
        migrate_snippet_steps(s);
    }
    if needs {
        let _ = save_snippets(&snippets);
    }
    Ok(snippets)
}

pub fn save_snippets(snippets: &[Snippet]) -> Result<(), String> {
    save_json(snippets_file(), snippets)
}

// ─── Snippet folders ──────────────────────────────────────────────────────────

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SnippetFolder {
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub parent_id: Option<String>,
    #[serde(default)]
    pub color: Option<String>,
    #[serde(default)]
    pub icon: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pinned: Option<bool>,
    pub created_at: String,
    pub updated_at: String,
    pub deleted_at: Option<String>,
    #[serde(default = "default_personal")]
    pub vault_id: String,
    pub clocks: HashMap<String, String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub sort_key: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct SnippetFolderFormData {
    pub name: String,
    #[serde(default)]
    pub parent_id: Option<String>,
    #[serde(default)]
    pub color: Option<String>,
    #[serde(default)]
    pub icon: Option<String>,
    #[serde(default)]
    pub pinned: Option<bool>,
    #[serde(default)]
    pub vault_id: Option<String>,
}

fn snippet_folders_file() -> PathBuf {
    config_dir().join("snippet_folders.json")
}

pub fn load_snippet_folders() -> Result<Vec<SnippetFolder>, String> {
    load_json_migrated(snippet_folders_file())
}

pub fn save_snippet_folders(folders: &[SnippetFolder]) -> Result<(), String> {
    save_json(snippet_folders_file(), folders)
}

#[cfg(test)]
#[allow(clippy::disallowed_methods)]
mod tests {
    use super::*;
    use serde::de::DeserializeOwned;

    #[test]
    fn app_identifier_matches_tauri_conf() {
        let conf: serde_json::Value =
            serde_json::from_str(include_str!("../../tauri.conf.json")).unwrap();
        assert_eq!(conf["identifier"], APP_IDENTIFIER);
    }

    /// Asserts that `value` survives a JSON serialize → deserialize → serialize
    /// cycle unchanged. Compares `serde_json::Value`s (not strings) so that
    /// `HashMap` clock ordering does not make the assertion flaky.
    fn assert_json_round_trip<T: Serialize + DeserializeOwned>(value: &T) {
        let v1 = serde_json::to_value(value).expect("serialize");
        let back: T = serde_json::from_value(v1.clone()).expect("deserialize");
        let v2 = serde_json::to_value(&back).expect("re-serialize");
        assert_eq!(v1, v2);
    }

    #[test]
    fn settings_without_the_new_fields_still_load() {
        let s: DatabaseSettings =
            serde_json::from_str(r#"{"engine":"postgres","database":"shop"}"#).unwrap();
        assert!(!s.show_all_databases);
        assert!(s.shown_databases.is_empty());
        let v = serde_json::to_value(&s).unwrap();
        assert!(v.get("show_all_databases").is_none() && v.get("shown_databases").is_none());
    }

    #[test]
    fn database_visibility_round_trips() {
        let s: DatabaseSettings = serde_json::from_str(
            r#"{"engine":"postgres","show_all_databases":true,"shown_databases":["billing"]}"#,
        )
        .unwrap();
        assert!(s.show_all_databases);
        assert_eq!(s.shown_databases, vec!["billing".to_string()]);
        assert_json_round_trip(&s);
    }

    #[test]
    fn shell_integration_migration_folds_the_legacy_disable_flag() {
        let cases = [
            // legacy force-off -> tri-state off
            (r#"{"shell_integration_disabled":true}"#, Some(false)),
            // legacy false meant "follow global" -> inherit
            (r#"{"shell_integration_disabled":false}"#, None),
            (r#"{}"#, None),
            // already migrated, and the new field wins over a stale legacy one
            (r#"{"shell_integration":true}"#, Some(true)),
            (
                r#"{"shell_integration":true,"shell_integration_disabled":true}"#,
                Some(true),
            ),
        ];
        for (input, want) in cases {
            let mut obj = match serde_json::from_str(input).expect("json") {
                serde_json::Value::Object(m) => m,
                _ => unreachable!(),
            };
            migrate_shell_integration(&mut obj);
            let got = obj.get("shell_integration").and_then(|v| v.as_bool());
            assert_eq!(got, want, "input {input}");
            assert!(
                !obj.contains_key("shell_integration_disabled"),
                "legacy key must not survive: {input}"
            );
        }
    }

    #[test]
    fn transfer_step_accepts_the_shape_the_app_sends() {
        let json = r#"{"kind":"transfer","from":"remote","to":"local",
            "from_path":"/srv/app.log","to_path":"/tmp/app.log","is_dir":false,
            "mode":"move","on_conflict":"skip"}"#;
        let step: SnippetStep = serde_json::from_str(json).expect("deserialize");
        let SnippetStep::Transfer(t) = step else {
            panic!("wrong variant");
        };
        assert_eq!(t.from, TransferEndpoint::Remote);
        assert_eq!(t.to, TransferEndpoint::Local);
        assert_eq!(t.from_path, "/srv/app.log");
        assert_eq!(t.to_path, "/tmp/app.log");
        assert_eq!(t.mode, TransferMode::Move);
        assert_eq!(t.on_conflict, TransferConflict::Skip);
    }

    #[test]
    fn transfer_step_migrates_the_legacy_direction_shape() {
        let cases = [
            (
                r#"{"kind":"transfer","direction":"upload","local_path":"/l","remote_path":"/r","is_dir":true}"#,
                TransferEndpoint::Local,
                TransferEndpoint::Remote,
                "/l",
                "/r",
                true,
            ),
            (
                r#"{"kind":"transfer","direction":"download","local_path":"/l","remote_path":"/r","is_dir":false}"#,
                TransferEndpoint::Remote,
                TransferEndpoint::Local,
                "/r",
                "/l",
                false,
            ),
        ];
        for (json, from, to, from_path, to_path, is_dir) in cases {
            let step: SnippetStep = serde_json::from_str(json).expect("deserialize");
            let SnippetStep::Transfer(t) = step else {
                panic!("wrong variant");
            };
            assert_eq!((t.from, t.to), (from, to), "{json}");
            assert_eq!((&t.from_path[..], &t.to_path[..]), (from_path, to_path));
            assert_eq!(t.is_dir, is_dir);
            // a legacy step had no mode/conflict: it copied and overwrote
            assert_eq!(t.mode, TransferMode::Copy);
            assert_eq!(t.on_conflict, TransferConflict::Overwrite);
        }
    }

    #[test]
    fn transfer_step_writes_back_only_the_new_shape() {
        let step: SnippetStep = serde_json::from_str(
            r#"{"kind":"transfer","direction":"upload","local_path":"/l","remote_path":"/r"}"#,
        )
        .expect("deserialize");
        let v = serde_json::to_value(&step).expect("serialize");
        assert_eq!(v["kind"], "transfer");
        assert_eq!(v["from_path"], "/l");
        assert!(v.get("direction").is_none());
        assert!(v.get("local_path").is_none());
        assert_json_round_trip(&step);
    }

    fn clocks() -> HashMap<String, String> {
        let mut c = HashMap::new();
        c.insert("name".to_string(), "2026-01-01T00:00:00Z".to_string());
        c.insert("host".to_string(), "2026-01-02T00:00:00Z".to_string());
        c
    }

    fn sample_connection() -> Connection {
        Connection {
            id: "conn-1".into(),
            name: Some("web".into()),
            host: "example.com".into(),
            port: 22,
            username: "root".into(),
            auth_type: AuthType::Key,
            tags: vec!["prod".into(), "eu".into()],
            created_at: "2026-01-01T00:00:00Z".into(),
            last_used_at: Some("2026-01-05T00:00:00Z".into()),
            distro: Some("ubuntu".into()),
            icon: Some("server".into()),
            identity_id: Some("id-1".into()),
            key_id: Some("key-1".into()),
            folder_id: Some("folder-1".into()),
            vault_id: "team".into(),
            jump_hosts: vec![JumpHost {
                id: "jh-1".into(),
                connection_id: "c-9".into(),
                host: Some("bastion".into()),
                port: Some(2222),
                username: Some("jump".into()),
                identity_id: Some("id-2".into()),
            }],
            env_vars: vec![EnvVar {
                id: "ev-1".into(),
                key: "TERM".into(),
                value: "xterm".into(),
            }],
            agent_forwarding: true,
            legacy_algorithms: false,
            pre_command: Some("echo hi".into()),
            post_command: Some("echo bye".into()),
            pre_snippet_id: None,
            pre_command_mode: Some("custom".into()),
            post_snippet_id: None,
            ask_vars_each_time: false,
            login_scripts: None,
            login_steps: None,
            terminal_encoding: Some("utf-8".into()),
            pinned: true,
            ping_disabled: false,
            share_connection: false,
            shell_integration: None,
            keepalive_preset: None,
            auth_timeout_secs: None,
            detected_ports: None,
            forward_ports: None,
            persist_session: None,
            proxy: None,
            port_knock: None,
            netbird: None,
            wake_on_lan: None,
            ssh_agent: None,
            connection_type: ConnectionType::Ssh,
            serial_port: Some("/dev/ttyU0".into()),
            serial_baud: Some(9600),
            serial_data_bits: Some(8),
            serial_parity: Some("none".into()),
            serial_stop_bits: Some(1),
            serial_flow_control: Some("none".into()),
            serial_auto_reconnect: Some(true),
            telnet_local_echo: None,
            ftp_secure: false,
            webdav_url: None,
            web_secure: false,
            database: None,
            vnc: None,
            rdp: None,
            rdp_gateway: None,
            local: None,
            notes: Some("maintenance window: Sat".into()),
            updated_at: "2026-01-02T00:00:00Z".into(),
            deleted_at: None,
            clocks: clocks(),
            sort_key: None,
            extra: Default::default(),
        }
    }

    #[test]
    fn connection_row_without_port_knock_loads_as_none() {
        let mut row = serde_json::to_value(sample_connection()).unwrap();
        assert!(row.as_object_mut().unwrap().remove("port_knock").is_none());
        let loaded: Connection = serde_json::from_value(row).unwrap();
        assert_eq!(loaded.port_knock, None);
    }

    #[test]
    fn database_settings_round_trip_with_defaults() {
        let mut row = serde_json::to_value(sample_connection()).unwrap();
        assert!(row.get("database").is_none());
        row["connection_type"] = "database".into();
        row["database"] = serde_json::json!({ "engine": "mysql", "read_only": true });
        let loaded: Connection = serde_json::from_value(row).unwrap();
        assert_eq!(loaded.connection_type, ConnectionType::Database);
        let db = loaded.database.clone().unwrap();
        assert_eq!(db.engine, voltius_db::Engine::Mysql);
        assert_eq!(db.tls_mode, voltius_db::TlsMode::Verify);
        assert!(db.read_only);
        assert_eq!(db.database, None);

        let out = serde_json::to_value(&loaded).unwrap();
        assert_eq!(out["connection_type"], "database");
        assert_eq!(out["database"]["tls_mode"], "verify");
        assert!(out["database"].get("sqlite_path").is_none());
        assert!(out["database"].get("container").is_none());
        assert!(out["database"].get("client_cert_pem").is_none());
        let again: Connection = serde_json::from_value(out).unwrap();
        assert_eq!(again.database, loaded.database);
    }

    #[test]
    fn a_container_target_round_trips() {
        let mut row = serde_json::to_value(sample_connection()).unwrap();
        row["connection_type"] = "database".into();
        row["database"] = serde_json::json!({
            "engine": "postgres",
            "container": { "name": "orders-db", "runtime": "docker", "port": 5432 }
        });
        let loaded: Connection = serde_json::from_value(row).unwrap();
        let container = loaded.database.clone().unwrap().container.unwrap();
        assert_eq!(
            (container.name.as_str(), container.port),
            ("orders-db", 5432)
        );
        let out = serde_json::to_value(&loaded).unwrap();
        assert_eq!(out["database"]["container"]["runtime"], "docker");
    }

    fn sample_identity() -> Identity {
        Identity {
            id: "id-1".into(),
            name: Some("admin".into()),
            username: "root".into(),
            key_id: Some("key-1".into()),
            tags: vec!["prod".into()],
            created_at: "2026-01-01T00:00:00Z".into(),
            folder_id: Some("folder-1".into()),
            vault_id: "team".into(),
            pinned: true,
            updated_at: "2026-01-02T00:00:00Z".into(),
            deleted_at: None,
            clocks: clocks(),
            sort_key: None,
        }
    }

    fn sample_folder() -> Folder {
        Folder {
            id: "folder-1".into(),
            name: "Servers".into(),
            created_at: "2026-01-01T00:00:00Z".into(),
            parent_folder_id: Some("root".into()),
            object_type: "connection".into(),
            vault_id: "team".into(),
            pinned: Some(true),
            color: Some("#22c55e".into()),
            icon: Some("lucide:house".into()),
            updated_at: "2026-01-02T00:00:00Z".into(),
            deleted_at: None,
            clocks: clocks(),
            sort_key: None,
        }
    }

    #[test]
    fn connection_serde_round_trip() {
        assert_json_round_trip(&sample_connection());
    }

    #[test]
    fn identity_serde_round_trip() {
        assert_json_round_trip(&sample_identity());
    }

    #[test]
    fn folder_serde_round_trip() {
        assert_json_round_trip(&sample_folder());
    }

    #[test]
    fn deleted_connection_serde_round_trip() {
        let mut c = sample_connection();
        c.deleted_at = Some("2026-02-01T00:00:00Z".into());
        c.clocks
            .insert("__deleted__".into(), "2026-02-01T00:00:00Z".into());
        assert_json_round_trip(&c);
    }

    // ── migrate_vault_id ────────────────────────────────────────────────────
    /// Runs `migrate_vault_id` over `input`'s object and returns the result.
    fn migrate(input: serde_json::Value) -> serde_json::Map<String, serde_json::Value> {
        let mut map = input.as_object().expect("object").clone();
        migrate_vault_id(&mut map);
        map
    }

    #[test]
    fn migrate_keeps_existing_vault_id_and_drops_vault_ids() {
        let out = migrate(serde_json::json!({ "vault_id": "keep", "vault_ids": ["x"] }));
        assert_eq!(out.get("vault_id").unwrap(), "keep");
        assert!(!out.contains_key("vault_ids"));
    }

    #[test]
    fn migrate_takes_first_element_of_vault_ids_array() {
        let out = migrate(serde_json::json!({ "vault_ids": ["team", "other"] }));
        assert_eq!(out.get("vault_id").unwrap(), "team");
        assert!(!out.contains_key("vault_ids"));
    }

    #[test]
    fn migrate_accepts_vault_ids_as_bare_string() {
        let out = migrate(serde_json::json!({ "vault_ids": "solo" }));
        assert_eq!(out.get("vault_id").unwrap(), "solo");
    }

    #[test]
    fn migrate_defaults_to_personal_for_empty_array() {
        let out = migrate(serde_json::json!({ "vault_ids": [] }));
        assert_eq!(out.get("vault_id").unwrap(), "personal");
    }

    #[test]
    fn migrate_defaults_to_personal_when_absent() {
        let out = migrate(serde_json::json!({ "other": 1 }));
        assert_eq!(out.get("vault_id").unwrap(), "personal");
    }

    #[test]
    fn migrate_defaults_to_personal_for_wrong_type() {
        let out = migrate(serde_json::json!({ "vault_ids": 42 }));
        assert_eq!(out.get("vault_id").unwrap(), "personal");
    }

    // ── migrate_enum_fields ─────────────────────────────────────────────────
    fn migrate_enums(input: serde_json::Value) -> serde_json::Map<String, serde_json::Value> {
        let mut map = input.as_object().expect("object").clone();
        migrate_enum_fields(&mut map);
        map
    }

    #[test]
    fn migrate_enum_keeps_valid_values() {
        let out =
            migrate_enums(serde_json::json!({ "auth_type": "key", "connection_type": "serial" }));
        assert_eq!(out.get("auth_type").unwrap(), "key");
        assert_eq!(out.get("connection_type").unwrap(), "serial");

        // FTP is a valid connection_type and must survive a load round-trip.
        let ftp = migrate_enums(serde_json::json!({ "connection_type": "ftp" }));
        assert_eq!(ftp.get("connection_type").unwrap(), "ftp");

        let webdav = migrate_enums(serde_json::json!({ "connection_type": "webdav" }));
        assert_eq!(webdav.get("connection_type").unwrap(), "webdav");
    }

    fn load_one(json: serde_json::Value) -> Connection {
        let data = serde_json::to_string(&vec![json]).unwrap();
        let mut loaded = parse_with_migration::<Connection>(&data).unwrap();
        assert_eq!(loaded.len(), 1);
        loaded.remove(0)
    }

    #[test]
    fn saved_webdav_connection_survives_load() {
        let mut json = serde_json::to_value(sample_connection()).unwrap();
        json["connection_type"] = "webdav".into();
        json["webdav_url"] = "https://h/dav/".into();
        let loaded = load_one(json);
        assert_eq!(loaded.connection_type, ConnectionType::Webdav);
        assert_eq!(loaded.webdav_url.as_deref(), Some("https://h/dav/"));
    }

    #[test]
    fn database_settings_under_ssh_load_as_a_database_connection() {
        // A pre-0.90 build wrote "ssh" over the type it could not read (#1080).
        let mut json = serde_json::to_value(sample_connection()).unwrap();
        json["connection_type"] = "ssh".into();
        json["database"] = serde_json::json!({ "engine": "postgres", "database": "shop" });
        let loaded = load_one(json);
        assert_eq!(loaded.connection_type, ConnectionType::Database);
        assert_eq!(loaded.database.unwrap().database.as_deref(), Some("shop"));

        let plain = load_one(serde_json::to_value(sample_connection()).unwrap());
        assert_eq!(plain.connection_type, ConnectionType::Ssh);
    }

    #[test]
    fn migrate_enum_drops_invalid_values_so_defaults_apply() {
        // Legacy empty/unknown strings must be removed, not deserialized — else the
        // whole connection record would be silently dropped on load.
        let out = migrate_enums(serde_json::json!({ "auth_type": "", "connection_type": "" }));
        assert!(!out.contains_key("auth_type"));
        assert!(!out.contains_key("connection_type"));

        let number = migrate_enums(serde_json::json!({ "connection_type": 3 }));
        assert!(!number.contains_key("connection_type"));
    }

    #[test]
    fn migrate_enum_keeps_a_connection_type_from_a_newer_version() {
        let out = migrate_enums(serde_json::json!({ "connection_type": "spice" }));
        assert_eq!(out.get("connection_type").unwrap(), "spice");
    }

    #[test]
    fn newer_connection_type_and_fields_survive_a_load_and_save() {
        let mut json = serde_json::to_value(sample_connection()).unwrap();
        json["connection_type"] = "spice".into();
        json["spice"] = serde_json::json!({ "ticket": "x", "width": 1920 });
        json["clocks"]["spice"] = "2026-01-03T00:00:00Z".into();

        let loaded = load_one(json.clone());
        assert_eq!(
            loaded.connection_type,
            ConnectionType::Other("spice".into())
        );
        assert_eq!(loaded.extra.get("spice"), json.get("spice"));

        let saved = serde_json::to_value(&loaded).unwrap();
        assert_eq!(saved["connection_type"], "spice");
        assert_eq!(saved["spice"], json["spice"]);
        assert_eq!(saved["clocks"]["spice"], "2026-01-03T00:00:00Z");
    }

    #[test]
    fn every_known_connection_type_round_trips_by_name() {
        for known in ConnectionType::KNOWN {
            let name = serde_json::to_value(&known).unwrap();
            assert_eq!(name, known.as_str());
            let back: ConnectionType = serde_json::from_value(name).unwrap();
            assert_eq!(back, known);
        }
        for (name, known) in [
            ("vnc", ConnectionType::Vnc),
            ("rdp", ConnectionType::Rdp),
            ("local", ConnectionType::Local),
        ] {
            let parsed: ConnectionType = serde_json::from_value(name.into()).unwrap();
            assert_eq!(parsed, known);
        }
    }

    #[test]
    fn saved_desktop_connections_keep_their_type_and_settings() {
        let cases = [
            ("vnc", serde_json::json!({ "view_only": true })),
            (
                "rdp",
                serde_json::json!({ "domain": "CORP", "kdc": "dc1.corp.example.com", "view_only": true }),
            ),
            ("rdp", serde_json::json!({ "view_only": false })),
        ];
        for (kind, settings) in cases {
            let mut json = serde_json::to_value(sample_connection()).unwrap();
            json["connection_type"] = kind.into();
            json[kind] = settings.clone();
            let loaded = load_one(json);
            assert_eq!(loaded.connection_type.as_str(), kind);
            assert!(loaded.extra.is_empty(), "{:?}", loaded.extra);
            let saved = serde_json::to_value(&loaded).unwrap();
            assert_eq!(saved["connection_type"], kind);
            assert_eq!(saved[kind], settings);
        }
    }

    #[test]
    fn local_terminal_settings_load_and_save() {
        let mut json = serde_json::to_value(sample_connection()).unwrap();
        json["connection_type"] = "local".into();
        json["local"] = serde_json::json!({
            "shell": "/bin/zsh",
            "cwd": "~/work",
            "startup_command": "tmux attach -t first || tmux new -s first",
        });
        let loaded = load_one(json.clone());
        assert_eq!(loaded.connection_type, ConnectionType::Local);
        assert_eq!(
            loaded.local,
            Some(LocalSettings {
                shell: Some("/bin/zsh".into()),
                cwd: Some("~/work".into()),
                startup_command: Some("tmux attach -t first || tmux new -s first".into()),
            })
        );
        assert!(loaded.extra.is_empty(), "{:?}", loaded.extra);
        let saved = serde_json::to_value(&loaded).unwrap();
        assert_eq!(saved["connection_type"], "local");
        assert_eq!(saved["local"], json["local"]);
    }

    #[test]
    fn rdp_settings_load_into_their_typed_field() {
        let mut json = serde_json::to_value(sample_connection()).unwrap();
        json["connection_type"] = "rdp".into();
        json["rdp"] = serde_json::json!({ "domain": "CORP" });
        let loaded = load_one(json);
        assert_eq!(loaded.connection_type, ConnectionType::Rdp);
        assert_eq!(
            loaded.rdp,
            Some(RdpSettings {
                domain: Some("CORP".into()),
                kdc: None,
                view_only: false
            })
        );
        assert_eq!(loaded.vnc, None);
    }

    #[test]
    fn known_fields_never_land_in_extra() {
        let loaded = load_one(serde_json::to_value(sample_connection()).unwrap());
        assert!(loaded.extra.is_empty(), "{:?}", loaded.extra);
    }

    // ── parse_with_migration ────────────────────────────────────────────────
    #[derive(serde::Deserialize, Debug, PartialEq)]
    struct Mini {
        id: String,
    }

    #[derive(serde::Deserialize, Debug, PartialEq)]
    struct WithVault {
        id: String,
        vault_id: String,
    }

    #[test]
    fn parse_reads_valid_array() {
        let got: Vec<Mini> = parse_with_migration(r#"[{"id":"a"},{"id":"b"}]"#).unwrap();
        assert_eq!(got, vec![Mini { id: "a".into() }, Mini { id: "b".into() }]);
    }

    #[test]
    fn parse_applies_migration_to_each_record() {
        let got: Vec<WithVault> =
            parse_with_migration(r#"[{"id":"a","vault_ids":["team","x"]}]"#).unwrap();
        assert_eq!(
            got,
            vec![WithVault {
                id: "a".into(),
                vault_id: "team".into(),
            }]
        );
    }

    #[test]
    fn parse_errors_on_malformed_json() {
        let got: Result<Vec<Mini>, String> = parse_with_migration("not valid json {");
        assert!(got.is_err());
    }

    #[test]
    fn parse_errors_when_top_level_is_not_an_array() {
        let got: Result<Vec<Mini>, String> = parse_with_migration(r#"{"id":"a"}"#);
        assert!(got.is_err());
    }

    #[test]
    fn parse_silently_drops_records_that_fail_to_deserialize() {
        // Pinned current behavior: a bad record is filtered out, not surfaced.
        let got: Vec<Mini> = parse_with_migration(r#"[{"id":"a"},{"nope":"b"}]"#).unwrap();
        assert_eq!(got, vec![Mini { id: "a".into() }]);
    }

    #[test]
    fn pf_suppressed_ports_are_kept_per_connection() {
        assert!(load_pf_suppressed_ports("c1").unwrap().is_empty());
        set_pf_port_suppressed("c1", 5236, true).unwrap();
        set_pf_port_suppressed("c1", 8080, true).unwrap();
        set_pf_port_suppressed("c2", 3000, true).unwrap();
        assert_eq!(
            load_pf_suppressed_ports("c1").unwrap(),
            BTreeSet::from([5236, 8080])
        );

        set_pf_port_suppressed("c1", 8080, false).unwrap();
        set_pf_port_suppressed("c2", 3000, false).unwrap();
        assert_eq!(
            load_pf_suppressed_ports("c1").unwrap(),
            BTreeSet::from([5236])
        );
        let on_disk = std::fs::read_to_string(pf_suppressed_ports_file()).unwrap();
        assert!(!on_disk.contains("c2"));
    }

    // ── End-to-end persistence (golden master for the load/save layer) ───────
    #[test]
    fn persistence_round_trip_and_on_disk_migration() {
        // A missing file loads as empty, not an error.
        assert!(load_identities().unwrap().is_empty());

        // save → load preserves the record.
        save_connections(&[sample_connection()]).expect("save");
        let loaded = load_connections().unwrap();
        assert_eq!(loaded.len(), 1);
        assert_eq!(loaded[0].id, "conn-1");
        assert_eq!(loaded[0].vault_id, "team");

        // Legacy `vault_ids` on disk is migrated to `vault_id` on load.
        let legacy = r#"[{"id":"c2","tags":[],"created_at":"t","last_used_at":null,
            "updated_at":"t","deleted_at":null,"clocks":{},"vault_ids":["legacy-team","x"]}]"#;
        std::fs::write(config_dir().join("connections.json"), legacy).unwrap();
        let migrated = load_connections().unwrap();
        assert_eq!(migrated.len(), 1);
        assert_eq!(migrated[0].vault_id, "legacy-team");
    }

    // ── #250: a corrupt entity file must error, not silently look empty ──────

    #[test]
    fn load_json_migrated_is_empty_for_a_missing_file() {
        let dir = tempfile::tempdir().unwrap();
        let items: Vec<KnownHost> =
            load_json_migrated(dir.path().join("connections.json")).unwrap();
        assert!(items.is_empty());
    }

    #[test]
    fn load_json_migrated_errors_on_a_corrupt_file_instead_of_returning_empty() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("connections.json");
        fs::write(&path, "not json").unwrap();

        let result: Result<Vec<KnownHost>, String> = load_json_migrated(path.clone());
        assert!(result.is_err());

        // The bad file is renamed aside, not left for the next save to overwrite.
        assert!(!path.exists());
        let siblings: Vec<_> = fs::read_dir(dir.path())
            .unwrap()
            .filter_map(|e| e.ok())
            .collect();
        assert_eq!(siblings.len(), 1);
        let corrupt_name = siblings[0].file_name().to_string_lossy().into_owned();
        assert!(
            corrupt_name.starts_with("connections.json.corrupt-"),
            "{corrupt_name}"
        );
        assert_eq!(fs::read_to_string(siblings[0].path()).unwrap(), "not json");
    }

    #[test]
    fn load_json_errors_on_a_corrupt_file_instead_of_returning_default() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("folders.json");
        fs::write(&path, "not json").unwrap();

        let result: Result<Vec<Folder>, String> = load_json(path.clone());
        assert!(result.is_err());
        assert!(!path.exists());
    }
}

#[cfg(test)]
mod snippet_steps_tests {
    use super::*;

    #[test]
    fn a_login_script_source_is_kept_and_left_out_when_there_is_none() {
        // From an older version, and with a source this version doesn't know.
        for json in [
            r#"{"id":"a","expect":"x","send":"y"}"#,
            r#"{"id":"a","expect":"x","send":"","source":"token"}"#,
        ] {
            let script: LoginScript = serde_json::from_str(json).unwrap();
            assert_eq!(serde_json::to_string(&script).unwrap(), json);
        }
    }

    #[test]
    fn legacy_content_becomes_single_script_step() {
        let json = r#"{"id":"a","name":"n","content":"echo hi","created_at":"t","updated_at":"t","deleted_at":null,"vault_id":"personal","clocks":{"content":"t"}}"#;
        let mut s: Snippet = serde_json::from_str(json).unwrap();
        migrate_snippet_steps(&mut s);
        assert_eq!(s.steps.len(), 1);
        match &s.steps[0] {
            SnippetStep::Script { content } => assert_eq!(content, "echo hi"),
            _ => panic!("expected script step"),
        }
        assert!(s.content.is_none());
        assert!(s.clocks.contains_key("steps"));
        assert!(!s.clocks.contains_key("content"));
    }

    #[test]
    fn snippet_with_steps_is_left_alone() {
        let json = r#"{"id":"a","name":"n","steps":[{"kind":"script","content":"x"}],"created_at":"t","updated_at":"t","deleted_at":null,"vault_id":"personal","clocks":{"steps":"t"}}"#;
        let mut s: Snippet = serde_json::from_str(json).unwrap();
        migrate_snippet_steps(&mut s);
        assert_eq!(s.steps.len(), 1);
    }

    #[test]
    fn empty_steps_without_content_is_left_empty() {
        let json = r#"{"id":"a","name":"n","steps":[],"created_at":"t","updated_at":"t","deleted_at":null,"vault_id":"personal","clocks":{"name":"t"}}"#;
        let mut s: Snippet = serde_json::from_str(json).unwrap();
        migrate_snippet_steps(&mut s);
        assert!(s.steps.is_empty());
        assert!(!s.clocks.contains_key("steps"));
        assert!(!s.clocks.contains_key("content"));
    }

    #[test]
    fn content_dropped_when_steps_already_present() {
        let json = r#"{"id":"a","name":"n","content":"legacy","steps":[{"kind":"script","content":"real"}],"created_at":"t","updated_at":"t","deleted_at":null,"vault_id":"personal","clocks":{"steps":"t"}}"#;
        let mut s: Snippet = serde_json::from_str(json).unwrap();
        migrate_snippet_steps(&mut s);
        assert!(s.content.is_none());
        assert_eq!(s.steps.len(), 1);
        match &s.steps[0] {
            SnippetStep::Script { content } => assert_eq!(content, "real"),
            _ => panic!("expected script step"),
        }
    }
}
