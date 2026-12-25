//! Device-local allow list for values that make this computer run something a
//! synced or imported record asked for (proxy commands, local host settings).
//!
//! The list lives in this device's config dir, below `local/`, which neither
//! sync, the backup blob nor an account switch touches.

use std::path::PathBuf;

/// A JSON array of exact, already-validated values, read from disk on every use
/// so a revoke or a deleted file takes effect at once.
pub struct DeviceTrust {
    path: PathBuf,
}

impl DeviceTrust {
    pub fn new(path: PathBuf) -> Self {
        Self { path }
    }

    #[cfg(test)]
    pub fn path(&self) -> &std::path::Path {
        &self.path
    }

    pub fn list(&self) -> Vec<String> {
        std::fs::read_to_string(&self.path)
            .ok()
            .and_then(|text| serde_json::from_str(&text).ok())
            .unwrap_or_default()
    }

    pub fn contains(&self, value: &str) -> bool {
        self.list().iter().any(|v| v == value)
    }

    fn save(&self, values: &[String]) -> Result<(), String> {
        if let Some(dir) = self.path.parent() {
            std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
        }
        let text = serde_json::to_string_pretty(values).map_err(|e| e.to_string())?;
        crate::storage::secrets::write_atomic(&self.path, text.as_bytes()).map_err(String::from)
    }

    pub fn add(&self, value: &str) -> Result<(), String> {
        let mut values = self.list();
        if values.iter().any(|v| v == value) {
            return Ok(());
        }
        values.push(value.to_string());
        self.save(&values)
    }

    pub fn remove(&self, value: &str) -> Result<(), String> {
        let mut values = self.list();
        let before = values.len();
        values.retain(|v| v != value);
        if values.len() == before {
            return Ok(());
        }
        self.save(&values)
    }
}
