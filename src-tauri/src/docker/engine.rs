//! Podman in place of Docker: on a POSIX host without `docker`, docker command lines
//! run under an `sh` shim that makes `docker` call `podman`.

use crate::ssh::exec::{run_in, shell_quote, stdout_within};
use crate::ssh::session::Machine;
use serde::Serialize;
use std::time::Duration;

const SHIM: &str = "if ! command -v docker >/dev/null 2>&1; then \
    if command -v podman >/dev/null 2>&1; then docker() { podman \"$@\"; }; \
    else echo 'docker: command not found' >&2; exit 127; fi; fi; ";

const VERSION_TIMEOUT: Duration = Duration::from_secs(10);

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Engine {
    Docker,
    Podman,
}

pub fn with_engine(cmd: &str) -> String {
    format!("sh -c {}", shell_quote(&format!("{SHIM}{cmd}")))
}

/// A host with no POSIX shell (Windows, RouterOS) gets `cmd` as is.
pub fn with_engine_on(platform: Option<&str>, cmd: &str) -> String {
    match platform {
        None => with_engine(cmd),
        Some(_) => cmd.to_string(),
    }
}

/// A prefix that runs `docker <args> <whatever follows>` with the engine shim.
pub fn engine_prefix(args: &str) -> String {
    format!(
        "sh -c {} sh {args}",
        shell_quote(&format!("{SHIM}docker \"$@\""))
    )
}

pub fn engine_line(host: &Machine, cmd: &str) -> String {
    run_in(host.inside.as_deref(), &with_engine_on(host.platform, cmd))
}

pub async fn engine_stdout(host: &Machine, cmd: &str, limit: Duration) -> Result<String, String> {
    stdout_within(&host.handle, &engine_line(host, cmd), limit).await
}

/// Podman names itself in `--version`, also behind a `podman-docker` alias.
pub fn parse_engine(version: &str) -> Option<Engine> {
    version.lines().find_map(|line| {
        let line = line.trim_start().to_ascii_lowercase();
        if line.starts_with("podman version") {
            Some(Engine::Podman)
        } else if line.starts_with("docker version") {
            Some(Engine::Docker)
        } else {
            None
        }
    })
}

pub async fn detect(host: &Machine) -> Result<Option<Engine>, String> {
    let out = engine_stdout(host, "docker --version", VERSION_TIMEOUT).await?;
    Ok(parse_engine(&out))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn behind_an_lxc_prefix_the_line_is_quoted_once() {
        let line = run_in(
            Some("pct exec 101 --"),
            &with_engine("docker ps --format '{{json .}}'"),
        );
        assert!(line.starts_with("pct exec 101 -- sh -c '"), "{line}");
        assert!(!line.contains("\\'\\'"), "{line}");
    }

    #[test]
    fn the_prefix_passes_the_words_after_it_to_docker() {
        let prefix = engine_prefix("exec -i 'web'");
        assert!(prefix.starts_with("sh -c '"), "{prefix}");
        assert!(prefix.ends_with(" sh exec -i 'web'"), "{prefix}");
    }

    #[test]
    fn a_host_without_a_posix_shell_runs_the_line_as_is() {
        let cmd = "docker ps --format '{{json .}}'";
        assert_eq!(with_engine_on(Some("windows"), cmd), cmd);
        assert_eq!(with_engine_on(None, cmd), with_engine(cmd));
    }

    #[test]
    fn the_version_line_names_the_engine() {
        assert_eq!(
            parse_engine("Docker version 27.3.1, build ce12230\n"),
            Some(Engine::Docker)
        );
        assert_eq!(parse_engine("podman version 5.2.2\n"), Some(Engine::Podman));
        assert_eq!(
            parse_engine("Welcome to the box\npodman version 4.9.4\n"),
            Some(Engine::Podman)
        );
        assert_eq!(parse_engine(""), None);
        assert_eq!(parse_engine("sh: docker: not found"), None);
    }

    #[test]
    fn wraps_the_command_in_one_sh_argument() {
        let wrapped = with_engine("docker ps --format '{{json .}}'");
        assert!(wrapped.starts_with("sh -c '"), "{wrapped}");
        assert!(wrapped.contains("podman \"$@\""));
        assert!(
            wrapped.ends_with("--format '\\''{{json .}}'\\'''"),
            "{wrapped}"
        );
    }

    #[cfg(unix)]
    fn run_with(tools: &[&str], cmd: &str) -> (i32, String, String) {
        use std::os::unix::fs::PermissionsExt;
        #[allow(clippy::disallowed_methods)] // tests run on desktop
        let dir = std::env::temp_dir().join(format!("voltius-engine-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        // The wrapped line starts `sh -c`, so sh must be on the fakes-only PATH too.
        std::os::unix::fs::symlink("/bin/sh", dir.join("sh")).unwrap();
        for tool in tools {
            let path = dir.join(tool);
            std::fs::write(&path, format!("#!/bin/sh\necho {tool} \"$@\"\n")).unwrap();
            std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o755)).unwrap();
        }
        let out = std::process::Command::new("/bin/sh")
            .arg("-c")
            .arg(with_engine(cmd))
            // Only the fakes: a CI machine may have the real docker in /usr/bin.
            .env("PATH", &dir)
            .env_remove("ENV")
            .output()
            .unwrap();
        let _ = std::fs::remove_dir_all(dir);
        (
            out.status.code().unwrap_or(-1),
            String::from_utf8_lossy(&out.stdout).trim().to_string(),
            String::from_utf8_lossy(&out.stderr).trim().to_string(),
        )
    }

    #[cfg(unix)]
    #[test]
    fn the_exec_prefix_reaches_the_engine_with_the_command_after_it() {
        let line = format!("{} cat /etc/hostname", engine_prefix("exec -i 'web'"));
        assert_eq!(
            run_with(&["podman"], &line).1,
            "podman exec -i web cat /etc/hostname"
        );
        assert_eq!(
            run_with(&["docker"], &line).1,
            "docker exec -i web cat /etc/hostname"
        );
    }

    #[cfg(unix)]
    #[test]
    fn docker_wins_podman_stands_in_and_neither_says_so() {
        let cmd = "docker ps -a && docker compose ls";
        assert_eq!(
            run_with(&["docker", "podman"], cmd).1,
            "docker ps -a\ndocker compose ls"
        );
        assert_eq!(
            run_with(&["podman"], cmd).1,
            "podman ps -a\npodman compose ls"
        );
        let (code, _, err) = run_with(&[], cmd);
        assert_eq!(code, 127);
        assert!(err.contains("command not found"), "{err}");
    }
}
