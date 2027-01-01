use crate::commands::crdt::max_clock;
use crate::commands::vault_object::{
    adopt_into, created_at_of, deleted_at, effective_vault, find_mut, impl_vault_object,
    requested_vault, vault_delete_command, vault_list_command,
};
use crate::error::AppError;
use crate::storage::config::{
    load_connections, save_connections, Connection, ConnectionFormData, ConnectionType,
    DatabaseSettings,
};
use crate::vault_auth::check_vault_write;
use chrono::Utc;
use std::collections::HashMap;
use uuid::Uuid;

impl_vault_object!(Connection, "Connection");

fn non_empty(s: String) -> Option<String> {
    (!s.is_empty()).then_some(s)
}

/// Database settings are kept for database connections only; loading relies on that to
/// repair the connections an older build turned into SSH (`migrate_lost_database_type`).
fn database_settings(
    kind: &ConnectionType,
    settings: Option<DatabaseSettings>,
) -> Option<DatabaseSettings> {
    settings.filter(|_| *kind == ConnectionType::Database)
}

/// Builds an updated `Connection` by applying `data` on top of `existing`.
///
/// Using a struct literal here is intentional: the compiler will flag any newly
/// added `Connection` field that isn't handled, preventing the class of bug
/// where a field is silently dropped on update.
///
/// `distro` / `icon` use "keep existing if not provided" semantics; an empty `icon` clears it.
/// `vault_id` falls back to the existing vault when absent from the form.
fn merge_form_into_connection(existing: &Connection, data: ConnectionFormData) -> Connection {
    let vault_id = data.vault_id.unwrap_or_else(|| existing.vault_id.clone());
    let database = database_settings(&data.connection_type, data.database);
    Connection {
        id: existing.id.clone(),
        name: data.name,
        host: data.host,
        port: data.port,
        username: data.username,
        auth_type: data.auth_type,
        tags: data.tags,
        identity_id: data.identity_id,
        key_id: data.key_id,
        folder_id: data.folder_id,
        vault_id,
        jump_hosts: data.jump_hosts,
        env_vars: data.env_vars,
        agent_forwarding: data.agent_forwarding,
        legacy_algorithms: data.legacy_algorithms,
        pre_command: data.pre_command,
        post_command: data.post_command,
        pre_snippet_id: data.pre_snippet_id,
        pre_command_mode: data.pre_command_mode,
        post_snippet_id: data.post_snippet_id,
        ask_vars_each_time: data.ask_vars_each_time,
        login_scripts: data.login_scripts,
        login_steps: data.login_steps,
        terminal_encoding: data.terminal_encoding,
        distro: data.distro.or_else(|| existing.distro.clone()),
        icon: data.icon.map_or_else(|| existing.icon.clone(), non_empty),
        pinned: data.pinned,
        ping_disabled: data.ping_disabled,
        share_connection: data.share_connection,
        shell_integration: data.shell_integration,
        keepalive_preset: data.keepalive_preset,
        auth_timeout_secs: data.auth_timeout_secs,
        detected_ports: data.detected_ports,
        forward_ports: data.forward_ports,
        persist_session: data.persist_session,
        proxy: data.proxy,
        port_knock: data.port_knock,
        netbird: data.netbird,
        wake_on_lan: data.wake_on_lan,
        ssh_agent: data.ssh_agent,
        connection_type: data.connection_type,
        serial_port: data.serial_port,
        serial_baud: data.serial_baud,
        serial_data_bits: data.serial_data_bits,
        serial_parity: data.serial_parity,
        serial_stop_bits: data.serial_stop_bits,
        serial_flow_control: data.serial_flow_control,
        serial_auto_reconnect: data.serial_auto_reconnect,
        telnet_local_echo: data.telnet_local_echo,
        ftp_secure: data.ftp_secure,
        webdav_url: data.webdav_url,
        web_secure: data.web_secure,
        database,
        vnc: data.vnc,
        rdp: data.rdp,
        rdp_gateway: data.rdp_gateway,
        local: data.local,
        notes: data.notes,
        created_at: existing.created_at.clone(),
        last_used_at: existing.last_used_at.clone(),
        updated_at: existing.updated_at.clone(), // caller sets this after clock bumps
        deleted_at: None,
        clocks: existing.clocks.clone(),
        sort_key: existing.sort_key.clone(),
        extra: existing.extra.clone(),
    }
}

