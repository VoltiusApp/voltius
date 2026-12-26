use super::{get_backend, RemoteFile};
use crate::error::AppError;
use crate::knock::KnockSpec;
use crate::known_hosts::{ConflictPrompt, KnownHostsStore, PendingConflicts};
use crate::proxy::ProxySpec;
use crate::sftp::attrs::{owners, AttrChange, OwnerInfo};
use crate::sftp::SftpManager;
use crate::ssh::auth_prompt::PendingPrompts;
use crate::ssh::client::{self, HopRoute, JumpHostConnect};
use crate::ssh::session::SessionManager;
use std::sync::Arc;
use tauri::{AppHandle, State};

// ── Session lifecycle ─────────────────────────────────────────────────────────

/// Cancel an in-progress transfer.
#[tauri::command]
pub async fn sftp_cancel_transfer(
    sftp_state: State<'_, SftpManager>,
    transfer_id: String,
) -> Result<(), String> {
    sftp_state.cancel_transfer(&transfer_id).await;
    Ok(())
}

/// Mark a transfer about to start as a retry, so folder copies skip files already landed.
#[tauri::command]
pub async fn sftp_mark_resume(transfer_id: String) -> Result<(), String> {
    super::resume::mark_resume(&transfer_id);
    Ok(())
}

/// Standalone SFTP connection — no terminal session needed.
#[tauri::command]
pub async fn sftp_connect(
    app: AppHandle,
    sftp_state: State<'_, SftpManager>,
    known_hosts: State<'_, Arc<KnownHostsStore>>,
    connect_id: String,
    host: String,
    port: u16,
    username: String,
    password: Option<String>,
    private_key: Option<String>,
    passphrase: Option<String>,
    jump_hosts: Option<Vec<JumpHostConnect>>,
    keepalive_interval_secs: u64,
    keepalive_max: usize,
    legacy_algorithms: Option<bool>,
    auth_timeout_secs: Option<u64>,
    proxy: Option<ProxySpec>,
    relink: Option<String>,
    knock: Option<KnockSpec>,
    pending_prompts: State<'_, Arc<PendingPrompts>>,
    interactive: Option<bool>,
) -> Result<String, AppError> {
    sftp_state
        .connect(
            &app,
            &connect_id,
            &host,
            port,
            &username,
            password.as_deref(),
            private_key.as_deref(),
            passphrase.as_deref(),
            jump_hosts.unwrap_or_default(),
            Arc::clone(&*known_hosts),
            keepalive_interval_secs,
            keepalive_max,
            legacy_algorithms.unwrap_or(false),
            client::auth_timeout(auth_timeout_secs),
            HopRoute { proxy, knock },
            relink.as_deref(),
            interactive
                .unwrap_or(false)
                .then(|| Arc::clone(&*pending_prompts)),
        )
        .await
}

#[tauri::command]
pub async fn sftp_open(
    ssh_state: State<'_, SessionManager>,
    sftp_state: State<'_, SftpManager>,
    session_id: String,
) -> Result<String, String> {
    let handle = ssh_state.get_session_handle(&session_id).await?;
    sftp_state.open(handle).await
}

/// Standalone FTP / explicit-FTPS connection. Returns an `sftpId` usable with
/// all the `sftp_*` browse/transfer commands.
#[tauri::command]
pub async fn ftp_connect(
    sftp_state: State<'_, SftpManager>,
    host: String,
    port: u16,
    username: String,
    password: Option<String>,
    secure: bool,
) -> Result<String, String> {
    sftp_state
        .connect_ftp(&host, port, &username, password.as_deref(), secure)
        .await
}

