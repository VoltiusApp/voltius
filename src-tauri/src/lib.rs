// Many Tauri command handlers take a wide parameter list that mirrors the
// JS-side `invoke` call (host, port, user, key, …). Bundling these into param
// structs would change the JS-facing API, so the lint is allowed crate-wide
// rather than worked around per-call.
#![allow(clippy::too_many_arguments)]

#[cfg(target_os = "android")]
mod android_ctx;
mod app_lock;
pub mod auth;
mod browser_return;
pub mod cli;
pub mod cli_state;
mod clock;
mod commands;
mod connect_cancel;
mod crypto;
mod database;
mod device_approval;
mod device_files;
mod device_trust;
mod docker;
mod error;
mod ftp;
mod host_authorities;
mod host_links;
mod ios_native;
#[cfg(target_os = "android")]
mod keychain_android;
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
mod keychain_bundle;
#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
mod keychain_chunked;
mod knock;
mod known_hosts;
mod lan_sync;
#[cfg(target_os = "linux")]
mod linux_gfx;
mod local;
#[cfg(desktop)]
mod main_window;
pub mod mcp;
mod metrics;
mod network_watch;
mod password_managers;
pub mod policy;
mod port_forward;
mod processes;
mod proxmox;
mod proxy;
mod recent_ids;
mod remote_desktop;
mod scratch;
mod serial;
mod sftp;
mod shell_integration;
mod ssh;
mod storage;
mod sysinfo_support;
mod system_auth;
mod system_bars;
mod telnet;
mod terminal_kbd;
mod terminal_output;
#[cfg(desktop)]
mod terminal_windows;
mod tls;
mod tmux_pin;
#[cfg(target_os = "macos")]
mod traffic_lights;
#[cfg(target_os = "linux")]
mod undecorated_resize;
mod updater;
mod vault_auth;
mod wake;
mod web_proxy;
mod webdav;
#[cfg(windows)]
mod webview2_pinch;
#[cfg(windows)]
mod webview2_recovery;
#[cfg(windows)]
mod win_security;
#[cfg(windows)]
mod windows_jump_list;

use commands::http::HttpSseStreamManager;
use docker::stream::DockerLogStreamManager;
use known_hosts::{KnownHostsStore, PendingConflicts};
use local::session::LocalSessionManager;
use metrics::stream::MetricsStreamManager;
use port_forward::PortForwardManager;
use processes::stream::ProcessStreamManager;
use serial::connect::SerialSessionManager;
use sftp::SftpManager;
use ssh::session::SessionManager;
use std::sync::Arc;
use storage::secrets::SecretsStore;

#[tauri::command]
fn force_quit(app: tauri::AppHandle) {
    app.exit(0);
}

/// Register the OS-native credential store as keyring-core's default. Exactly one
/// branch is active per target; other platforms get a no-op (keychain unavailable).
fn init_keychain_store() -> keyring_core::Result<()> {
    desktop_keychain_store(true)?;
    #[cfg(target_os = "android")]
    keyring_core::set_default_store(crate::keychain_android::Store::new());
    #[cfg(target_os = "ios")]
    keyring_core::set_default_store(apple_native_keyring_store::protected::Store::new()?);
    Ok(())
}