/// Single source of truth for the CRDT-clock-tracked fields of `Connection`.
///
/// One invocation generates both [`CLOCK_FIELDS`] (used to seed clocks when a
/// connection is created) and [`bump_changed_clocks`] (used to stamp clocks for
/// fields that changed on update). Adding a synced field means editing exactly
/// this one list — plus the compiler-enforced struct literal in
/// `merge_form_into_connection`; init and bump can no longer silently diverge.
///
/// `simple` fields are compared by value equality. `by_id` collections are
/// compared by the set/order of their element ids only: content edits within
/// the same ids sync via each element's own mechanism, not the parent clock.
/// `pinned` is intentionally absent — it is device-local and never synced.
macro_rules! connection_clocks {
    (
        simple: [$($simple:ident),* $(,)?],
        by_id: [$($coll:ident),* $(,)?],
    ) => {
        /// Every clock-tracked field name, in declaration order.
        const CLOCK_FIELDS: &[&str] = &[
            $(stringify!($simple),)*
            $(stringify!($coll),)*
        ];

        /// Stamps a CRDT clock for every field that changed between `old` and `new`.
        fn bump_changed_clocks(old: &Connection, new: &mut Connection, now: &str) {
            $(
                if old.$simple != new.$simple {
                    new.clocks
                        .insert(stringify!($simple).to_string(), now.to_string());
                }
            )*
            $(
                let old_ids: Vec<_> = old.$coll.iter().map(|e| e.id.as_str()).collect();
                let new_ids: Vec<_> = new.$coll.iter().map(|e| e.id.as_str()).collect();
                if old_ids != new_ids {
                    new.clocks
                        .insert(stringify!($coll).to_string(), now.to_string());
                }
            )*
        }
    };
}

connection_clocks! {
    simple: [
        name, host, port, username, auth_type, tags, identity_id, key_id,
        folder_id, vault_id, agent_forwarding, legacy_algorithms, pre_command, post_command,
        pre_snippet_id, pre_command_mode, post_snippet_id, ask_vars_each_time, login_scripts, login_steps,
        terminal_encoding, distro, icon, ping_disabled, share_connection,
        shell_integration, keepalive_preset, auth_timeout_secs, detected_ports, forward_ports, persist_session, proxy, port_knock, netbird, wake_on_lan, ssh_agent, connection_type, serial_port, serial_baud,
        serial_data_bits, serial_parity, serial_stop_bits, serial_flow_control,
        serial_auto_reconnect, telnet_local_echo, ftp_secure, webdav_url, web_secure, database, vnc, rdp, rdp_gateway,
        local, notes, sort_key,
    ],
    by_id: [jump_hosts, env_vars],
}

/// Seeds a fresh clock map for a new connection: every [`CLOCK_FIELDS`] entry
/// stamped at `now`. Mirrors the field set that `bump_changed_clocks` tracks.
fn initial_clocks(now: &str) -> HashMap<String, String> {
    crate::commands::vault_object::initial_clocks(CLOCK_FIELDS, now)
}

vault_list_command!(connection_list, Connection, load_connections);

#[tauri::command]
pub fn connection_deleted_at() -> Result<std::collections::BTreeMap<String, String>, String> {
    Ok(deleted_at(&load_connections()?))
}

// `connection_save` and `connection_adopt` stay spelled out: `build_connection`
// takes a fifth argument, and the adopt has to carry the stored `last_used_at`.

