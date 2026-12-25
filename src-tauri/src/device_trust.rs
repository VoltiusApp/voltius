//! Device-local allow list for values that make this computer run something a
//! synced or imported record asked for (proxy commands, local host settings).
//!
//! The list lives in this device's config dir, below `local/`, which neither
//! sync, the backup blob nor an account switch touches.

use crate::storage::device;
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
        device::read(&self.path)
    }

    pub fn contains(&self, value: &str) -> bool {
        self.list().iter().any(|v| v == value)
    }

    fn save(&self, values: &[String]) -> Result<(), String> {
        device::write(&self.path, values)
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
