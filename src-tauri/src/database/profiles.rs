use super::{access, ServerProfile};
use crate::storage::secrets::SecretsStore;
use serde::{Deserialize, Serialize};
use std::path::PathBuf;
use tauri::{AppHandle, Manager, Webview};
use tauri_plugin_dialog::DialogExt;
use uuid::Uuid;

#[derive(Clone, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Address {
    engine: String,
    host: String,
    port: u16,
    database: String,
    user: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    ca_pem: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    tls_server_name: Option<String>,
    #[serde(default)]
    disable_tls: bool,
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Details {
    #[serde(default)]
    id: String,
    #[serde(default)]
    revision: u64,
    name: String,
    profile: Address,
    #[serde(default)]
    ssh_host: String,
    #[serde(default)]
    identity_id: Option<String>,
    #[serde(default)]
    sqlite_file: Option<PathBuf>,
}

#[derive(Deserialize, Serialize)]
struct Entry {
    #[serde(flatten)]
    details: Details,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    password: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Summary {
    #[serde(flatten)]
    details: Details,
    has_password: bool,
}

impl Entry {
    fn summary(&self) -> Summary {
        Summary {
            details: self.details.clone(),
            has_password: self.password.is_some(),
        }
    }
}

#[derive(Deserialize)]
pub struct Reference {
    scope: String,
    id: String,
    revision: u64,
}

fn key(scope: &str) -> Result<String, String> {
    let ids: Vec<String> = serde_json::from_str(scope).map_err(|_| "Invalid vault selection")?;
    if ids.is_empty() || scope.len() > 8192 || ids.iter().any(|id| id.is_empty()) {
        return Err("Select a vault".into());
    }
    Ok(format!("database-profiles:{scope}"))
}

fn entries(raw: Option<&str>) -> Result<Vec<Entry>, String> {
    let mut list: Vec<Entry> = serde_json::from_str(raw.unwrap_or("[]"))
        .map_err(|_| "Saved database connections could not be read")?;
    for entry in &mut list {
        if entry.details.id.is_empty() {
            entry.details.id = format!("legacy:{}", entry.details.name);
        }
    }
    Ok(list)
}

fn encode(list: &[Entry]) -> Result<String, String> {
    serde_json::to_string(list).map_err(|_| "Could not encode saved database connections".into())
}

fn find(list: &[Entry], id: &str, revision: u64) -> Result<usize, String> {
    let index = list
        .iter()
        .position(|e| e.details.id == id)
        .ok_or("The saved connection was removed. Reload the list.")?;
    if list[index].details.revision != revision {
        return Err("The saved connection changed. Reload it before continuing.".into());
    }
    Ok(index)
}

fn read(app: &AppHandle, scope: &str) -> Result<Vec<Entry>, String> {
    let raw = app
        .state::<SecretsStore>()
        .get(&key(scope)?)
        .map_err(|e| e.to_string())?;
    entries(raw.as_deref())
}

pub(super) enum Target {
    File(PathBuf),
    Server(Box<ServerProfile>),
}

pub(super) fn resolve(
    app: &AppHandle,
    saved: &Reference,
    input: Option<ServerProfile>,
    route: &str,
) -> Result<(String, Target), String> {
    let mut list = read(app, &saved.scope)?;
    let index = find(&list, &saved.id, saved.revision)?;
    connect_target(list.swap_remove(index), input, route)
}

fn connect_target(
    entry: Entry,
    input: Option<ServerProfile>,
    route: &str,
) -> Result<(String, Target), String> {
    let details = entry.details;
    if details.profile.engine == "sqlite" {
        return Ok((
            details.name,
            Target::File(details.sqlite_file.ok_or("Choose a SQLite file")?),
        ));
    }
    let mut server = input.ok_or("Missing server connection")?;
    let expected = &details.profile;
    if server.engine != expected.engine
        || server.host != expected.host
        || server.database != expected.database
        || server.user != expected.user
        || server.ca_pem != expected.ca_pem
        || server.tls_server_name != expected.tls_server_name
        || server.disable_tls != expected.disable_tls
        || details.ssh_host != route
        || server.tunnel == route.is_empty()
        || (!server.tunnel && server.port != expected.port)
    {
        return Err("The connection settings changed. Save them before reconnecting.".into());
    }
    if let Some(secret) = entry.password {
        server.password = secret;
    }
    Ok((details.name, Target::Server(Box::new(server))))
}

#[tauri::command]
pub async fn database_profiles(
    app: AppHandle,
    webview: Webview,
    scope: String,
) -> Result<Vec<Summary>, String> {
    access(&app, &webview)?;
    Ok(read(&app, &scope)?.iter().map(Entry::summary).collect())
}

#[derive(Deserialize)]
#[serde(tag = "mode", rename_all = "camelCase")]
pub enum PasswordChange {
    Forget,
    Keep,
    Set { value: String },
}

fn update(
    raw: Option<&str>,
    mut details: Details,
    change: PasswordChange,
    picked: Option<PathBuf>,
) -> Result<(String, Summary), String> {
    let mut list = entries(raw)?;
    let existing = if details.id.is_empty() {
        None
    } else {
        Some(find(&list, &details.id, details.revision)?)
    };
    details.name = details.name.trim().into();
    if details.name.is_empty()
        || details.name.len() > 256
        || list
            .iter()
            .enumerate()
            .any(|(i, e)| Some(i) != existing && e.details.name.eq_ignore_ascii_case(&details.name))
    {
        return Err("Choose a unique connection name in this vault".into());
    }
    let sqlite = details.profile.engine == "sqlite";
    if !sqlite
        && (!["postgresql", "sqlserver", "mysql", "mariadb"]
            .contains(&details.profile.engine.as_str())
            || details.profile.host.trim().is_empty()
            || details.profile.host.len() > 253
            || details
                .profile
                .tls_server_name
                .as_ref()
                .is_some_and(|s| s.len() > 253)
            || details.profile.database.trim().is_empty()
            || details.profile.database.len() > 512
            || details.profile.user.trim().is_empty()
            || details.profile.user.len() > 512
            || details.profile.port == 0
            || details
                .profile
                .ca_pem
                .as_ref()
                .is_some_and(|p| p.len() > 131072))
    {
        return Err("Enter a valid server, database, user and port".into());
    }
    let previous = existing.map(|i| list.remove(i));
    details.sqlite_file = if sqlite {
        Some(
            picked
                .or_else(|| previous.as_ref()?.details.sqlite_file.clone())
                .ok_or("Choose a SQLite file")?,
        )
    } else {
        None
    };
    if sqlite {
        details.identity_id = None;
        details.ssh_host.clear();
    }
    let password = match change {
        PasswordChange::Forget => None,
        PasswordChange::Set { value }
            if !sqlite
                && details.identity_id.is_none()
                && !value.is_empty()
                && value.len() <= 16384 =>
        {
            Some(value)
        }
        PasswordChange::Keep if !sqlite && details.identity_id.is_none() => {
            let old = previous.as_ref().ok_or("Enter a password")?;
            if old.details.profile != details.profile || old.details.ssh_host != details.ssh_host {
                return Err("Enter the password again for the changed connection settings".into());
            }
            Some(old.password.clone().ok_or("Enter the password to save")?)
        }
        _ => return Err("Choose a valid password source".into()),
    };
    if existing.is_none() {
        details.id = Uuid::new_v4().to_string();
    }
    details.revision = previous
        .as_ref()
        .map_or(Some(1), |e| e.details.revision.checked_add(1))
        .ok_or("Connection revision limit reached")?;
    let entry = Entry { details, password };
    let result = entry.summary();
    list.push(entry);
    Ok((encode(&list)?, result))
}

#[tauri::command]
pub async fn database_save_profile(
    app: AppHandle,
    webview: Webview,
    scope: String,
    details: Details,
    change: PasswordChange,
    pick_file: bool,
) -> Result<Option<Summary>, String> {
    access(&app, &webview)?;
    let generation = app
        .state::<super::Sessions>()
        .generation
        .load(std::sync::atomic::Ordering::SeqCst);
    tauri::async_runtime::spawn_blocking(move || {
        let picked = if details.profile.engine == "sqlite" && pick_file {
            let Some(file) = app
                .dialog()
                .file()
                .set_title("Choose SQLite database")
                .blocking_pick_file()
            else {
                return Ok(None);
            };
            Some(
                file.into_path()
                    .map_err(|_| "Choose a local database file")?,
            )
        } else {
            None
        };
        access(&app, &webview)?;
        if generation
            != app
                .state::<super::Sessions>()
                .generation
                .load(std::sync::atomic::Ordering::SeqCst)
        {
            return Err("Unlock the workspace and reopen this connection".into());
        }
        app.state::<SecretsStore>()
            .update_value(&key(&scope)?, |raw| update(raw, details, change, picked))
            .map(Some)
    })
    .await
    .map_err(|_| "Could not save database connection")?
}

#[tauri::command]
pub async fn database_remove_profile(
    app: AppHandle,
    webview: Webview,
    saved: Reference,
) -> Result<(), String> {
    access(&app, &webview)?;
    app.state::<SecretsStore>()
        .update_value(&key(&saved.scope)?, |raw| {
            let mut list = entries(raw)?;
            let index = find(&list, &saved.id, saved.revision)?;
            list.remove(index);
            Ok((encode(&list)?, ()))
        })
}

#[cfg(test)]
mod tests {
    use super::*;
    const LEGACY: &str = r#"[{"name":"Reporting","profile":{"engine":"sqlserver","host":"db.example.test","port":1433,"database":"sales","user":"reader"},"sshHost":""}]"#;