/// Builds a fresh `Connection` from form data under an explicit `id`.
/// Shared by `connection_save` (random id) and `connection_adopt` (migrated id).
fn build_connection(
    id: String,
    data: ConnectionFormData,
    now: &str,
    created_at: Option<String>,
    last_used_at: Option<String>,
) -> Connection {
    let now = now.to_string();
    let clocks = initial_clocks(&now);
    let vault_id = requested_vault(&data.vault_id)[0].clone();
    let database = database_settings(&data.connection_type, data.database);
    Connection {
        id,
        name: data.name,
        host: data.host,
        port: data.port,
        username: data.username,
        auth_type: data.auth_type,
        tags: data.tags,
        created_at: created_at.unwrap_or_else(|| now.clone()),
        last_used_at,
        distro: data.distro,
        icon: data.icon.and_then(non_empty),
        identity_id: data.identity_id,
        key_id: data.key_id,
        folder_id: data.folder_id,
        vault_id,
        jump_hosts: data.jump_hosts,
        env_vars: data.env_vars,
        agent_forwarding: data.agent_forwarding,
        legacy_algorithms: data.legacy_algorithms,
        pre_command: data.pre_command,
        post_command: data.post_command,
        pre_snippet_id: data.pre_snippet_id,
        pre_command_mode: data.pre_command_mode,
        post_snippet_id: data.post_snippet_id,
        ask_vars_each_time: data.ask_vars_each_time,
        login_scripts: data.login_scripts,
        login_steps: data.login_steps,
        terminal_encoding: data.terminal_encoding,
        updated_at: now,
        deleted_at: None,
        pinned: data.pinned,
        ping_disabled: data.ping_disabled,
        share_connection: data.share_connection,
        shell_integration: data.shell_integration,
        keepalive_preset: data.keepalive_preset,
        auth_timeout_secs: data.auth_timeout_secs,
        detected_ports: data.detected_ports,
        forward_ports: data.forward_ports,
        persist_session: data.persist_session,
        proxy: data.proxy,
        port_knock: data.port_knock,
        netbird: data.netbird,
        wake_on_lan: data.wake_on_lan,
        ssh_agent: data.ssh_agent,
        connection_type: data.connection_type,
        serial_port: data.serial_port,
        serial_baud: data.serial_baud,
        serial_data_bits: data.serial_data_bits,
        serial_parity: data.serial_parity,
        serial_stop_bits: data.serial_stop_bits,
        serial_flow_control: data.serial_flow_control,
        serial_auto_reconnect: data.serial_auto_reconnect,
        telnet_local_echo: data.telnet_local_echo,
        ftp_secure: data.ftp_secure,
        webdav_url: data.webdav_url,
        web_secure: data.web_secure,
        database,
        vnc: data.vnc,
        rdp: data.rdp,
        rdp_gateway: data.rdp_gateway,
        local: data.local,
        notes: data.notes,
        clocks,
        sort_key: None,
        extra: Default::default(),
    }
}

fn check_webdav_url(data: &ConnectionFormData) -> Result<(), AppError> {
    if data.connection_type != ConnectionType::Webdav {
        return Ok(());
    }
    crate::webdav::paths::DavBase::parse(data.webdav_url.as_deref().unwrap_or_default())
        .map(|_| ())
        .map_err(AppError::from)
}

#[tauri::command]
pub fn connection_save(data: ConnectionFormData) -> Result<Connection, AppError> {
    check_webdav_url(&data)?;
    let mut connections = load_connections()?;
    let now = Utc::now().to_rfc3339();
    check_vault_write(&requested_vault(&data.vault_id))?;
    let conn = build_connection(Uuid::new_v4().to_string(), data, &now, None, None);
    connections.push(conn.clone());
    save_connections(&connections)?;
    Ok(conn)
}

/// Inserts a connection under a caller-supplied `id`, replacing any local row
/// that already carries it.
///
/// Only the team→local vault migration may call this: the object it moves lives
/// server-side, so `connection_update` cannot find it, and minting a new id would
/// orphan its secrets (`password:<id>`, `key:<id>`) and every reference to it.
/// Kept separate from `connection_update` so a genuinely stale id there still errors.
/// Replacing rather than rejecting an existing id keeps a retry after a half-done
/// migration idempotent.
#[tauri::command]
pub fn connection_adopt(id: String, data: ConnectionFormData) -> Result<Connection, AppError> {
    let mut connections = load_connections()?;
    let now = Utc::now().to_rfc3339();
    check_vault_write(&requested_vault(&data.vault_id))?;

    let created_at = created_at_of(&connections, &id);
    let last_used_at = connections
        .iter()
        .find(|c| c.id == id)
        .and_then(|c| c.last_used_at.clone());
    let adopted = build_connection(id, data, &now, created_at, last_used_at);
    adopt_into(&mut connections, adopted.clone());
    save_connections(&connections)?;
    Ok(adopted)
}

#[tauri::command]
pub fn connection_update(id: String, data: ConnectionFormData) -> Result<Connection, AppError> {
    let mut connections = load_connections()?;
    let existing = find_mut(&mut connections, &id)?.clone();
    check_vault_write(&[effective_vault(&data.vault_id, &existing.vault_id)])?;
    check_webdav_url(&data)?;

    let now = Utc::now().to_rfc3339();
    let mut updated = merge_form_into_connection(&existing, data);
    bump_changed_clocks(&existing, &mut updated, &now);
    updated.updated_at = max_clock(&updated.clocks, &now);

    adopt_into(&mut connections, updated.clone());
    save_connections(&connections)?;
    Ok(updated)
}

