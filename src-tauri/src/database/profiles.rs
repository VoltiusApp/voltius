use super::access;
use super::settings::{self, Address, Credentials, Login, Meta, ServerProfile};
use crate::storage::secrets::SecretsStore;
use serde::{Deserialize, Serialize};
use std::path::PathBuf;
use tauri::{AppHandle, Manager, Webview};
use tauri_plugin_dialog::DialogExt;
use uuid::Uuid;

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
    /// Absent in entries saved before metadata existed. Omitted on save keeps the saved value.
    #[serde(default)]
    meta: Option<Meta>,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct Entry {
    #[serde(flatten)]
    details: Details,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    password: Option<String>,
    /// PKCS#8 PEM private key for the client certificate. Secret like the password.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    client_key: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Summary {
    #[serde(flatten)]
    details: Details,
    has_password: bool,
    has_client_key: bool,
}

impl Entry {
    fn summary(&self) -> Summary {
        let mut details = self.details.clone();
        details.meta = Some(details.meta.unwrap_or_default());
        Summary {
            details,
            has_password: self.password.is_some(),
            has_client_key: self.client_key.is_some(),
        }
    }

    fn read_only(&self) -> bool {
        self.details.meta.as_ref().is_some_and(|m| m.read_only)
    }
}

#[derive(Deserialize)]
pub struct Reference {
    scope: String,
    id: String,
    revision: u64,
}

/// Encrypted store key for one vault selection, e.g. `database-profiles:["personal"]`.
pub(super) fn scoped_key(prefix: &str, scope: &str) -> Result<String, String> {
    let ids: Vec<String> = serde_json::from_str(scope).map_err(|_| "Invalid vault selection")?;
    if ids.is_empty() || scope.len() > 8192 || ids.iter().any(|id| id.is_empty()) {
        return Err("Select a vault".into());
    }
    Ok(format!("{prefix}:{scope}"))
}

fn key(scope: &str) -> Result<String, String> {
    scoped_key("database-profiles", scope)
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
    Server(Box<Login>),
}

/// A saved profile ready to open.
pub(super) struct Resolved {
    pub(super) name: String,
    pub(super) target: Target,
    /// The profile is marked read-only; the session must not write.
    pub(super) read_only: bool,
}

pub(super) fn resolve(
    app: &AppHandle,
    saved: &Reference,
    input: Option<ServerProfile>,
    route: &str,
    database: Option<String>,
) -> Result<Resolved, String> {
    let mut list = read(app, &saved.scope)?;
    let index = find(&list, &saved.id, saved.revision)?;
    connect_target(list.swap_remove(index), input, route, database)
}

const CHANGED: &str = "The connection settings changed. Save them before reconnecting.";