    #[test]
    fn a_saved_password_is_supplied_to_its_original_database() {
        let draft = entries(Some(LEGACY)).unwrap().remove(0).details;
        let (raw, _) = update(
            Some(LEGACY),
            draft,
            PasswordChange::Set {
                value: "test-login".into(),
            },
            None,
        )
        .unwrap();
        let entry = || entries(Some(&raw)).unwrap().remove(0);
        let profile = || ServerProfile {
            engine: "sqlserver".into(),
            host: "db.example.test".into(),
            port: 1433,
            database: "sales".into(),
            user: "reader".into(),
            password: String::new(),
            tunnel: false,
            ca_pem: None,
            tls_server_name: None,
            disable_tls: false,
        };
        let (name, Target::Server(connected)) =
            connect_target(entry(), Some(profile()), "").unwrap()
        else {
            panic!("Expected server connection");
        };
        assert_eq!(name, "Reporting");
        assert_eq!(connected.password, "test-login");
        let mut other = profile();
        other.host = "other.example.test".into();
        assert!(connect_target(entry(), Some(other), "").is_err());
        let mut downgraded = profile();
        downgraded.disable_tls = true;
        assert!(connect_target(entry(), Some(downgraded), "").is_err());
        let mut changed = entry().details;
        changed.profile.disable_tls = true;
        assert!(update(Some(&raw), changed.clone(), PasswordChange::Keep, None).is_err());
        let (updated, _) = update(Some(&raw), changed, PasswordChange::Forget, None).unwrap();
        assert!(
            entries(Some(&updated)).unwrap()[0]
                .details
                .profile
                .disable_tls
        );
        assert!(connect_target(entry(), Some(profile()), "another-ssh-host").is_err());
    }

