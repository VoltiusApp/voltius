//! Desktop only: the CLIs these call don't exist on phones.

use crate::password_managers::bitwarden::{self, BwSession};
use crate::password_managers::{links, onepassword, protonpass, PmItem, PmSecret, PmState};
use serde::Serialize;
use tauri::State;

#[derive(Debug, Clone, Copy, PartialEq)]
pub enum Manager {
    OnePassword,
    Bitwarden,
    ProtonPass,
}

pub fn manager(name: &str) -> Result<Manager, String> {
    match name {
        "onepassword" => Ok(Manager::OnePassword),
        "bitwarden" => Ok(Manager::Bitwarden),
        "protonpass" => Ok(Manager::ProtonPass),
        other => Err(format!("Unknown password manager: {other}")),
    }
}

#[derive(Serialize)]
pub struct PmStatusOut {
    pub state: PmState,
}

/// `quiet`: a background check, which must never prompt (biometrics, passwords).
#[tauri::command]
pub async fn pm_status(
    bw: State<'_, BwSession>,
    manager_id: String,
    quiet: bool,
) -> Result<PmStatusOut, String> {
    let state = match manager(&manager_id)? {
        Manager::OnePassword => onepassword::status(quiet).await,
        Manager::Bitwarden => bitwarden::status(&bw).await,
        Manager::ProtonPass => protonpass::status().await,
    };
    Ok(PmStatusOut { state })
}

/// Bitwarden only: the master password comes from a dialog the user filled in just now.
#[tauri::command]
pub async fn pm_unlock(
    bw: State<'_, BwSession>,
    manager_id: String,
    password: String,
) -> Result<PmState, String> {
    let password = zeroize::Zeroizing::new(password);
    match manager(&manager_id)? {
        Manager::Bitwarden => bitwarden::unlock(&bw, &password).await,
        Manager::OnePassword => Err("1Password unlocks through op itself.".into()),
        Manager::ProtonPass => Err("Proton Pass signs in through pass-cli itself.".into()),
    }
}

/// Drops the Bitwarden session: the app locked, signed out or switched account.
#[tauri::command]
pub fn pm_forget(session: State<'_, BwSession>) {
    session.forget();
}

#[tauri::command]
pub async fn pm_list(
    bw: State<'_, BwSession>,
    manager_id: String,
    quiet: bool,
) -> Result<Vec<PmItem>, String> {
    match manager(&manager_id)? {
        Manager::OnePassword => onepassword::list(quiet).await,
        Manager::Bitwarden => bitwarden::list(&bw).await,
        Manager::ProtonPass => protonpass::list().await,
    }
}

#[tauri::command]
pub async fn pm_read(
    bw: State<'_, BwSession>,
    manager_id: String,
    id: String,
    quiet: bool,
) -> Result<PmSecret, String> {
    match manager(&manager_id)? {
        Manager::OnePassword => onepassword::read(&id, quiet).await,
        Manager::Bitwarden => bitwarden::read(&bw, &id).await,
        Manager::ProtonPass => protonpass::read(&id).await,
    }
}

#[tauri::command]
pub async fn pm_links_load() -> Result<serde_json::Value, String> {
    Ok(links::load())
}

#[tauri::command]
pub async fn pm_links_save(doc: serde_json::Value) -> Result<(), String> {
    links::save(&doc)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn unknown_manager_is_refused() {
        assert_eq!(manager("bitwarden"), Ok(Manager::Bitwarden));
        assert_eq!(manager("onepassword"), Ok(Manager::OnePassword));
        assert_eq!(manager("protonpass"), Ok(Manager::ProtonPass));
        assert!(manager("keepass; rm -rf /").is_err());
    }
}
