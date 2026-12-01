use crate::error::AppError;
use crate::host_authorities::{self, HostAuthority};
use crate::known_hosts::{ConflictAction, KnownHostsStore, PendingConflicts};
use crate::storage::config::KnownHost;
use serde::Serialize;
use std::sync::Arc;

#[tauri::command]
pub async fn known_host_list(
    known_hosts: tauri::State<'_, Arc<KnownHostsStore>>,
) -> Result<Vec<KnownHost>, String> {
    Ok(known_hosts.list().await)
}

#[tauri::command]
pub async fn known_host_delete(
    known_hosts: tauri::State<'_, Arc<KnownHostsStore>>,
    id: String,
) -> Result<(), String> {
    known_hosts.delete(&id).await;
    Ok(())
}

#[tauri::command]
pub async fn known_host_move_vault(
    known_hosts: tauri::State<'_, Arc<KnownHostsStore>>,
    id: String,
    vault_id: String,
) -> Result<(), String> {
    known_hosts.move_vault(&id, &vault_id).await;
    Ok(())
}

#[tauri::command]
pub async fn known_host_copy_vault(
    known_hosts: tauri::State<'_, Arc<KnownHostsStore>>,
    id: String,
    vault_id: String,
) -> Result<KnownHost, String> {
    known_hosts
        .copy_to_vault(&id, &vault_id)
        .await
        .ok_or_else(|| format!("Known host {} not found", id))
}

/// What a trust call actually did. `superseded` is empty for a plain add, and
/// carries the entries `replace` soft-deleted — an agent must not be able to
/// overwrite a changed key and report it as a fresh trust.
#[derive(Serialize)]
pub struct TrustOutcome {
    pub entry: KnownHost,
    pub superseded: Vec<KnownHost>,
}

#[tauri::command]
pub async fn known_host_trust(
    known_hosts: tauri::State<'_, Arc<KnownHostsStore>>,
    host: String,
    port: u16,
    fingerprint: String,
    vault_id: Option<String>,
    replace: Option<bool>,
) -> Result<TrustOutcome, String> {
    let vault = vault_id.unwrap_or_else(|| "personal".to_string());
    let (entry, superseded) = known_hosts
        .trust(&host, port, fingerprint, &vault, replace.unwrap_or(false))
        .await?;
    Ok(TrustOutcome { entry, superseded })
}

#[tauri::command]
pub async fn known_host_resolve(
    pending: tauri::State<'_, Arc<PendingConflicts>>,
    session_id: String,
    action: String,
) -> Result<(), String> {
    let conflict_action = match action.as_str() {
        "add_new" => ConflictAction::AddNew,
        "replace" => ConflictAction::Replace,
        _ => ConflictAction::Abort,
    };
    pending.resolve(&session_id, conflict_action).await;
    Ok(())
}

#[tauri::command]
pub async fn known_host_cancel(
    pending: tauri::State<'_, Arc<PendingConflicts>>,
    session_id: String,
) -> Result<(), String> {
    pending.cancel(&session_id).await;
    Ok(())
}

#[tauri::command]
pub async fn host_authority_list(
    known_hosts: tauri::State<'_, Arc<KnownHostsStore>>,
) -> Result<Vec<HostAuthority>, String> {
    Ok(known_hosts.list_authorities().await)
}

/// Trusts a certificate authority for the hosts `patterns` match on `port` (22 when absent,
/// as in OpenSSH; 0 for every port). `None` when it was already trusted.
#[tauri::command]
pub async fn host_authority_add(
    known_hosts: tauri::State<'_, Arc<KnownHostsStore>>,
    patterns: String,
    port: Option<u16>,
    public_key: String,
) -> Result<Option<HostAuthority>, AppError> {
    let authority = host_authorities::new_authority(&patterns, port.unwrap_or(22), &public_key)?;
    Ok(known_hosts.add_authority(authority).await?)
}

#[tauri::command]
pub async fn host_authority_delete(
    known_hosts: tauri::State<'_, Arc<KnownHostsStore>>,
    id: String,
) -> Result<(), AppError> {
    Ok(known_hosts.delete_authority(&id).await?)
}

#[derive(Serialize)]
pub struct AuthorityImport {
    pub added: Vec<HostAuthority>,
    /// Lines already trusted.
    pub existing: usize,
    /// Lines that can't be used here (hashed host names, malformed keys).
    pub skipped: usize,
}

/// Adds the `@cert-authority` lines of ~/.ssh/known_hosts.
#[tauri::command]
pub async fn host_authority_import_openssh(
    known_hosts: tauri::State<'_, Arc<KnownHostsStore>>,
) -> Result<AuthorityImport, AppError> {
    let path = dirs::home_dir()
        .ok_or_else(|| AppError::Msg("Could not find your home folder.".into()))?
        .join(".ssh")
        .join("known_hosts");
    let text = match tokio::fs::read_to_string(&path).await {
        Ok(text) => text,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => String::new(),
        Err(e) => {
            return Err(AppError::caused(
                format!("Could not read {}", path.display()),
                &e,
            ))
        }
    };
    import_known_hosts(&known_hosts, &text).await
}

/// Adds the `@cert-authority` lines of a known_hosts file the user picked.
#[tauri::command]
pub async fn host_authority_import_text(
    known_hosts: tauri::State<'_, Arc<KnownHostsStore>>,
    text: String,
) -> Result<AuthorityImport, AppError> {
    import_known_hosts(&known_hosts, &text).await
}

async fn import_known_hosts(
    known_hosts: &KnownHostsStore,
    text: &str,
) -> Result<AuthorityImport, AppError> {
    let (found, skipped) = host_authorities::from_known_hosts(text);
    let mut outcome = AuthorityImport {
        added: Vec::new(),
        existing: 0,
        skipped,
    };
    for authority in found {
        match known_hosts.add_authority(authority).await? {
            Some(a) => outcome.added.push(a),
            None => outcome.existing += 1,
        }
    }
    Ok(outcome)
}
