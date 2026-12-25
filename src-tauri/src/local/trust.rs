//! Device-local allow list for saved local hosts.
//!
//! A local host's shell, working directory, environment and startup command
//! arrive through sync, team vaults, imports or the MCP server. Opening one runs
//! them as the current user, so it only runs once this device allowed that exact
//! combination here. The list is below `local/` in this device's config dir and
//! is never synced, like the proxy command list.

use crate::device_trust::DeviceTrust;
use crate::error::{AppError, ErrorCode};
use crate::proxy::command::has_hidden_chars;
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashMap};
use std::sync::{LazyLock, Mutex};

const TRUST_FILE: &str = "local_host_trust.json";

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct LocalHostSpec {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub shell: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cwd: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub startup_command: Option<String>,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub env: BTreeMap<String, String>,
}

fn trimmed(value: Option<String>) -> Option<String> {
    value
        .map(|v| v.trim().to_string())
        .filter(|v| !v.is_empty())
}

fn hidden() -> AppError {
    AppError::coded(
        ErrorCode::LocalHostSettingsHiddenCharacters,
        "A local host setting contains line breaks or invisible characters, so it was not opened",
    )
}

impl LocalHostSpec {
    pub fn from_parts(
        shell: Option<String>,
        cwd: Option<String>,
        env: Option<HashMap<String, String>>,
        startup_command: Option<String>,
    ) -> Result<Self, AppError> {
        let spec = Self {
            shell: trimmed(shell),
            cwd: trimmed(cwd),
            startup_command: trimmed(startup_command),
            // A half-filled environment row is ignored, not turned into a refusal to open.
            env: env
                .unwrap_or_default()
                .into_iter()
                .filter(|(k, _)| !k.trim().is_empty())
                .collect(),
        };
        spec.validate()?;
        Ok(spec)
    }

    pub fn validate(&self) -> Result<(), AppError> {
        for value in [&self.shell, &self.cwd, &self.startup_command]
            .into_iter()
            .flatten()
        {
            if has_hidden_chars(value) {
                return Err(hidden());
            }
        }
        for (key, value) in &self.env {
            if key.trim().is_empty() {
                return Err(AppError::coded(
                    ErrorCode::LocalHostSettingsInvalid,
                    "The local host has an environment variable with an empty name",
                )
                .with_param("field", "environment"));
            }
            if has_hidden_chars(key) || has_hidden_chars(value) {
                return Err(hidden());
            }
        }
        Ok(())
    }

    /// Stable identity for the trust list, and the value an "Allow" button sends back.
    pub fn key(&self) -> String {
        serde_json::to_string(self).expect("a flat settings struct serializes")
    }

    /// Everything the user approves, in a readable form. Values are quoted so a
    /// `=` or space in an environment value cannot read as another setting.
    pub fn details(&self) -> String {
        let mut lines = vec![
            format!(
                "Shell: {}",
                self.shell.as_deref().unwrap_or("(default shell)")
            ),
            format!(
                "Working directory: {}",
                self.cwd.as_deref().unwrap_or("(home directory)")
            ),
            format!(
                "Startup command: {}",
                self.startup_command.as_deref().unwrap_or("(none)")
            ),
        ];
        if self.env.is_empty() {
            lines.push("Environment: (none)".to_string());
        } else {
            lines.push("Environment:".to_string());
            for (key, value) in &self.env {
                let k = serde_json::to_string(key).unwrap_or_default();
                let v = serde_json::to_string(value).unwrap_or_default();
                lines.push(format!("  {k} = {v}"));
            }
        }
        lines.join("\n")
    }

    pub fn parse(key: &str) -> Result<Self, String> {
        let spec: Self = serde_json::from_str(key).map_err(|e| e.to_string())?;
        spec.validate().map_err(|e| e.to_string())?;
        Ok(spec)
    }
}

static LOCAL_HOST_TRUST: LazyLock<Mutex<DeviceTrust>> = LazyLock::new(|| {
    Mutex::new(DeviceTrust::new(
        crate::storage::config::config_dir_peek()
            .join("local")
            .join(TRUST_FILE),
    ))
});

