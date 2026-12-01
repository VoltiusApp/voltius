//! Runs a password manager's CLI: no shell, arguments as a list, a timeout, no
//! window on Windows. Secrets never reach the arguments; callers pass them
//! through `env`, which only the child process sees.

use crate::commands::win_proc::prevent_visible_child_window;
use std::ffi::{OsStr, OsString};
use std::path::PathBuf;
use std::process::Stdio;
use std::time::Duration;

pub struct CliOutput {
    pub code: Option<i32>,
    pub stdout: String,
    pub stderr: String,
}

impl CliOutput {
    /// The last non-empty line of stderr, or `fallback` when there is none.
    pub fn error(&self, fallback: &str) -> String {
        self.stderr
            .lines()
            .rfind(|l| !l.trim().is_empty())
            .unwrap_or(fallback)
            .trim()
            .to_string()
    }

    /// stdout when the program succeeded, otherwise `error(fallback)`.
    pub fn into_result(self, fallback: &str) -> Result<String, String> {
        if self.code == Some(0) {
            Ok(self.stdout)
        } else {
            Err(self.error(fallback))
        }
    }
}

/// The error `run` returns when the program is not installed.
pub const MISSING: &str = "missing";

/// `name` in `path`; with `pathext` (Windows) also `name` plus each of its
/// extensions, so an npm-installed `bw.cmd` is found as `bw`.
pub fn resolve_in(name: &str, path: &OsStr, pathext: Option<&OsStr>) -> Option<PathBuf> {
    let exts: Vec<String> = pathext
        .map(|e| {
            e.to_string_lossy()
                .split(';')
                .filter(|x| !x.is_empty())
                .map(str::to_owned)
                .collect()
        })
        .unwrap_or_default();
    for dir in std::env::split_paths(path) {
        if exts.is_empty() {
            let candidate = dir.join(name);
            if candidate.is_file() {
                return Some(candidate);
            }
            continue;
        }
        for ext in &exts {
            let candidate = dir.join(format!("{name}{}", ext.to_ascii_lowercase()));
            if candidate.is_file() {
                return Some(candidate);
            }
        }
    }
    None
}

/// `path` plus where CLIs usually live on macOS and Linux: an app started from the
/// Finder, the Dock or a desktop launcher gets a PATH without them.
pub fn search_path(path: OsString, home: Option<PathBuf>, windows: bool) -> OsString {
    if windows {
        return path;
    }
    let mut dirs: Vec<PathBuf> = std::env::split_paths(&path).collect();
    let mut extra = vec![
        PathBuf::from("/opt/homebrew/bin"),
        PathBuf::from("/usr/local/bin"),
    ];
    if let Some(home) = home {
        extra.extend([
            home.join(".local/bin"),
            home.join(".npm-global/bin"),
            home.join("bin"),
        ]);
    }
    for dir in extra {
        if !dirs.contains(&dir) {
            dirs.push(dir);
        }
    }
    std::env::join_paths(dirs).unwrap_or(path)
}

fn resolve(name: &str) -> Option<PathBuf> {
    let path = search_path(
        std::env::var_os("PATH").unwrap_or_default(),
        dirs::home_dir(),
        cfg!(windows),
    );
    let pathext = if cfg!(windows) {
        Some(std::env::var_os("PATHEXT").unwrap_or_else(|| OsString::from(".COM;.EXE;.BAT;.CMD")))
    } else {
        None
    };
    resolve_in(name, &path, pathext.as_deref())
}

/// Runs `program` with `args`. `env` reaches only this child; nothing is read from stdin.
pub async fn run(
    program: &str,
    args: &[&str],
    env: &[(&str, &str)],
    timeout: Duration,
) -> Result<CliOutput, String> {
    let exe = resolve(program).ok_or_else(|| MISSING.to_string())?;
    let mut cmd = tokio::process::Command::new(exe);
    cmd.args(args)
        .envs(env.iter().copied())
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);
    prevent_visible_child_window(&mut cmd);
    let out = tokio::time::timeout(timeout, cmd.output())
        .await
        .map_err(|_| format!("{program} did not answer within {} s", timeout.as_secs()))?
        .map_err(|e| format!("{program} could not start: {e}"))?;
    Ok(CliOutput {
        code: out.status.code(),
        stdout: String::from_utf8_lossy(&out.stdout).into_owned(),
        stderr: String::from_utf8_lossy(&out.stderr).into_owned(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::ffi::OsString;

    #[test]
    fn resolve_finds_cmd_through_pathext() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join("bw.cmd"), "@echo off").unwrap();
        let path = OsString::from(dir.path());
        let found = resolve_in("bw", &path, Some(&OsString::from(".EXE;.CMD")));
        assert_eq!(found, Some(dir.path().join("bw.cmd")));
    }

    #[test]
    fn resolve_prefers_the_bare_name_without_pathext() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join("op"), "").unwrap();
        let path = OsString::from(dir.path());
        assert_eq!(resolve_in("op", &path, None), Some(dir.path().join("op")));
    }

    #[test]
    fn unix_search_adds_the_usual_install_dirs() {
        let path = search_path(
            std::ffi::OsString::from("/usr/bin"),
            Some(PathBuf::from("/home/me")),
            false,
        );
        let dirs: Vec<PathBuf> = std::env::split_paths(&path).collect();
        assert_eq!(dirs[0], PathBuf::from("/usr/bin"));
        for extra in [
            "/opt/homebrew/bin",
            "/usr/local/bin",
            "/home/me/.local/bin",
            "/home/me/.npm-global/bin",
        ] {
            assert!(
                dirs.contains(&PathBuf::from(extra)),
                "{extra} missing from {dirs:?}"
            );
        }
        let windows = search_path(std::ffi::OsString::from("C:/bin"), None, true);
        assert_eq!(windows, std::ffi::OsString::from("C:/bin"));
    }

    #[test]
    fn a_failure_reports_the_last_stderr_line_or_the_fallback() {
        let out = |code, stderr: &str| CliOutput {
            code,
            stdout: "ok".into(),
            stderr: stderr.into(),
        };
        assert_eq!(out(Some(0), "noise").into_result("x"), Ok("ok".into()));
        assert_eq!(
            out(Some(1), "warning\n  Vault is locked.  \n").into_result("x"),
            Err("Vault is locked.".into())
        );
        assert_eq!(
            out(None, "").into_result("bw failed"),
            Err("bw failed".into())
        );
        assert_eq!(
            out(Some(1), "Not logged in\n\n   \n").into_result("x"),
            Err("Not logged in".into())
        );
    }

    #[test]
    fn resolve_misses_absent_program() {
        let dir = tempfile::tempdir().unwrap();
        let path = OsString::from(dir.path());
        assert_eq!(resolve_in("op", &path, Some(&OsString::from(".EXE"))), None);
    }
}