/// `interactive`: the caller shows the certificate-conflict dialog for `connect_id`.
#[tauri::command]
pub async fn webdav_connect(
    app: AppHandle,
    sftp_state: State<'_, SftpManager>,
    known_hosts: State<'_, Arc<KnownHostsStore>>,
    pending: State<'_, Arc<PendingConflicts>>,
    connect_id: String,
    url: String,
    username: String,
    password: Option<String>,
    proxy: Option<ProxySpec>,
    interactive: bool,
) -> Result<String, AppError> {
    let prompt = interactive.then(|| {
        ConflictPrompt::via_app(
            app,
            "sftp-host-key-conflict",
            connect_id,
            Arc::clone(&*pending),
        )
    });
    sftp_state
        .connect_webdav(
            &url,
            &username,
            password.as_deref().unwrap_or_default(),
            proxy,
            Arc::clone(&*known_hosts),
            prompt,
        )
        .await
}

#[tauri::command]
pub async fn sftp_close(sftp_state: State<'_, SftpManager>, sftp_id: String) -> Result<(), String> {
    sftp_state.close(&sftp_id).await;
    Ok(())
}

// ── Stat ─────────────────────────────────────────────────────────────────────

/// Returns Some(is_dir) if path exists, None if it doesn't.
#[tauri::command]
pub async fn sftp_stat(
    sftp_state: State<'_, SftpManager>,
    sftp_id: String,
    path: String,
) -> Result<Option<bool>, String> {
    get_backend(&sftp_state, &sftp_id).await?.stat(&path).await
}

// ── File browser ──────────────────────────────────────────────────────────────

#[tauri::command]
pub async fn sftp_list_dir(
    sftp_state: State<'_, SftpManager>,
    sftp_id: String,
    path: String,
) -> Result<Vec<RemoteFile>, AppError> {
    get_backend(&sftp_state, &sftp_id)
        .await?
        .list_dir(&path)
        .await
}

#[tauri::command]
pub async fn sftp_canonicalize(
    sftp_state: State<'_, SftpManager>,
    sftp_id: String,
    path: String,
) -> Result<String, AppError> {
    get_backend(&sftp_state, &sftp_id)
        .await?
        .canonicalize(&path)
        .await
}

#[tauri::command]
pub async fn sftp_mkdir(
    sftp_state: State<'_, SftpManager>,
    sftp_id: String,
    path: String,
) -> Result<(), AppError> {
    get_backend(&sftp_state, &sftp_id).await?.mkdir(&path).await
}

#[tauri::command]
pub async fn sftp_touch(
    sftp_state: State<'_, SftpManager>,
    sftp_id: String,
    path: String,
) -> Result<(), AppError> {
    get_backend(&sftp_state, &sftp_id).await?.touch(&path).await
}

#[tauri::command]
pub async fn sftp_rename(
    sftp_state: State<'_, SftpManager>,
    sftp_id: String,
    from: String,
    to: String,
) -> Result<(), AppError> {
    get_backend(&sftp_state, &sftp_id)
        .await?
        .rename(&from, &to)
        .await
}

#[tauri::command]
pub async fn sftp_delete(
    sftp_state: State<'_, SftpManager>,
    sftp_id: String,
    path: String,
) -> Result<(), AppError> {
    get_backend(&sftp_state, &sftp_id)
        .await?
        .delete(&path)
        .await
}

// ── Attributes ────────────────────────────────────────────────────────────────

/// Owner and group of each path, or None when the host has no POSIX shell to ask.
#[tauri::command]
pub async fn sftp_owners(
    sftp_state: State<'_, SftpManager>,
    sftp_id: String,
    paths: Vec<String>,
) -> Result<Option<Vec<OwnerInfo>>, AppError> {
    let backend = get_backend(&sftp_state, &sftp_id).await?;
    Ok(owners(&*backend, &paths).await)
}

#[tauri::command]
pub async fn sftp_set_attrs(
    sftp_state: State<'_, SftpManager>,
    sftp_id: String,
    change: AttrChange,
) -> Result<(), AppError> {
    if change.paths.is_empty() {
        return Ok(());
    }
    get_backend(&sftp_state, &sftp_id)
        .await?
        .set_attrs(&change)
        .await
}
