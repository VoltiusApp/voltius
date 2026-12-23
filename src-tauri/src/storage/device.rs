//! Small JSON files that stay on this device: they live in the config dir below
//! `local/`, which neither sync, the backup blob nor an account switch touches.

use serde::{de::DeserializeOwned, Serialize};
use std::path::{Path, PathBuf};

pub fn path(name: &str) -> PathBuf {
    crate::storage::config::config_dir_peek()
        .join("local")
        .join(name)
}

/// The default when the file is missing or unreadable.
pub fn read<T: DeserializeOwned + Default>(path: &Path) -> T {
    std::fs::read_to_string(path)
        .ok()
        .and_then(|text| serde_json::from_str(&text).ok())
        .unwrap_or_default()
}

pub fn write<T: Serialize + ?Sized>(path: &Path, value: &T) -> Result<(), String> {
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    }
    let text = serde_json::to_string_pretty(value).map_err(|e| e.to_string())?;
    crate::storage::secrets::write_atomic(path, text.as_bytes()).map_err(String::from)
}