fn store() -> std::sync::MutexGuard<'static, DeviceTrust> {
    LOCAL_HOST_TRUST.lock().unwrap_or_else(|e| e.into_inner())
}

fn require_in(store: &DeviceTrust, spec: &LocalHostSpec) -> Result<(), AppError> {
    let key = spec.key();
    if store.contains(&key) {
        return Ok(());
    }
    Err(AppError::coded(
        ErrorCode::LocalHostNotTrusted,
        "This local host is not allowed on this device yet",
    )
    .with_param("command", &key)
    .with_param("details", spec.details()))
}

/// A startup command only runs inside the saved-host trust check. Refuse it
/// when a caller forgets to mark its request as a saved host.
pub fn ensure_startup_allowed(
    saved_host: bool,
    startup_command: Option<&str>,
) -> Result<(), AppError> {
    if !saved_host && startup_command.is_some_and(|c| !c.trim().is_empty()) {
        return Err(AppError::Msg(
            "A startup command can only be used for a saved local host".into(),
        ));
    }
    Ok(())
}

/// Normalizes and validates a saved host's settings, then checks this device's
/// allow list. Returns the normalized settings so the caller spawns exactly what
/// the user approved.
pub fn require_trusted(
    shell: Option<String>,
    cwd: Option<String>,
    env: Option<HashMap<String, String>>,
    startup_command: Option<String>,
) -> Result<LocalHostSpec, AppError> {
    let spec = LocalHostSpec::from_parts(shell, cwd, env, startup_command)?;
    let store = store();
    require_in(&store, &spec)?;
    Ok(spec)
}

#[derive(Debug, Serialize)]
pub struct TrustedLocalHost {
    /// Exact identity, sent back to [`local_host_revoke`].
    pub command: String,
    /// Human-readable settings for the settings list.
    pub details: String,
}

/// Allows a local host's exact settings on this device. Only an "Allow" button
/// calls this, with the key the refusal named; no synced record reaches it.
#[tauri::command]
pub fn local_host_trust(command: String) -> Result<(), String> {
    let spec = LocalHostSpec::parse(&command)?;
    store().add(&spec.key())
}

#[tauri::command]
pub fn local_host_trusted() -> Vec<TrustedLocalHost> {
    store()
        .list()
        .into_iter()
        .filter_map(|key| {
            let details = LocalHostSpec::parse(&key).ok()?.details();
            Some(TrustedLocalHost {
                command: key,
                details,
            })
        })
        .collect()
}