#[tauri::command]
pub fn connection_set_distro(id: String, distro: String, clear_icon: bool) -> Result<(), String> {
    let mut connections = load_connections()?;
    let conn = find_mut(&mut connections, &id)?;
    let now = Utc::now().to_rfc3339();
    conn.distro = Some(distro);
    conn.clocks.insert("distro".to_string(), now.clone());
    if clear_icon {
        conn.icon = None;
        conn.clocks.insert("icon".to_string(), now.clone());
    }
    conn.updated_at = max_clock(&conn.clocks, &now);
    save_connections(&connections)
}

#[tauri::command]
pub fn connection_set_last_used(id: String) -> Result<(), String> {
    let mut connections = load_connections()?;
    let conn = find_mut(&mut connections, &id)?;
    let now = Utc::now().to_rfc3339();
    conn.last_used_at = Some(now.clone());
    conn.clocks.insert("last_used_at".to_string(), now.clone());
    conn.updated_at = max_clock(&conn.clocks, &now);
    save_connections(&connections)
}

vault_delete_command!(connection_delete, load_connections, save_connections);

#[cfg(test)]
mod tests {
    use super::*;
    use crate::storage::config::{
        AuthType, Connection, ConnectionFormData, ConnectionType, DatabaseSettings, EnvVar,
        JumpHost, LocalSettings, LoginScript, NetbirdSsh, NetbirdTokenType, PortKnock, ProxyMode,
        ProxyOverride, RdpGateway, RdpSettings, SshAgentLogin, VncSettings, WakeOnLan,
    };
    use std::collections::HashMap;