/// `allow_volatile` lets keyring-less Linux fall back to keyutils, which the desktop app would not read after a reboot.
#[cfg_attr(not(target_os = "linux"), allow(unused_variables))]
pub(crate) fn desktop_keychain_store(allow_volatile: bool) -> keyring_core::Result<()> {
    #[cfg(target_os = "linux")]
    {
        // Prefer the persistent Secret Service (gnome-keyring/KWallet). The kernel
        // keyutils store is volatile — credentials vanish on logout/reboot, which
        // breaks auto-login and leaves the unlock screen unable to find account_id.
        // Headless/server Linux may have no Secret Service daemon; fall back to the
        // volatile keyutils store there so the app still runs (no persistence).
        match dbus_secret_service_keyring_store::Store::new() {
            Ok(store) => keyring_core::set_default_store(store),
            Err(e) if allow_volatile => {
                log::warn!(
                    "Secret Service unavailable ({e}); falling back to volatile keyutils keyring"
                );
                keyring_core::set_default_store(
                    linux_keyutils_keyring_store::Store::new_with_configuration(
                        &std::collections::HashMap::<&str, &str>::new(),
                    )?,
                );
            }
            Err(e) => return Err(e),
        }
    }
    #[cfg(target_os = "macos")]
    keyring_core::set_default_store(keychain_bundle::Store::new(
        apple_native_keyring_store::keychain::Store::new_with_configuration(
            &std::collections::HashMap::<&str, &str>::new(),
        )?,
        |service| service == commands::keychain::service(),
    ));
    #[cfg(target_os = "windows")]
    {
        let native = windows_native_keyring_store::Store::new_with_configuration(
            &std::collections::HashMap::<&str, &str>::new(),
        )?;
        keyring_core::set_default_store(keychain_chunked::Store::new(
            native,
            |service| service == commands::keychain::service(),
            keychain_chunked::WINDOWS_MAX_UNITS,
        ));
    }
    Ok(())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    // WebKitGTK white-window workarounds (AppImage/Wayland/NVIDIA). Must be
    // the very first thing: env vars have to land before WebKit initializes,
    // and its re-exec path must run before any threads exist.
    #[cfg(target_os = "linux")]
    linux_gfx::apply_startup_workarounds();

    // The RD Gateway's TLS reads OpenSSL-style roots, which Android keeps here.
    #[cfg(target_os = "android")]
    if std::env::var_os("SSL_CERT_DIR").is_none() {
        std::env::set_var("SSL_CERT_DIR", "/system/etc/security/cacerts");
    }

    // Tauri's default async runtime uses tokio's default worker-thread stack,
    // which on Windows is too small for process_kill's call chain (sysinfo
    // refresh / russh channel I/O) and overflows the stack
    // (STATUS_STACK_OVERFLOW, 0xc00000fd), aborting the whole process. Register
    // a runtime with a generous stack so commands get the headroom Linux gives
    // by default. Must run before any async_runtime use.
    let runtime = tokio::runtime::Builder::new_multi_thread()
        .enable_all()
        .thread_stack_size(8 * 1024 * 1024)
        .build()
        .expect("failed to build tokio runtime");
    tauri::async_runtime::set(runtime.handle().clone());
    std::mem::forget(runtime); // runtime must outlive the app

    // keyring-core requires registering a platform credential store before any
    // `Entry` use. We register only the native store per-OS (keyutils on Linux,
    // Keychain on macOS, Credential Manager on Windows) to avoid the `keyring`
    // umbrella crate, which also pulls in a SQLite (turso) keystore we don't use.
    if let Err(e) = init_keychain_store() {
        log::error!("Failed to initialize OS keychain store: {e}");
    }

    #[allow(unused_mut)]
    let mut builder = tauri::Builder::default();

    // Must be the first plugin registered (the plugin's own requirement).
    // Without it a second launch — the user clicking the icon while Voltius is
    // already running — spawns a process that cannot create its webview,
    // because WebView2 refuses the user-data folder the live instance holds
    // ("failed to create webview: 0x800700AA, resource in use"), leaving a dead
    // window. Raise the running window instead.
    #[cfg(desktop)]
    {
        builder = builder.plugin(tauri_plugin_single_instance::init(|app, argv, _cwd| {
            use tauri::Manager;
            if argv.iter().skip(1).any(|arg| arg == "--new-window") {
                terminal_windows::request_window(app);
                return;
            }
            // get_webview_window() finds nothing while a web tab's webview shares the window.
            if let Some(window) = app.get_window("main") {
                let _ = window.unminimize();
                let _ = window.show();
                let _ = window.set_focus();
            }
            // Windows and Linux deliver a warm deep link as an argument to the
            // second process, which single-instance kills — without this the
            // URL dies with it.
            crate::host_links::forward_second_instance(app, &argv);
            use tauri_plugin_deep_link::DeepLinkExt;
            app.deep_link().handle_cli_arguments(argv.into_iter());
        }));
    }

    builder = builder
        .plugin(tauri_plugin_deep_link::init())
        .plugin(tauri_plugin_shell::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_clipboard_manager::init())
        .plugin(
            tauri_plugin_log::Builder::new()
                .clear_targets()
                .target(tauri_plugin_log::Target::new(
                    tauri_plugin_log::TargetKind::Stdout,
                ))
                .target(tauri_plugin_log::Target::new(
                    tauri_plugin_log::TargetKind::LogDir {
                        file_name: Some("voltius".into()),
                    },
                ))
                .max_file_size(5_000_000)
                .rotation_strategy(tauri_plugin_log::RotationStrategy::KeepOne)
                // Sink is permissive at Debug; the *process* level (set in
                // setup, toggled by set_verbose_logging) decides what reaches it.
                .level(log::LevelFilter::Debug)
                .format(|out, message, record| {
                    out.finish(format_args!(
                        "[{}][{}][{}] {}",
                        chrono::Local::now().format("%Y-%m-%d %H:%M:%S%.3f"),
                        record.level(),
                        record.target(),
                        voltius_diagnostics::redact(&message.to_string())
                    ))
                })
                .build(),
        )
        .plugin(tauri_plugin_dialog::init());

    #[cfg(desktop)]
    {
        builder = builder
            .plugin(tauri_plugin_updater::Builder::new().build())
            .plugin(tauri_plugin_notification::init())
            .plugin(main_window::state_plugin());
    }

    #[cfg(target_os = "macos")]
    {
        builder = terminal_windows::with_new_window_menu(builder);
    }

    builder
        // A reload destroys the listener that would answer bridge requests.
        // Without this every in-flight request hangs until its timeout.
        .on_page_load(|webview, payload| {
            use tauri::Manager;
            if webview.label() == "main"
                && payload.event() == tauri::webview::PageLoadEvent::Started
            {
                let app = webview.app_handle().clone();
                #[cfg(desktop)]
                terminal_windows::close_for_reload(&app);
                let devices = app.clone();
                // Drain before returning: a connect from the new page must see the new reload count.
                let drained = app.state::<device_files::link::DeviceLinks>().drain();
                tauri::async_runtime::spawn(app.state::<database::DbSessions>().close_all());
                app.state::<remote_desktop::DesktopSessions>().close_all();
                app.state::<telnet::TelnetSessions>().close_all();
                tauri::async_runtime::spawn(async move {
                    commands::device_files::close_sessions(
                        &devices.state::<SftpManager>(),
                        drained,
                    )
                    .await;
                });
                tauri::async_runtime::spawn(async move {
                    let state = app.state::<Arc<mcp::McpState>>();
                    // Order matters: close the gate first so nothing new can
                    // register between the drain below and the new page's
                    // consumer calling `mcp_consumer_ready` — see Bridge::ready.
                    state.bridge.set_ready(false);
                    state.bridge.invalidate_all("the app window reloaded").await;
                });
            }
        })
        .setup(|app| {
            host_links::capture_launch_args();
            use tauri::Manager;

            // Verbose logging auto-reverts on every launch: always start at Info.
            log::set_max_level(log::LevelFilter::Info);

            #[cfg(desktop)]
            {
                #[cfg(windows)]
                windows_jump_list::install(&app.config().identifier);
                terminal_windows::create_main(app)?;
                main_window::restore_and_show(app.handle());
                #[cfg(target_os = "macos")]
                main_window::watch_fullscreen(app.handle());
            }

            #[cfg(target_os = "ios")]
            {
                crate::ios_native::hide_keyboard_accessory_bar();
                crate::policy::managed_ios::watch(app.handle().clone());
            }

            // On Android `dirs::config_dir()` resolves to an unwritable cwd, so
            // pin generic file storage (connections, plugins, identities, …) to
            // the app's scoped data dir — the same dir the vault already uses.
            #[cfg(target_os = "android")]
            if let Ok(dir) = app.path().app_data_dir() {
                crate::storage::config::set_config_dir(dir.join("voltius"));
            }
            if let Ok(dir) = crate::scratch::app_scratch_dir(app.handle()) {
                voltius_db::set_scratch_dir(dir);
            }

            // Dev builds never ran an installer, so the OS has no scheme
            // registration; release registration is the installer's job.
            #[cfg(all(desktop, debug_assertions))]
            {
                use tauri_plugin_deep_link::DeepLinkExt;
                if let Err(e) = app.deep_link().register("voltius") {
                    log::warn!("dev deep-link registration failed: {e}");
                }
            }

            #[cfg(desktop)]
            app.manage(updater::UpdaterState::default());
            #[cfg(target_os = "android")]
            android_ctx::set_app(app.handle());
            commands::uploads::sweep_stale_copies(app.handle());
            crate::local::session::sweep_stale_key_files(app.handle());
            app.manage(KnownHostsStore::load());
            app.manage(std::sync::Arc::new(
                crate::ssh::auth_prompt::PendingPrompts::new(),
            ));
            app.manage(crate::password_managers::bitwarden::BwSession::default());
            app.manage(app_lock::AppLock::load());
            app.manage(app_lock::LastActive::load());
            app.manage(browser_return::BrowserReturn::default());
            app.manage(Arc::new(PendingConflicts::new()));
            app.manage(PortForwardManager::new(app.handle().clone()));
            app.manage(Arc::new(mcp::McpState::new()));
            app.manage(web_proxy::WebProxies::default());
            network_watch::start(app.handle().clone());

            #[cfg(all(desktop, not(debug_assertions)))]
            updater::spawn_background_checks(app.handle().clone());

            Ok(())
        })
        .manage(DockerLogStreamManager::new())
        .manage(HttpSseStreamManager::new())
        .manage(MetricsStreamManager::new())
        .manage(ProcessStreamManager::new())
        .manage(commands::host_exec::HostExecs::default())
        .manage(SessionManager::new())
        .manage(connect_cancel::ConnectCancels::default())
        .manage(LocalSessionManager::new())
        .manage(terminal_output::TerminalOutputs::default())
        .manage(SecretsStore::new())
        .manage(SftpManager::new())
        .manage(SerialSessionManager::new())
        .manage(telnet::TelnetSessions::default())
        .manage(commands::lan_sync::LanSyncState::default())
        .manage(device_files::link::DeviceLinks::default())
        .manage(database::DbSessions::default())
        .manage(database::pgpass::PgpassListing::default())
        .manage(remote_desktop::DesktopSessions::default())
        .invoke_handler(tauri::generate_handler![
            #[cfg(desktop)]
            terminal_windows::terminal_window_ready,
            #[cfg(desktop)]
            terminal_windows::take_window_requests,
            #[cfg(desktop)]
            terminal_windows::title_bar_double_click_action,
            auth::auth_challenge,
            auth::auth_device,
            auth::auth_login,
            auth::auth_second_factor,
            auth::auth_passkey_start,
            force_quit,
            updater::updater_restart,
            updater::updater_check,
            updater::updater_get_state,
            commands::greet,
            commands::get_platform,
            app_lock::app_lock_get,
            app_lock::app_lock_set,
            app_lock::app_lock_hide_in_recents,
            app_lock::app_lock_last_active,
            app_lock::app_lock_touch,
            browser_return::browser_return_start,
            browser_return::browser_return_wait,
            browser_return::browser_return_stop,
            device_approval::device_approval_share,
            device_approval::device_approval_numbers,
            device_approval::device_approval_seal,
            device_approval::device_approval_open,
            system_auth::system_auth_available,
            system_auth::system_auth_verify,
            system_bars::set_system_bars,
            terminal_kbd::terminal_show_keyboard,
            terminal_kbd::terminal_hide_keyboard,
            terminal_kbd::terminal_selection_touch_feed,
            commands::diagnostics::set_verbose_logging,
            commands::diagnostics::create_bug_report,
            commands::ping::ping_host,
            commands::ping::ping_host_via_jumps,
            commands::ping::ping_session,
            commands::connections::connection_list,
            commands::connections::connection_deleted_at,
            commands::connections::connection_save,
            commands::connections::connection_update,
            commands::connections::connection_adopt,
            commands::connections::connection_delete,
            commands::connections::connection_set_distro,
            commands::connections::connection_set_last_used,
            commands::web_host::web_host_open,
            commands::web_host::web_pane_sync,
            commands::web_host::web_pane_close,
            commands::web_host::web_favicon,
            commands::folders::folder_list,
            commands::folders::folder_save,
            commands::folders::folder_update,
            commands::folders::folder_adopt,
            commands::folders::folder_delete,
            commands::folders::folder_move_objects,
            commands::sort_keys::vault_set_sort_keys,
            commands::identities::identity_list,
            commands::identities::identity_save,
            commands::identities::identity_update,
            commands::identities::identity_adopt,
            commands::identities::identity_delete,
            commands::keys::key_list,
            commands::keys::key_save,
            commands::keys::key_update,
            commands::keys::key_adopt,
            commands::keys::key_delete,
            commands::keygen::generate_ssh_keypair,
            commands::keygen::ssh_public_key_from_private,
            commands::keygen::ssh_certificate_info,
            commands::vault::vault_status,
            commands::vault::vault_reset,
            commands::vault::config_wipe,
            commands::vault::account_profile_swap,
            commands::vault::account_profile_drop,
            commands::vault::get_machine_fingerprint,
            commands::vault::os_user_name,
            commands::crypto::derive_keys,
            commands::crypto::derive_gist_key,
            commands::crypto::generate_keypair,
            commands::crypto::wrap_user_secrets_cmd,
            commands::crypto::unwrap_user_secrets_cmd,
            commands::crypto::generate_user_secrets_cmd,
            commands::team_crypto::derive_x25519_keypair,
            commands::team_crypto::x25519_public_from_private,
            commands::team_crypto::generate_session_key,
            commands::team_crypto::x25519_wrap_key,
            commands::team_crypto::x25519_unwrap_key,
            commands::keychain::keychain_get,
            commands::keychain::keychain_set,
            commands::keychain::keychain_delete,
            commands::vault_secret::vault_secret_state,
            commands::vault_secret::vault_secret_seal_available,
            commands::vault_secret::vault_secret_key_protection,
            commands::vault_secret::vault_secret_get,
            commands::vault_secret::vault_secret_set,
            commands::vault_secret::vault_secret_bind,
            commands::vault_secret::vault_secret_unbind,
            commands::vault_secret::vault_secret_clear,
            commands::vault_secret::vault_secret_export,
            commands::vault_secret::vault_secret_import,
            commands::vault_secret::vault_secret_store_device_key,
            commands::vault_secret::vault_secret_remembers,
            commands::vault_secret::vault_secret_set_remembers,
            storage::secrets::secrets_unlock,
            storage::secrets::secrets_verify,
            storage::secrets::secrets_exists,
            storage::secrets::secrets_lock,
            storage::secrets::secrets_reencrypt,
            storage::secrets::secrets_rekey,
            storage::secrets::secrets_get,
            storage::secrets::secrets_set,
            storage::secrets::secrets_delete,
            storage::secrets::secrets_purge,
            storage::secrets::secrets_quarantine,
            storage::secrets::secrets_backups,
            storage::secrets::secrets_restore,
            commands::sync::backup_export,
            commands::sync::backup_import,
            commands::sync::backup_decrypt,
            commands::sync::state_export_raw,
            commands::sync::state_import,
            commands::sync::encrypt_payload,
            commands::sync::theme_load,
            commands::sync::theme_save,
            commands::sync::settings_load,
            commands::sync::updater_get_auto,
            commands::sync::updater_set_auto,
            commands::sync::settings_save,
            commands::sync::live_sessions_load,
            commands::sync::live_sessions_save,
            commands::sync::ssh_config_state_load,
            commands::sync::ssh_config_state_save,
            commands::sync::device_hostname,
            commands::policy::policy_load,
            commands::policy::policy_check_team_doc,
            commands::cli_state::cli_pending_load,
            commands::cli_state::cli_pending_settle,
            commands::cli_state::cli_mirror_save,
            commands::cli_state::cli_logout_marker_take,
            commands::lan_sync::lan_sync_start,
            commands::lan_sync::lan_sync_stop,
            commands::lan_sync::lan_sync_forget,
            commands::lan_sync::lan_sync_clear_scope,
            commands::lan_sync::lan_sync_broadcast,
            commands::lan_sync::lan_sync_take_blob,
            commands::lan_sync::lan_sync_peers,
            commands::lan_sync::lan_sync_set_paused,
            commands::device_files::device_files_connect,
            #[cfg(desktop)]
            commands::device_files::device_files_start,
            #[cfg(desktop)]
            commands::device_files::device_files_stop,
            #[cfg(desktop)]
            commands::device_files::device_files_get_config,
            #[cfg(desktop)]
            commands::device_files::device_files_set_config,
            #[cfg(desktop)]
            commands::device_files::device_files_answer,
            #[cfg(desktop)]
            commands::device_files::device_files_disconnect,
            #[cfg(desktop)]
            commands::device_files::device_files_pending,
            commands::lan_sync::lan_sync_learn,
            commands::lan_sync::lan_sync_pair_open,
            commands::lan_sync::lan_sync_pair_close,
            commands::lan_sync::lan_sync_pair_confirm,
            commands::lan_sync::lan_sync_pair_cancel,
            commands::lan_sync::lan_sync_set_members,
            commands::lan_sync::lan_sync_device_key,
            commands::ssh::ssh_connect,
            commands::ssh::container_exec_open,
            commands::ssh::ssh_disconnect,
            commands::ssh::ssh_send_input,
            commands::ssh::ssh_resize,
            commands::ssh::ssh_set_terminal_colors,
            commands::ssh::ssh_set_output_paused,
            commands::ssh::ssh_detect_distro,
            commands::ssh::ssh_detect_distro_direct,
            commands::ssh::ssh_get_system_info,
            commands::ssh::ssh_exec_command,
            commands::ssh::ssh_run_command,
            connect_cancel::connect_cancel,
            commands::ssh::ssh_kill_persistent,
            commands::known_hosts::known_host_list,
            commands::known_hosts::known_host_delete,
            commands::known_hosts::known_host_move_vault,
            commands::known_hosts::known_host_copy_vault,
            commands::known_hosts::known_host_resolve,
            commands::known_hosts::known_host_cancel,
            commands::auth_prompt::auth_prompt_answer,
            commands::auth_prompt::auth_prompt_cancel,
            commands::known_hosts::known_host_trust,
            commands::known_hosts::host_authority_list,
            commands::known_hosts::host_authority_add,
            commands::known_hosts::host_authority_delete,
            commands::known_hosts::host_authority_import_openssh,
            commands::known_hosts::host_authority_import_text,
            commands::password_managers::pm_status,
            commands::password_managers::pm_unlock,
            commands::password_managers::pm_forget,
            commands::password_managers::pm_list,
            commands::password_managers::pm_read,
            commands::password_managers::pm_links_load,
            commands::password_managers::pm_links_save,
            commands::local::local_list_shells,
            commands::local::local_program_exists,
            commands::local::local_connect,
            commands::local::local_ready,
            local::trust::local_host_trust,
            local::trust::local_host_trusted,
            local::trust::local_host_revoke,
            terminal_output::terminal_output_attach,
            terminal_output::terminal_output_detach,
            commands::local::local_disconnect,
            commands::local::local_startup_settled,
            commands::local::local_send_input,
            commands::local::local_resize,
            commands::http::http_request,
            commands::http::http_sse_start,
            commands::http::http_sse_stop,
            commands::termius::termius_extract,
            commands::termius::termius_extract_debug,
            commands::termius::termius_extract_leveldb_keys,
            commands::mobaxterm::mobaxterm_extract,
            commands::putty::putty_sessions,
            commands::openssh::openssh_config_read,
            commands::securecrt::securecrt_read_config,
            commands::securecrt::securecrt_decrypt,
            commands::filezilla::filezilla_sites,
            commands::remmina::remmina_read_profiles,
            commands::zoc::zoc_host_directory,
            commands::fs::fs_home_dir,
            commands::fs::fs_list_dir,
            commands::wsl::wsl_list_distros,
            commands::wsl::wsl_home_dir,
            commands::fs::fs_read_text_home,
            commands::fs::fs_write_text_home,
            commands::fs::fs_exists_home,
            commands::fs::fs_stat,
            commands::fs::fs_read_bytes,
            commands::fs::fs_read_file,
            commands::fs::fs_read_image,
            commands::clipboard::clipboard_write_rgba,
            commands::fs::fs_write_file,
            commands::fs::fs_mkdir,
            commands::fs::fs_rename,
            commands::fs::fs_delete,
            commands::fs::fs_touch,
            commands::fs::fs_copy,
            commands::fs::fs_compress,
            commands::fs::fs_extract,
            commands::fs::fs_owners,
            commands::fs::fs_set_attrs,
            commands::sftp::editor::sftp_read_file,
            commands::sftp::editor::sftp_read_image,
            commands::sftp::paste::paste_image_read,
            commands::sftp::paste::paste_image_upload,
            commands::sftp::editor::sftp_write_file,
            commands::sftp::sftp_cancel_transfer,
            commands::sftp::sftp_mark_resume,
            commands::sftp::sftp_stat,
            commands::sftp::sftp_connect,
            remote_desktop::desktop_open,
            remote_desktop::desktop_input,
            remote_desktop::desktop_clipboard,
            remote_desktop::desktop_visible,
            remote_desktop::desktop_frame_done,
            remote_desktop::desktop_resize,
            remote_desktop::desktop_close,
            remote_desktop::desktop_files_fetch,
            remote_desktop::desktop_files_offer,
            remote_desktop::desktop_files_zip,
            #[cfg(desktop)]
            remote_desktop::desktop_drag_out,
            database::db_open,
            database::db_databases,
            database::db_execute,
            database::db_schema,
            database::db_object_names,
            database::db_export_table,
            database::db_export_results,
            database::db_import_inspect,
            database::db_import_table,
            database::db_tool_cancel,
            database::db_dump,
            database::db_schema_diff,
            database::db_schema_diff_script,
            database::db_data_diff,
            database::db_copy_plan,
            database::db_write_effects,
            database::db_copy_table,
            database::db_diff_script_path,
            database::db_diff_script_clear,
            database::db_restore_inspect,
            database::db_restore,
            database::db_cancel,
            database::db_server_activity,
            database::db_end_session,
            database::db_users,
            database::db_user_grants,
            database::db_user_statements,
            database::db_user_change,
            database::db_monitor_close,
            database::db_close,
            database::db_split,
            database::db_apply_changes,
            database::db_preview_changes,
            database::db_edit_source,
            database::db_describe_table,
            database::db_table_references,
            database::db_design_plan,
            database::db_design_apply,
            database::db_schema_snapshot,
            database::db_object_definition,
            database::db_table_rows,
            database::db_table_count,
            database::db_table_query_text,
            database::db_table_values,
            database::db_end_transaction,
            database::db_transaction_state,
            database::pgpass::db_pgpass_entries,
            database::pgpass::db_pgpass_password,
            commands::sftp::ftp_connect,
            commands::sftp::webdav_connect,
            commands::sftp::sftp_open,
            commands::sftp::sftp_close,
            commands::sftp::sftp_list_dir,
            commands::sftp::sftp_canonicalize,
            commands::sftp::sftp_mkdir,
            commands::sftp::sftp_touch,
            commands::sftp::sftp_rename,
            commands::sftp::sftp_delete,
            commands::sftp::sftp_owners,
            commands::sftp::sftp_set_attrs,
            commands::sftp::sftp_upload,
            commands::sftp::sftp_download,
            commands::sftp::sftp_upload_dir,
            commands::sftp::sftp_download_dir,
            commands::sftp::sftp_transfer,
            commands::sftp::sftp_transfer_dir,
            commands::sftp::sftp_compress,
            commands::sftp::sftp_extract,
            commands::sftp::sftp_upload_dir_tar,
            commands::sftp::sftp_download_dir_tar,
            commands::sftp::sftp_transfer_dir_tar,
            commands::sftp::sftp_tar_available,
            commands::sftp::sftp_can_exec,
            commands::sftp::sftp_upload_batch_tar,
            commands::sftp::sftp_download_batch_tar,
            commands::downloads::download_temp_path,
            commands::downloads::download_dir_get,
            commands::downloads::download_dir_pick,
            commands::downloads::download_dir_clear,
            commands::downloads::download_publish,
            commands::uploads::upload_pick,
            commands::uploads::upload_drop_target,
            commands::uploads::upload_stage,
            commands::uploads::upload_stage_clear,
            commands::uploads::upload_stage_chunk,
            ios_native::haptic_perform,
            ios_native::share_files_native,
            commands::sftp::sftp_transfer_batch_tar,
            commands::plugin_storage::plugin_storage_get,
            commands::plugin_storage::plugin_storage_read_strict,
            commands::plugin_storage::plugin_storage_set,
            commands::plugin_storage::plugin_storage_delete,
            commands::plugin_storage::plugin_storage_clear,
            commands::plugin_registry::plugin_registry_load,
            commands::plugin_registry::plugin_registry_save,
            commands::plugins::plugins_list_installed,
            commands::plugins::plugin_read_file,
            commands::plugins::plugin_write_file,
            commands::plugins::plugin_delete,
            commands::plugins::plugin_resolve_path,
            commands::plugins::plugin_read_bundle,
            commands::plugins::plugins_list_seeded,
            commands::plugins::plugin_seeded_read,
            commands::plugins::plugin_fetch_url,
            commands::raw_entities::raw_entity_list,
            commands::raw_entities::raw_entity_put,
            commands::snippets::snippet_list,
            commands::snippets::snippet_create,
            commands::snippets::snippet_update,
            commands::snippets::snippet_adopt,
            commands::snippets::snippet_delete,
            commands::snippets::snippet_folder_list,
            commands::snippets::snippet_folder_create,
            commands::snippets::snippet_folder_update,
            commands::snippets::snippet_folder_adopt,
            commands::snippets::snippet_folder_delete,
            commands::port_forwarding_rules::pf_rule_list,
            commands::port_forwarding_rules::pf_rule_create,
            commands::port_forwarding_rules::pf_rule_update,
            commands::port_forwarding_rules::pf_rule_adopt,
            commands::port_forwarding_rules::pf_rule_delete,
            commands::port_forwarding_rules::pf_rule_duplicate,
            commands::port_forwarding_rules::pf_rule_move_folder,
            commands::port_forwarding_tunnels::pf_get_state,
            commands::port_forwarding_tunnels::pf_forward_detected,
            commands::port_forwarding_tunnels::pf_tunnel_list,
            commands::port_forwarding_tunnels::pf_tunnel_open,
            commands::port_forwarding_tunnels::pf_tunnel_close,
            commands::port_forwarding_tunnels::pf_forward_all,
            commands::port_forwarding_tunnels::pf_set_detect_policy,
            commands::port_forwarding_tunnels::pf_set_paused,
            commands::metrics::metrics_start,
            commands::metrics::metrics_stop,
            commands::processes::processes_start,
            commands::processes::processes_stop,
            commands::processes::process_kill,
            commands::host_exec::host_exec,
            commands::host_exec::host_exec_cancel,
            commands::tmux::ssh_tmux_pin_version,
            commands::tmux::ssh_tmux_status,
            commands::tmux::ssh_tmux_install,
            commands::tmux::ssh_tmux_cancel,
            commands::tmux::ssh_tmux_remove,
            commands::tmux::ssh_tmux_prune,
            commands::sysinfo::get_system_info,
            commands::sysinfo::get_connected_system_info,
            commands::fonts::list_system_fonts,
            commands::docker::docker_list_containers,
            commands::docker::docker_list_images,
            commands::docker::docker_list_volumes,
            commands::docker::docker_list_networks,
            commands::docker::docker_engines,
            commands::docker::docker_discover_databases,
            commands::docker::docker_container_action,
            commands::docker::docker_start_log_stream,
            commands::docker::docker_start_stack_log_stream,
            commands::docker::docker_stop_log_stream,
            commands::docker::docker_remove_image,
            commands::docker::docker_check_image_update,
            commands::docker::docker_pull_image,
            commands::docker::docker_update_image,
            commands::docker::docker_recreate_image_containers,
            commands::docker::docker_container_run_command,
            commands::docker::docker_stack_update,
            commands::docker::docker_remove_volume,
            commands::docker::docker_remove_network,
            commands::docker::docker_prune_images,
            commands::docker::docker_prune_volumes,
            commands::docker::docker_prune_networks,
            commands::docker::docker_system_prune,
            commands::docker::docker_list_stacks,
            commands::docker::docker_list_stack_services,
            commands::docker::docker_stack_action,
            commands::docker::docker_sftp_open,
            commands::proxmox::proxmox_lxc_list,
            commands::proxmox::proxmox_lxc_action,
            commands::proxmox::proxmox_lxc_list_snapshots,
            commands::proxmox::proxmox_lxc_snapshot_create,
            commands::proxmox::proxmox_lxc_snapshot_rollback,
            commands::proxmox::proxmox_lxc_snapshot_delete,
            commands::proxmox::proxmox_lxc_sftp_open,
            serial::connect::serial_list_ports,
            serial::connect::serial_connect,
            serial::connect::serial_write,
            serial::connect::serial_set_line,
            serial::connect::serial_send_break,
            serial::connect::serial_disconnect,
            telnet::telnet_connect,
            telnet::telnet_write,
            telnet::telnet_resize,
            telnet::telnet_disconnect,
            commands::mcp::mcp_bridge_reply,
            commands::mcp::mcp_consumer_ready,
            commands::mcp::mcp_set_enabled,
            commands::mcp::mcp_status,
            commands::mcp::mcp_notify_tools_changed,
            proxy::proxy_detect_system,
            host_links::ssh_link_take,
            host_links::ssh_link_handler_get,
            host_links::ssh_link_handler_set,
            host_links::host_shortcut_create,
            host_links::host_link_verify,
            wake::wake_on_lan,
            ssh::agent::ssh_agent_keys,
            ssh::agent::ssh_agent_path,
            ssh::agent::ssh_agent_socket,
            ssh::agent::ssh_agent_set_path,
            proxy::command::proxy_command_trust,
            proxy::command::proxy_command_trusted,
            proxy::command::proxy_command_revoke,
        ])
        .build({
            let context = tauri::generate_context!();
            #[cfg(desktop)]
            let context = {
                let mut context = context;
                // Install the window.open handler on the configured main webview.
                for window in &mut context.config_mut().app.windows {
                    if window.label == "main" {
                        window.create = false;
                    }
                }
                context
            };
            context
        })
        .expect("error while running tauri application")
        .run(|app, event| {
            if let tauri::RunEvent::Exit = event {
                use tauri::Manager;
                app.state::<SerialSessionManager>().release_all();
                proxy::command::kill_all();
                voltius_desktop::rdp::remove_unfinished();
                crate::local::session::sweep_stale_key_files(app);
                #[cfg(target_os = "macos")]
                main_window::drop_fullscreen_bounds(app);
                #[cfg(desktop)]
                updater::install_pending_on_exit(app);
            }
        });
}