#[tauri::command]
pub fn local_host_revoke(command: String) -> Result<(), String> {
    store().remove(&command)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::error::AppError;

    #[allow(clippy::disallowed_methods)]
    fn scratch() -> std::path::PathBuf {
        std::env::temp_dir().join(format!("voltius-local-trust-{}", uuid::Uuid::new_v4()))
    }

    fn spec(
        shell: Option<&str>,
        cwd: Option<&str>,
        env: &[(&str, &str)],
        command: Option<&str>,
    ) -> LocalHostSpec {
        LocalHostSpec::from_parts(
            shell.map(str::to_string),
            cwd.map(str::to_string),
            Some(
                env.iter()
                    .map(|(k, v)| (k.to_string(), v.to_string()))
                    .collect(),
            ),
            command.map(str::to_string),
        )
        .unwrap()
    }

    #[test]
    fn key_is_stable_across_environment_order() {
        let a = LocalHostSpec::from_parts(
            Some("/bin/zsh".into()),
            Some("~/work".into()),
            Some(HashMap::from([
                ("B".to_string(), "2".to_string()),
                ("A".to_string(), "1".to_string()),
            ])),
            Some("tmux attach".into()),
        )
        .unwrap();
        let b = LocalHostSpec::from_parts(
            Some("/bin/zsh".into()),
            Some("~/work".into()),
            Some(HashMap::from([
                ("A".to_string(), "1".to_string()),
                ("B".to_string(), "2".to_string()),
            ])),
            Some("tmux attach".into()),
        )
        .unwrap();
        assert_eq!(a.key(), b.key());
        assert_eq!(LocalHostSpec::parse(&a.key()).unwrap(), a);
    }

    #[test]
    fn key_changes_when_any_part_changes() {
        let base = spec(Some("/bin/zsh"), Some("~/work"), &[("A", "1")], Some("cmd"));
        for other in [
            spec(
                Some("/bin/bash"),
                Some("~/work"),
                &[("A", "1")],
                Some("cmd"),
            ),
            spec(
                Some("/bin/zsh"),
                Some("~/other"),
                &[("A", "1")],
                Some("cmd"),
            ),
            spec(Some("/bin/zsh"), Some("~/work"), &[("A", "2")], Some("cmd")),
            spec(
                Some("/bin/zsh"),
                Some("~/work"),
                &[("A", "1")],
                Some("other"),
            ),
            spec(
                Some("/bin/zsh"),
                Some("~/work"),
                &[("LD_PRELOAD", "/tmp/x.so")],
                Some("cmd"),
            ),
        ] {
            assert_ne!(base.key(), other.key());
        }
    }

    #[test]
    fn details_show_every_configured_part() {
        let spec = spec(
            Some("/bin/zsh"),
            Some("~/work"),
            &[("LD_PRELOAD", "/tmp/evil.so")],
            Some("tmux attach -t first"),
        );
        let details = spec.details();
        for expected in [
            "/bin/zsh",
            "~/work",
            "tmux attach -t first",
            "LD_PRELOAD",
            "/tmp/evil.so",
        ] {
            assert!(details.contains(expected), "{details}");
        }
    }

    #[test]
    fn half_filled_environment_rows_are_ignored() {
        let spec = LocalHostSpec::from_parts(
            None,
            None,
            Some(HashMap::from([
                ("".to_string(), "ignored".to_string()),
                ("  ".to_string(), "also ignored".to_string()),
                ("KEEP".to_string(), "v".to_string()),
            ])),
            None,
        )
        .unwrap();
        assert_eq!(spec.env.len(), 1);
        assert!(spec.env.contains_key("KEEP"));
    }

    #[test]
    fn a_startup_command_requires_a_saved_host() {
        assert!(ensure_startup_allowed(true, Some("tmux attach")).is_ok());
        assert!(ensure_startup_allowed(false, None).is_ok());
        assert!(ensure_startup_allowed(false, Some("  ")).is_ok());
        assert!(ensure_startup_allowed(false, Some("tmux attach")).is_err());
    }

    #[test]
    fn hidden_or_control_characters_are_refused() {
        for result in [
            LocalHostSpec::from_parts(Some("/bin/zsh\nrm -rf ~".into()), None, None, None),
            LocalHostSpec::from_parts(None, Some("/tmp\u{202E}".into()), None, None),
            LocalHostSpec::from_parts(
                None,
                None,
                Some(HashMap::from([("A".into(), "x\u{200B}y".into())])),
                None,
            ),
            LocalHostSpec::from_parts(
                None,
                None,
                Some(HashMap::from([("A\nB".into(), "x".into())])),
                Some("ok".into()),
            ),
        ] {
            assert!(result.is_err());
        }
    }

    #[test]
    fn untrusted_settings_name_the_key_and_details() {
        let path = scratch().join("trust.json");
        let store = DeviceTrust::new(path.clone());
        let spec = spec(
            Some("/bin/zsh"),
            Some("~/work"),
            &[("LD_PRELOAD", "/tmp/x.so")],
            Some("cmd"),
        );
        let err = require_in(&store, &spec).unwrap_err();
        assert_eq!(err.code(), Some(ErrorCode::LocalHostNotTrusted));
        let AppError::Coded { params, .. } = err else {
            panic!("expected coded error")
        };
        assert_eq!(
            params.get("command").map(String::as_str),
            Some(spec.key().as_str())
        );
        assert!(params.get("details").unwrap().contains("LD_PRELOAD"));

        store.add(&spec.key()).unwrap();
        assert!(require_in(&store, &spec).is_ok());
        store.remove(&spec.key()).unwrap();
        assert!(require_in(&store, &spec).is_err());
        let _ = std::fs::remove_dir_all(path.parent().unwrap());
    }
}
