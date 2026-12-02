//! Encrypted per-vault storage for saved queries and query history. These hold SQL
//! that may contain data, so they live in the secrets store instead of localStorage.
use super::{access, profiles::scoped_key};
use crate::storage::secrets::SecretsStore;
use tauri::{AppHandle, Manager, Webview};

const MAX_VALUE: usize = 1024 * 1024;

fn store_key(scope: &str, kind: &str) -> Result<String, String> {
    let prefix = match kind {
        "queries" => "database-queries",
        "history" => "database-history",
        _ => return Err("Unknown workbench data".into()),
    };
    scoped_key(prefix, scope)
}

fn load(store: &SecretsStore, scope: &str, kind: &str) -> Result<Option<String>, String> {
    store
        .get(&store_key(scope, kind)?)
        .map_err(|e| e.to_string())
}

fn save(store: &SecretsStore, scope: &str, kind: &str, value: String) -> Result<(), String> {
    let key = store_key(scope, kind)?;
    if value.len() > MAX_VALUE {
        return Err("Stored workbench data exceeds 1 MiB".into());
    }
    serde_json::from_str::<serde_json::Value>(&value)
        .map_err(|_| "Stored workbench data must be JSON")?;
    store.update_value(&key, |_| Ok((value, ())))
}

#[tauri::command]
pub async fn database_store_get(
    app: AppHandle,
    webview: Webview,
    scope: String,
    kind: String,
) -> Result<Option<String>, String> {
    access(&app, &webview)?;
    load(&app.state::<SecretsStore>(), &scope, &kind)
}

#[tauri::command]
pub async fn database_store_set(
    app: AppHandle,
    webview: Webview,
    scope: String,
    kind: String,
    value: String,
) -> Result<(), String> {
    access(&app, &webview)?;
    tauri::async_runtime::spawn_blocking(move || {
        save(&app.state::<SecretsStore>(), &scope, &kind, value)
    })
    .await
    .map_err(|_| "Could not save workbench data")?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn workbench_data_is_encrypted_per_vault_and_kind() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("secrets.enc");
        let store = SecretsStore::new();
        store.unlock(path.clone(), [7; 32]).unwrap();
        let scope = r#"["personal"]"#;
        let value = r#"[{"id":"q1","sql":"SELECT 'fixture-query-text'"}]"#;
        assert_eq!(load(&store, scope, "queries").unwrap(), None);
        save(&store, scope, "queries", value.into()).unwrap();
        assert_eq!(
            load(&store, scope, "queries").unwrap().as_deref(),
            Some(value)
        );
        assert_eq!(load(&store, scope, "history").unwrap(), None);
        assert_eq!(load(&store, r#"["team"]"#, "queries").unwrap(), None);
        let needle = b"fixture-query-text";
        assert!(!std::fs::read(&path)
            .unwrap()
            .windows(needle.len())
            .any(|s| s == needle));
        assert_eq!(
            store_key(scope, "history").unwrap(),
            r#"database-history:["personal"]"#
        );
        store.lock();
        assert!(load(&store, scope, "queries").is_err());
    }

    #[test]
    fn rejects_unknown_kinds_scopes_oversized_and_non_json_values() {
        let dir = tempfile::tempdir().unwrap();
        let store = SecretsStore::new();
        store
            .unlock(dir.path().join("secrets.enc"), [7; 32])
            .unwrap();
        let scope = r#"["personal"]"#;
        assert!(save(&store, scope, "profiles", "[]".into()).is_err());
        assert!(save(&store, "[]", "queries", "[]".into()).is_err());
        assert!(save(&store, "personal", "queries", "[]".into()).is_err());
        assert!(save(&store, scope, "history", "not json".into()).is_err());
        let large = format!("[\"{}\"]", "x".repeat(MAX_VALUE));
        assert!(save(&store, scope, "history", large).is_err());
        assert_eq!(load(&store, scope, "history").unwrap(), None);
    }
}