    #[test]
    fn legacy_profiles_remain_editable_and_secrets_never_appear_in_summaries() {
        let draft = entries(Some(LEGACY)).unwrap().remove(0).details;
        assert_eq!(draft.id, "legacy:Reporting");
        let (raw, view) = update(
            Some(LEGACY),
            draft.clone(),
            PasswordChange::Set {
                value: "first-secret".into(),
            },
            None,
        )
        .unwrap();
        assert!(view.has_password);
        assert!(!serde_json::to_string(&view)
            .unwrap()
            .contains("first-secret"));
        assert!(update(Some(&raw), draft, PasswordChange::Forget, None).is_err());
        let mut renamed = view.details;
        renamed.name = "Sales".into();
        let (raw, view) = update(Some(&raw), renamed, PasswordChange::Keep, None).unwrap();
        assert_eq!(
            entries(Some(&raw)).unwrap()[0].password.as_deref(),
            Some("first-secret")
        );
        let mut different = view.details.clone();
        different.profile.host = "other.example.test".into();
        assert!(update(Some(&raw), different, PasswordChange::Keep, None).is_err());
        let (raw, view) = update(
            Some(&raw),
            view.details,
            PasswordChange::Set {
                value: "replacement".into(),
            },
            None,
        )
        .unwrap();
        assert!(!raw.contains("first-secret"));
        let (raw, view) = update(Some(&raw), view.details, PasswordChange::Forget, None).unwrap();
        assert!(!view.has_password);
        assert!(!raw.contains("replacement"));
    }

    #[test]
    fn password_survives_an_encrypted_vault_reopen_and_linking_an_identity_removes_it() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("secrets.enc");
        let key = key(r#"["personal"]"#).unwrap();
        let store = SecretsStore::new();
        store.unlock(path.clone(), [41; 32]).unwrap();
        let mut draft = entries(Some(LEGACY)).unwrap().remove(0).details;
        draft.id.clear();
        let saved = store
            .update_value(&key, |raw| {
                update(
                    raw,
                    draft,
                    PasswordChange::Set {
                        value: "fixture-password".into(),
                    },
                    None,
                )
            })
            .unwrap();
        assert!(!std::fs::read(&path)
            .unwrap()
            .windows(16)
            .any(|s| s == b"fixture-password"));
        store.lock();
        assert!(store.get(&key).is_err());
        store.unlock(path, [41; 32]).unwrap();
        let raw = store.get(&key).unwrap().unwrap();
        assert_eq!(
            entries(Some(&raw)).unwrap()[0].password.as_deref(),
            Some("fixture-password")
        );
        let mut identity = saved.details;
        identity.identity_id = Some("test-identity".into());
        let (raw, view) = update(Some(&raw), identity, PasswordChange::Forget, None).unwrap();
        assert!(!view.has_password && !raw.contains("fixture-password"));
    }

    #[test]
    fn sqlite_only_remembers_files_granted_by_the_native_picker() {
        let mut draft = entries(Some(LEGACY)).unwrap().remove(0).details;
        draft.id.clear();
        draft.profile.engine = "sqlite".into();
        draft.sqlite_file = Some("untrusted.db".into());
        assert!(update(None, draft.clone(), PasswordChange::Forget, None).is_err());
        let (raw, saved) = update(
            None,
            draft,
            PasswordChange::Forget,
            Some("chosen.db".into()),
        )
        .unwrap();
        assert_eq!(
            saved.details.sqlite_file.as_deref(),
            Some(std::path::Path::new("chosen.db"))
        );
        assert!(!raw.contains("untrusted.db"));
    }
}
