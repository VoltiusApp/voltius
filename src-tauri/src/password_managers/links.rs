//! Which Voltius object came from which password manager entry: kept on this
//! device only, in `config_dir/local`, and holding checksums, never secrets.

use serde_json::{json, Value};
use std::path::{Path, PathBuf};

fn links_file() -> PathBuf {
    crate::storage::config::config_dir()
        .join("local")
        .join("password_manager_links.json")
}

fn empty() -> Value {
    json!({ "version": 1, "links": [] })
}

/// The stored document, or an empty one when it is missing or unreadable.
pub fn load_from(file: &Path) -> Value {
    std::fs::read_to_string(file)
        .ok()
        .and_then(|text| serde_json::from_str::<Value>(&text).ok())
        .filter(|doc| doc.get("links").is_some_and(Value::is_array))
        .unwrap_or_else(empty)
}

pub fn save_to(file: &Path, doc: &Value) -> Result<(), String> {
    if let Some(dir) = file.parent() {
        std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    }
    let text = serde_json::to_vec_pretty(doc).map_err(|e| e.to_string())?;
    crate::storage::secrets::write_atomic(file, &text).map_err(|e| e.to_string())
}

pub fn load() -> Value {
    load_from(&links_file())
}

pub fn save(doc: &Value) -> Result<(), String> {
    save_to(&links_file(), doc)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn links_round_trip_and_start_empty() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("local").join("password_manager_links.json");
        assert_eq!(
            load_from(&file),
            serde_json::json!({ "version": 1, "links": [] })
        );
        let doc = serde_json::json!({ "version": 1, "links": [{ "manager": "bitwarden", "itemId": "x" }] });
        save_to(&file, &doc).unwrap();
        assert_eq!(load_from(&file), doc);
    }

    #[test]
    fn a_corrupt_file_reads_as_empty() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("links.json");
        std::fs::write(&file, "{not json").unwrap();
        assert_eq!(load_from(&file)["links"], serde_json::json!([]));
    }
}