/// Checks that the UI asks for the saved server and login, then supplies the saved
/// secrets. Settings other than the route come from the vault entry.
fn connect_target(
    entry: Entry,
    input: Option<ServerProfile>,
    route: &str,
    database: Option<String>,
) -> Result<Resolved, String> {
    let read_only = entry.read_only();
    let details = entry.details;
    if details.profile.engine == "sqlite" {
        return Ok(Resolved {
            name: details.name,
            target: Target::File(details.sqlite_file.ok_or("Choose a SQLite file")?),
            read_only,
        });
    }
    let (given, credentials, tunnel) = input.ok_or("Missing server connection")?.into_parts();
    let given = given.validated().map_err(|_| CHANGED)?;
    let mut expected = details.profile.validated()?;
    let same_database =
        given.database == expected.database || database.as_deref() == Some(given.database.as_str());
    if !expected.same_login(&given)
        || !same_database
        || details.ssh_host != route
        || tunnel == route.is_empty()
        || (!tunnel && given.port != expected.port)
    {
        return Err(CHANGED.into());
    }
    expected.port = given.port;
    let credentials = Credentials {
        password: entry.password.unwrap_or(credentials.password),
        client_key_pem: entry.client_key.or(credentials.client_key_pem),
    };
    let login = Login::new(expected, credentials, tunnel, database)?;
    Ok(Resolved {
        name: details.name,
        target: Target::Server(Box::new(login)),
        read_only,
    })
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

/// True when secrets saved for `old` may be reused for `details` (validated).
fn same_route(old: &Entry, details: &Details) -> bool {
    old.details.ssh_host == details.ssh_host
        && old
            .details
            .profile
            .clone()
            .validated()
            .is_ok_and(|saved| saved.same_endpoint(&details.profile))
}

fn password(
    change: PasswordChange,
    details: &Details,
    previous: Option<&Entry>,
) -> Result<Option<String>, String> {
    let server = details.profile.engine != "sqlite" && details.identity_id.is_none();
    match change {
        PasswordChange::Forget => Ok(None),
        PasswordChange::Set { value } if server => settings::secret(value, settings::MAX_PASSWORD)
            .map(Some)
            .ok_or_else(|| "Choose a valid password source".into()),
        PasswordChange::Keep if server => {
            let old = previous.ok_or("Enter a password")?;
            if !same_route(old, details) {
                return Err("Enter the password again for the changed connection settings".into());
            }
            old.password
                .clone()
                .map(Some)
                .ok_or_else(|| "Enter the password to save".into())
        }
        _ => Err("Choose a valid password source".into()),
    }
}

/// Client keys follow the password rules: kept only for the same server and login.
/// A missing change (older UI) keeps the saved key.
fn client_key(
    change: Option<PasswordChange>,
    details: &Details,
    previous: Option<&Entry>,
) -> Result<Option<String>, String> {
    let certificate =
        details.profile.engine != "sqlite" && details.profile.client_cert_pem.is_some();
    match change.unwrap_or(PasswordChange::Keep) {
        PasswordChange::Forget => Ok(None),
        PasswordChange::Set { value } if certificate => settings::client_key(value).map(Some),
        PasswordChange::Set { .. } => {
            Err("Select the client certificate for this private key".into())
        }
        PasswordChange::Keep => match previous.and_then(|old| old.client_key.clone()) {
            // Without its certificate the key has no use and is removed with it.
            Some(_) if !certificate => Ok(None),
            Some(_) if !previous.is_some_and(|old| same_route(old, details)) => {
                Err("Select the client key again for the changed connection settings".into())
            }
            kept => Ok(kept),
        },
    }
}

fn update(
    raw: Option<&str>,
    mut details: Details,
    change: PasswordChange,
    key_change: Option<PasswordChange>,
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
    details.profile = details.profile.validated()?;
    let sqlite = details.profile.engine == "sqlite";
    let previous = existing.map(|i| list.remove(i));
    let meta = details
        .meta
        .take()
        .or_else(|| previous.as_ref()?.details.meta.clone())
        .unwrap_or_default();
    details.meta = Some(meta.validated()?);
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
    let password = password(change, &details, previous.as_ref())?;
    let client_key = client_key(key_change, &details, previous.as_ref())?;
    if existing.is_none() {
        details.id = Uuid::new_v4().to_string();
    }
    details.revision = previous
        .as_ref()
        .map_or(Some(1), |e| e.details.revision.checked_add(1))
        .ok_or("Connection revision limit reached")?;
    let entry = Entry {
        details,
        password,
        client_key,
    };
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
    client_key_change: Option<PasswordChange>,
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
            .update_value(&key(&scope)?, |raw| {
                update(raw, details, change, client_key_change, picked)
            })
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
    use serde_json::{json, Value};
    const LEGACY: &str = r#"[{"name":"Reporting","profile":{"engine":"sqlserver","host":"db.example.test","port":1433,"database":"sales","user":"reader"},"sshHost":""}]"#;
    const CERT: &str = "-----BEGIN CERTIFICATE-----\nMIIB\n-----END CERTIFICATE-----";
    const KEY: &str = "-----BEGIN PRIVATE KEY-----\nMIIE\n-----END PRIVATE KEY-----";

    fn save(
        raw: Option<&str>,
        details: Details,
        change: PasswordChange,
    ) -> Result<(String, Summary), String> {
        update(raw, details, change, None, None)
    }

    fn set(value: &str) -> PasswordChange {
        PasswordChange::Set {
            value: value.into(),
        }
    }

    fn reporting() -> ServerProfile {
        ServerProfile {
            engine: "sqlserver".into(),
            host: "db.example.test".into(),
            port: 1433,
            database: "sales".into(),
            user: "reader".into(),
            ..ServerProfile::default()
        }
    }

    fn login(resolved: Resolved) -> Value {
        let Target::Server(login) = resolved.target else {
            panic!("Expected server connection");
        };
        json!(login)
    }

    fn first(raw: &str) -> Entry {
        entries(Some(raw)).unwrap().remove(0)
    }

    #[test]
    fn a_saved_password_is_supplied_to_its_original_database() {
        let (raw, _) = save(Some(LEGACY), first(LEGACY).details, set("test-login")).unwrap();
        let resolved = connect_target(first(&raw), Some(reporting()), "", None).unwrap();
        assert_eq!(resolved.name, "Reporting");
        assert!(!resolved.read_only);
        assert_eq!(login(resolved)["password"], "test-login");
        for changed in [
            ServerProfile {
                host: "other.example.test".into(),
                ..reporting()
            },
            ServerProfile {
                disable_tls: true,
                ..reporting()
            },
            ServerProfile {
                tls_mode: Some("require".into()),
                ..reporting()
            },
        ] {
            assert!(connect_target(first(&raw), Some(changed), "", None).is_err());
        }
        let mut downgraded = first(&raw).details;
        downgraded.profile.disable_tls = true;
        assert!(save(Some(&raw), downgraded.clone(), PasswordChange::Keep).is_err());
        let (updated, _) = save(Some(&raw), downgraded, PasswordChange::Forget).unwrap();
        assert!(first(&updated).details.profile.disable_tls);
        assert!(connect_target(first(&raw), Some(reporting()), "another-ssh-host", None).is_err());
    }

    #[test]
    fn a_database_override_reuses_the_saved_login_for_another_database() {
        let (raw, _) = save(Some(LEGACY), first(LEGACY).details, set("test-login")).unwrap();
        let archive = || Some("archive".to_owned());
        let wire = login(connect_target(first(&raw), Some(reporting()), "", archive()).unwrap());
        assert_eq!(wire["database"], "archive");
        assert_eq!(wire["password"], "test-login");
        let asked = || ServerProfile {
            database: "archive".into(),
            ..reporting()
        };
        assert!(connect_target(first(&raw), Some(asked()), "", archive()).is_ok());
        assert!(connect_target(first(&raw), Some(asked()), "", None).is_err());
    }

    #[test]
    fn saved_settings_and_read_only_metadata_are_authoritative() {
        let mut draft = first(LEGACY).details;
        draft.profile.connect_timeout = Some(30);
        draft.profile.init_sql = Some("SET LOCK_TIMEOUT 1000".into());
        draft.meta = Some(Meta {
            read_only: true,
            environment: "production".into(),
            ..Meta::default()
        });
        let (raw, view) = save(Some(LEGACY), draft, set("pw")).unwrap();
        assert!(view.details.meta.as_ref().unwrap().read_only);
        let given = ServerProfile {
            connect_timeout: Some(5),
            init_sql: Some("DROP TABLE t".into()),
            ..reporting()
        };
        let resolved = connect_target(first(&raw), Some(given), "", None).unwrap();
        assert!(resolved.read_only);
        let wire = login(resolved);
        assert_eq!(wire["connectTimeout"], 30);
        assert_eq!(wire["initSql"], "SET LOCK_TIMEOUT 1000");
    }

    #[test]
    fn legacy_entries_get_default_metadata_and_omitted_metadata_is_kept() {
        let view = first(LEGACY).summary();
        assert_eq!(view.details.meta, Some(Meta::default()));
        assert!(!view.has_client_key);
        let mut draft = view.details;
        draft.meta = Some(Meta {
            folder: "Clients".into(),
            tags: vec!["eu".into()],
            ..Meta::default()
        });
        let (raw, view) = save(Some(LEGACY), draft, set("pw")).unwrap();
        let mut renamed = view.details;
        renamed.name = "Sales".into();
        renamed.meta = None;
        let (_, view) = save(Some(&raw), renamed.clone(), PasswordChange::Keep).unwrap();
        assert_eq!(view.details.meta.unwrap().folder, "Clients");
        renamed.meta = Some(Meta {
            color: "blue".into(),
            ..Meta::default()
        });
        assert!(save(Some(&raw), renamed, PasswordChange::Keep).is_err());
    }

    #[test]
    fn client_keys_are_secrets_bound_to_their_server_like_the_password() {
        let mut draft = first(LEGACY).details;
        draft.profile.engine = "postgresql".into();
        draft.profile.client_cert_pem = Some(CERT.into());
        assert!(update(Some(LEGACY), draft.clone(), set("pw"), Some(set("")), None).is_err());
        let (raw, view) = update(Some(LEGACY), draft, set("pw"), Some(set(KEY)), None).unwrap();
        assert!(view.has_client_key);
        assert!(!serde_json::to_string(&view)
            .unwrap()
            .contains("PRIVATE KEY"));
        assert_eq!(first(&raw).client_key.as_deref(), Some(KEY));
        let given = ServerProfile {
            engine: "postgresql".into(),
            client_cert_pem: Some(CERT.into()),
            ..reporting()
        };
        let wire = login(connect_target(first(&raw), Some(given), "", None).unwrap());
        assert_eq!(wire["clientKeyPem"], KEY);
        let mut renamed = view.details.clone();
        renamed.name = "Renamed".into();
        let (kept, _) = save(Some(&raw), renamed, PasswordChange::Keep).unwrap();
        assert_eq!(first(&kept).client_key.as_deref(), Some(KEY));
        let mut moved = view.details.clone();
        moved.profile.host = "other.example.test".into();
        assert!(update(Some(&raw), moved.clone(), set("pw"), None, None).is_err());
        let forget = Some(PasswordChange::Forget);
        let (moved_raw, view) = update(Some(&raw), moved, set("pw"), forget, None).unwrap();
        assert!(!view.has_client_key && !moved_raw.contains("PRIVATE KEY"));
        let mut sqlserver = view.details;
        sqlserver.profile.engine = "sqlserver".into();
        assert!(update(Some(&moved_raw), sqlserver, set("pw"), Some(set(KEY)), None).is_err());
        let mut uncertified = first(&raw).details;
        uncertified.profile.client_cert_pem = None;
        let (raw, view) = save(Some(&raw), uncertified, PasswordChange::Keep).unwrap();
        assert!(!view.has_client_key && !raw.contains("PRIVATE KEY"));
    }

    #[test]
    fn legacy_profiles_remain_editable_and_secrets_never_appear_in_summaries() {
        let draft = first(LEGACY).details;
        assert_eq!(draft.id, "legacy:Reporting");
        let (raw, view) = save(Some(LEGACY), draft.clone(), set("first-secret")).unwrap();
        assert!(view.has_password);
        assert!(!serde_json::to_string(&view)
            .unwrap()
            .contains("first-secret"));
        assert!(save(Some(&raw), draft, PasswordChange::Forget).is_err());
        let mut renamed = view.details;
        renamed.name = "Sales".into();
        let (raw, view) = save(Some(&raw), renamed, PasswordChange::Keep).unwrap();
        assert_eq!(first(&raw).password.as_deref(), Some("first-secret"));
        let mut different = view.details.clone();
        different.profile.host = "other.example.test".into();
        assert!(save(Some(&raw), different, PasswordChange::Keep).is_err());
        let mut tuned = view.details.clone();
        tuned.profile.connect_timeout = Some(20);
        tuned.profile.application_name = Some("Reports".into());
        assert!(save(Some(&raw), tuned, PasswordChange::Keep).is_ok());
        let (raw, view) = save(Some(&raw), view.details, set("replacement")).unwrap();
        assert!(!raw.contains("first-secret"));
        let (raw, view) = save(Some(&raw), view.details, PasswordChange::Forget).unwrap();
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
        let mut draft = first(LEGACY).details;
        draft.id.clear();
        let saved = store
            .update_value(&key, |raw| save(raw, draft, set("fixture-password")))
            .unwrap();
        assert!(!std::fs::read(&path)
            .unwrap()
            .windows(16)
            .any(|s| s == b"fixture-password"));
        store.lock();
        assert!(store.get(&key).is_err());
        store.unlock(path, [41; 32]).unwrap();
        let raw = store.get(&key).unwrap().unwrap();
        assert_eq!(first(&raw).password.as_deref(), Some("fixture-password"));
        let mut identity = saved.details;
        identity.identity_id = Some("test-identity".into());
        let (raw, view) = save(Some(&raw), identity, PasswordChange::Forget).unwrap();
        assert!(!view.has_password && !raw.contains("fixture-password"));
    }

    #[test]
    fn sqlite_only_remembers_files_granted_by_the_native_picker() {
        let mut draft = first(LEGACY).details;
        draft.id.clear();
        draft.profile.engine = "sqlite".into();
        draft.sqlite_file = Some("untrusted.db".into());
        assert!(save(None, draft.clone(), PasswordChange::Forget).is_err());
        let chosen = Some("chosen.db".into());
        let (raw, saved) = update(None, draft, PasswordChange::Forget, None, chosen).unwrap();
        assert_eq!(
            saved.details.sqlite_file.as_deref(),
            Some(std::path::Path::new("chosen.db"))
        );
        assert!(!raw.contains("untrusted.db"));
    }
}