    /// A fully-populated `Connection` with deterministic, distinct field values.
    /// Every test starts from this and mutates only what it exercises.
    fn sample_connection() -> Connection {
        Connection {
            id: "conn-1".into(),
            name: Some("orig-name".into()),
            host: "orig.host".into(),
            port: 22,
            username: "orig-user".into(),
            auth_type: AuthType::Password,
            tags: vec!["a".into()],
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
                host: None,
                port: None,
                username: None,
                identity_id: None,
            }],
            env_vars: vec![EnvVar {
                id: "ev-1".into(),
                key: "K".into(),
                value: "V".into(),
            }],
            agent_forwarding: false,
            legacy_algorithms: false,
            pre_command: Some("pre".into()),
            post_command: Some("post".into()),
            pre_snippet_id: None,
            pre_command_mode: Some("custom".into()),
            post_snippet_id: None,
            ask_vars_each_time: false,
            login_scripts: Some(vec![LoginScript {
                id: "ls-1".into(),
                expect: "\\$ ".into(),
                send: "orig".into(),
                source: None,
            }]),
            login_steps: None,
            terminal_encoding: Some("utf-8".into()),
            pinned: false,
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
            notes: Some("orig note".into()),
            updated_at: "2026-01-01T00:00:00Z".into(),
            deleted_at: None,
            clocks: HashMap::new(),
            sort_key: None,
            extra: Default::default(),
        }
    }

    /// Form data whose every field differs from `sample_connection()`.
    fn sample_form() -> ConnectionFormData {
        ConnectionFormData {
            name: Some("new-name".into()),
            host: "new.host".into(),
            port: 2222,
            username: "new-user".into(),
            auth_type: AuthType::Key,
            tags: vec!["b".into(), "c".into()],
            identity_id: Some("id-2".into()),
            key_id: Some("key-2".into()),
            folder_id: Some("folder-2".into()),
            vault_id: Some("personal".into()),
            jump_hosts: vec![JumpHost {
                id: "jh-2".into(),
                connection_id: "c-10".into(),
                host: None,
                port: None,
                username: None,
                identity_id: None,
            }],
            env_vars: vec![EnvVar {
                id: "ev-2".into(),
                key: "K2".into(),
                value: "V2".into(),
            }],
            agent_forwarding: true,
            legacy_algorithms: true,
            pre_command: Some("pre2".into()),
            post_command: Some("post2".into()),
            pre_snippet_id: Some("snip-pre".into()),
            pre_command_mode: Some("inherit".into()),
            post_snippet_id: Some("snip-post".into()),
            ask_vars_each_time: true,
            login_scripts: None,
            login_steps: Some(vec![LoginScript {
                id: "ls-2".into(),
                expect: "Password:".into(),
                send: String::new(),
                source: Some("secret".into()),
            }]),
            terminal_encoding: Some("latin-1".into()),
            distro: Some("debian".into()),
            icon: Some("laptop".into()),
            pinned: true,
            ping_disabled: true,
            share_connection: true,
            shell_integration: Some(false),
            keepalive_preset: Some("balanced".into()),
            auth_timeout_secs: Some(90),
            detected_ports: Some("selected".into()),
            forward_ports: Some("3000, 8000-8999".into()),
            persist_session: Some(true),
            proxy: Some(ProxyOverride {
                mode: ProxyMode::Socks5,
                host: Some("p".into()),
                port: Some(1080),
                username: None,
                command: None,
            }),
            port_knock: Some(PortKnock {
                enabled: true,
                delay_ms: Some(200),
                settle_ms: None,
                window_secs: Some(60),
            }),
            netbird: Some(NetbirdSsh {
                issuer: "https://id.example".into(),
                client_id: "public".into(),
                scope: "openid".into(),
                audience: String::new(),
                token_type: NetbirdTokenType::IdToken,
                fingerprint: format!("SHA256:{}", "A".repeat(43)),
            }),
            wake_on_lan: Some(WakeOnLan {
                mac: "00:1a:2b:3c:4d:5e".into(),
                broadcast: Some("192.168.1.255".into()),
                port: Some(7),
                on_connect: true,
                wait_secs: Some(20),
            }),
            ssh_agent: Some(SshAgentLogin {
                key: Some("ssh-ed25519 AAAA".into()),
            }),
            connection_type: ConnectionType::Serial,
            serial_port: Some("/dev/ttyU1".into()),
            serial_baud: Some(115200),
            serial_data_bits: Some(7),
            serial_parity: Some("even".into()),
            serial_stop_bits: Some(2),
            serial_flow_control: Some("rtscts".into()),
            serial_auto_reconnect: Some(false),
            telnet_local_echo: Some("off".into()),
            ftp_secure: true,
            webdav_url: Some("https://dav.example.com/".into()),
            web_secure: true,
            database: Some(DatabaseSettings {
                engine: voltius_db::Engine::Postgres,
                database: Some("app".into()),
                tls_mode: voltius_db::TlsMode::Verify,
                ca_pem: None,
                client_cert_pem: None,
                read_only: true,
                environment: Some("production".into()),
                sqlite_path: None,
                container: None,
                show_all_databases: true,
                shown_databases: vec!["billing".into()],
            }),
            vnc: Some(VncSettings { view_only: true }),
            rdp: Some(RdpSettings {
                domain: Some("CORP".into()),
                kdc: Some("dc1.corp.example.com".into()),
                view_only: true,
            }),
            rdp_gateway: Some(RdpGateway {
                host: "gw.corp.example.com".into(),
                identity_id: Some("i-gw".into()),
            }),
            local: Some(LocalSettings {
                shell: Some("/bin/zsh".into()),
                cwd: Some("/tmp".into()),
                startup_command: Some("tmux attach -t first".into()),
            }),
            notes: Some("new note".into()),
        }
    }

    /// `sample_form` as a database connection, the only kind that keeps `database`,
    /// so every clock-tracked field changes against `sample_connection`.
    fn every_field_form() -> ConnectionFormData {
        ConnectionFormData {
            connection_type: ConnectionType::Database,
            ..sample_form()
        }
    }

    #[test]
    fn database_settings_are_kept_only_for_a_database_connection() {
        let existing = sample_connection();
        let now = "2026-02-02T00:00:00Z";
        let serial = sample_form();
        assert!(serial.database.is_some());
        assert_eq!(merge_form_into_connection(&existing, serial).database, None);
        assert_eq!(
            build_connection("c".into(), sample_form(), now, None, None).database,
            None
        );

        let kept = every_field_form().database;
        assert_eq!(
            merge_form_into_connection(&existing, every_field_form()).database,
            kept
        );
        assert_eq!(
            build_connection("c".into(), every_field_form(), now, None, None).database,
            kept
        );
    }

    #[test]
    fn port_knock_round_trips_and_bumps_its_clock() {
        let existing = sample_connection();
        let merged = merge_form_into_connection(&existing, sample_form());
        assert_eq!(merged.port_knock, sample_form().port_knock);

        let mut changed = sample_form();
        changed.port_knock.as_mut().unwrap().window_secs = Some(30);
        let mut next = merge_form_into_connection(&merged, changed);
        bump_changed_clocks(&merged, &mut next, "2026-03-03T00:00:00Z");
        assert_eq!(next.port_knock.as_ref().unwrap().window_secs, Some(30));
        assert_eq!(next.clocks["port_knock"], "2026-03-03T00:00:00Z");
    }

    #[test]
    fn pre_command_mode_round_trips_and_bumps_its_clock() {
        let existing = sample_connection();
        assert_eq!(existing.pre_command_mode.as_deref(), Some("custom"));

        let mut form = sample_form();
        form.pre_command = None;
        form.pre_snippet_id = None;
        form.pre_command_mode = Some("inherit".into());
        let mut merged = merge_form_into_connection(&existing, form);
        assert_eq!(merged.pre_command_mode.as_deref(), Some("inherit"));
        bump_changed_clocks(&existing, &mut merged, "2026-04-04T00:00:00Z");
        assert_eq!(merged.clocks["pre_command_mode"], "2026-04-04T00:00:00Z");

        let built = build_connection(
            "c".into(),
            every_field_form(),
            "2026-04-04T00:00:00Z",
            None,
            None,
        );
        assert_eq!(built.pre_command_mode, every_field_form().pre_command_mode);
    }

    // ── merge_form_into_connection ──────────────────────────────────────────
    #[test]
    fn merge_overwrites_form_backed_fields() {
        let existing = sample_connection();
        let merged = merge_form_into_connection(&existing, sample_form());
        assert_eq!(merged.name, Some("new-name".to_string()));
        assert_eq!(merged.host, "new.host");
        assert_eq!(merged.port, 2222);
        assert_eq!(merged.username, "new-user");
        assert_eq!(merged.auth_type, AuthType::Key);
        assert_eq!(merged.tags, vec!["b".to_string(), "c".to_string()]);
        assert_eq!(merged.connection_type, ConnectionType::Serial);
        assert!(merged.agent_forwarding);
        assert!(merged.pinned);
        assert_eq!(merged.notes, Some("new note".to_string()));
    }

    #[test]
    fn merge_keeps_a_newer_type_and_its_fields() {
        let mut existing = sample_connection();
        existing.connection_type = ConnectionType::Other("spice".into());
        existing
            .extra
            .insert("spice".into(), serde_json::json!({ "ticket": "x" }));
        let mut form = sample_form();
        form.connection_type = existing.connection_type.clone();

        let mut merged = merge_form_into_connection(&existing, form);
        bump_changed_clocks(&existing, &mut merged, "2026-02-02T00:00:00Z");

        assert_eq!(
            merged.connection_type,
            ConnectionType::Other("spice".into())
        );
        assert_eq!(merged.extra, existing.extra);
        assert!(!merged.clocks.contains_key("connection_type"));
    }

    #[test]
    fn merge_keeps_existing_distro_and_icon_when_form_omits_them() {
        let existing = sample_connection();
        let mut form = sample_form();
        form.distro = None;
        form.icon = None;
        let merged = merge_form_into_connection(&existing, form);
        assert_eq!(merged.distro, Some("ubuntu".to_string()));
        assert_eq!(merged.icon, Some("server".to_string()));
    }

    #[test]
    fn merge_clears_icon_when_form_sends_empty() {
        let mut form = sample_form();
        form.icon = Some(String::new());
        let merged = merge_form_into_connection(&sample_connection(), form);
        assert_eq!(merged.icon, None);
    }

    #[test]
    fn merge_uses_form_distro_and_icon_when_present() {
        let merged = merge_form_into_connection(&sample_connection(), sample_form());
        assert_eq!(merged.distro, Some("debian".to_string()));
        assert_eq!(merged.icon, Some("laptop".to_string()));
    }

    #[test]
    fn merge_vault_id_falls_back_to_existing_when_form_none() {
        let existing = sample_connection(); // vault_id = "team"
        let mut form = sample_form();
        form.vault_id = None;
        let merged = merge_form_into_connection(&existing, form);
        assert_eq!(merged.vault_id, "team");
    }

    #[test]
    fn merge_preserves_identity_and_clears_deleted_at() {
        let mut existing = sample_connection();
        existing.deleted_at = Some("2026-01-09T00:00:00Z".into());
        existing
            .clocks
            .insert("host".into(), "2026-01-08T00:00:00Z".into());
        let merged = merge_form_into_connection(&existing, sample_form());
        // Identity + provenance fields come from `existing`, not the form.
        assert_eq!(merged.id, "conn-1");
        assert_eq!(merged.created_at, "2026-01-01T00:00:00Z");
        assert_eq!(
            merged.last_used_at,
            Some("2026-01-05T00:00:00Z".to_string())
        );
        assert_eq!(merged.updated_at, "2026-01-01T00:00:00Z"); // caller bumps later
        assert_eq!(
            merged.clocks.get("host").map(String::as_str),
            Some("2026-01-08T00:00:00Z")
        );
        // A merge always revives the entity.
        assert_eq!(merged.deleted_at, None);
    }

    // ── bump_changed_clocks ─────────────────────────────────────────────────
    #[test]
    fn bump_stamps_only_changed_fields() {
        let old = sample_connection();
        let mut new = old.clone();
        new.host = "changed.host".into();
        new.port = 2200;
        bump_changed_clocks(&old, &mut new, "2026-02-02T00:00:00Z");
        let mut keys: Vec<_> = new.clocks.keys().cloned().collect();
        keys.sort();
        assert_eq!(keys, vec!["host".to_string(), "port".to_string()]);
        assert_eq!(new.clocks["host"], "2026-02-02T00:00:00Z");
    }

    #[test]
    fn bump_with_no_changes_adds_no_clocks() {
        let old = sample_connection();
        let mut new = old.clone();
        bump_changed_clocks(&old, &mut new, "2026-02-02T00:00:00Z");
        assert!(new.clocks.is_empty());
    }

    #[test]
    fn bump_jump_hosts_compares_ids_only() {
        let old = sample_connection();

        // Same ID, different snapshot content → NOT a change (tracked per-entry).
        let mut same_ids = old.clone();
        same_ids.jump_hosts[0].host = Some("snapshot.changed".into());
        bump_changed_clocks(&old, &mut same_ids, "2026-02-02T00:00:00Z");
        assert!(!same_ids.clocks.contains_key("jump_hosts"));

        // Different ID set → a change.
        let mut diff_ids = old.clone();
        diff_ids.jump_hosts[0].id = "jh-other".into();
        bump_changed_clocks(&old, &mut diff_ids, "2026-02-02T00:00:00Z");
        assert!(diff_ids.clocks.contains_key("jump_hosts"));
    }

    #[test]
    fn bump_env_vars_compares_ids_only() {
        let old = sample_connection();

        let mut same_ids = old.clone();
        same_ids.env_vars[0].value = "changed".into();
        bump_changed_clocks(&old, &mut same_ids, "2026-02-02T00:00:00Z");
        assert!(!same_ids.clocks.contains_key("env_vars"));

        let mut diff_ids = old.clone();
        diff_ids.env_vars[0].id = "ev-other".into();
        bump_changed_clocks(&old, &mut diff_ids, "2026-02-02T00:00:00Z");
        assert!(diff_ids.clocks.contains_key("env_vars"));
    }

    #[test]
    fn webdav_form_payload_deserializes_and_merges() {
        let json = r#"{"host":"cloud.example.com","port":443,"username":"u",
            "auth_type":"password","tags":[],"connection_type":"webdav",
            "webdav_url":"https://cloud.example.com/dav/"}"#;
        let data: ConnectionFormData = serde_json::from_str(json).unwrap();
        assert_eq!(data.connection_type, ConnectionType::Webdav);
        check_webdav_url(&data).unwrap();
        let merged = merge_form_into_connection(&sample_connection(), data);
        assert_eq!(
            merged.webdav_url.as_deref(),
            Some("https://cloud.example.com/dav/")
        );
    }

    #[test]
    fn a_webdav_host_needs_a_usable_url() {
        for url in [None, Some("ftp://h/"), Some("https://u:p@h/")] {
            let data = ConnectionFormData {
                connection_type: ConnectionType::Webdav,
                webdav_url: url.map(String::from),
                ..sample_form()
            };
            assert!(check_webdav_url(&data).is_err(), "{url:?}");
        }
    }

    #[test]
    fn ftp_form_payload_deserializes_and_merges() {
        // Mirrors what the connection form sends for a new FTP host.
        let json = r#"{"host":"ftp.example.com","port":21,"username":"u",
            "auth_type":"password","tags":[],"connection_type":"ftp","ftp_secure":true}"#;
        let data: ConnectionFormData = serde_json::from_str(json).expect("deserialize");
        assert_eq!(data.connection_type, ConnectionType::Ftp);
        assert!(data.ftp_secure);
        let merged = merge_form_into_connection(&sample_connection(), data);
        assert_eq!(merged.connection_type, ConnectionType::Ftp);
        assert!(merged.ftp_secure);
    }

    #[test]
    fn proxy_override_round_trips_through_form_json() {
        let json = r#"{"host":"h","port":22,"username":"u","auth_type":"password","tags":[],
            "proxy":{"mode":"http","host":"p","port":3128,"username":"pu"}}"#;
        let data: ConnectionFormData = serde_json::from_str(json).expect("deserialize");
        let merged = merge_form_into_connection(&sample_connection(), data);
        let out = serde_json::to_value(&merged).unwrap();
        let p = merged.proxy.expect("proxy kept");
        assert_eq!(p.mode, ProxyMode::Http);
        assert_eq!(p.port, Some(3128));
        assert_eq!(out["proxy"]["mode"], "http");
        assert_eq!(
            serde_json::from_str::<ProxyMode>(r#""https""#).unwrap(),
            ProxyMode::Https
        );
    }

    /// Pins the exact set of fields `bump_changed_clocks` tracks when everything
    /// changes (52 fields, incl. `agent_forwarding`, `legacy_algorithms`, `ping_disabled`,
    /// `shell_integration`, `keepalive_preset`, `auth_timeout_secs`, `detected_ports`, `forward_ports`, `persist_session`, `proxy`, `port_knock`;
    /// `pinned` is excluded as device-local).
    /// Since Phase 1, create-time init and update-time bump both derive from the
    /// single `connection_clocks!` list, so this set equals the one seeded by
    /// `initial_clocks` — see `initial_clocks_match_bumpable_field_set`.
    #[test]
    fn bump_covers_the_expected_field_set() {
        let old = sample_connection();
        let merged = merge_form_into_connection(&old, every_field_form());
        let mut new = merged;
        new.sort_key = Some("m".into());
        bump_changed_clocks(&old, &mut new, "2026-02-02T00:00:00Z");

        let mut keys: Vec<String> = new.clocks.keys().cloned().collect();
        keys.sort();
        let mut expected = vec![
            "agent_forwarding",
            "ask_vars_each_time",
            "auth_timeout_secs",
            "auth_type",
            "connection_type",
            "database",
            "detected_ports",
            "distro",
            "env_vars",
            "folder_id",
            "forward_ports",
            "ftp_secure",
            "host",
            "icon",
            "identity_id",
            "jump_hosts",
            "keepalive_preset",
            "key_id",
            "legacy_algorithms",
            "local",
            "login_scripts",
            "login_steps",
            "name",
            "netbird",
            "notes",
            "persist_session",
            "ping_disabled",
            "port",
            "post_command",
            "post_snippet_id",
            "pre_command",
            "pre_command_mode",
            "pre_snippet_id",
            "port_knock",
            "proxy",
            "rdp",
            "rdp_gateway",
            "serial_auto_reconnect",
            "serial_baud",
            "serial_data_bits",
            "serial_flow_control",
            "serial_parity",
            "serial_port",
            "serial_stop_bits",
            "share_connection",
            "shell_integration",
            "sort_key",
            "ssh_agent",
            "tags",
            "telnet_local_echo",
            "terminal_encoding",
            "username",
            "vault_id",
            "vnc",
            "wake_on_lan",
            "web_secure",
            "webdav_url",
        ];
        expected.sort();
        assert_eq!(keys, expected);
        assert_eq!(keys.len(), 57);
    }

    /// Phase 1 reconciliation: the clocks seeded for a brand-new connection
    /// (`initial_clocks` → `CLOCK_FIELDS`) must be exactly the set of fields that
    /// `bump_changed_clocks` can later stamp. Before Phase 1 these diverged
    /// (24 seeded vs 27 bumpable); this test pins that they no longer can.
    #[test]
    fn initial_clocks_match_bumpable_field_set() {
        use std::collections::HashSet;

        let now = "2026-02-02T00:00:00Z";
        let seeded: HashSet<String> = initial_clocks(now).into_keys().collect();

        let old = sample_connection();
        let mut new = merge_form_into_connection(&old, every_field_form());
        new.sort_key = Some("m".into());
        bump_changed_clocks(&old, &mut new, now);
        let bumpable: HashSet<String> = new.clocks.into_keys().collect();

        assert_eq!(seeded, bumpable);
        assert_eq!(seeded.len(), 57);
    }
}
