//! Docker or Podman. With no engine chosen, a POSIX host without `docker` runs docker
//! command lines under an `sh` shim that makes `docker` call `podman`.

use crate::ssh::exec::{run_captured, run_in, shell_quote, stdout_within, Captured};
use crate::ssh::session::Machine;
use serde::{Deserialize, Serialize};
use std::time::Duration;

const AUTO_SHIM: &str = "if ! command -v docker >/dev/null 2>&1; then \
    if command -v podman >/dev/null 2>&1; then docker() { podman \"$@\"; }; \
    else echo 'docker: command not found' >&2; exit 127; fi; fi; ";
const PODMAN_SHIM: &str = "docker() { podman \"$@\"; }; ";

/// Lists each installed engine's version line; `podman-docker` answers as Podman under both names.
const PROBE: &str =
    "for e in docker podman; do command -v \"$e\" >/dev/null 2>&1 && \"$e\" --version 2>/dev/null; done";

const VERSION_TIMEOUT: Duration = Duration::from_secs(10);

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Engine {
    Docker,
    Podman,
}

fn shim(engine: Option<Engine>) -> &'static str {
    match engine {
        None => AUTO_SHIM,
        Some(Engine::Docker) => "",
        Some(Engine::Podman) => PODMAN_SHIM,
    }
}

pub fn with_engine(engine: Option<Engine>, cmd: &str) -> String {
    format!("sh -c {}", shell_quote(&format!("{}{cmd}", shim(engine))))
}

/// A host with no POSIX shell (Windows, RouterOS) gets `cmd` as is.
pub fn with_engine_on(platform: Option<&str>, engine: Option<Engine>, cmd: &str) -> String {
    match platform {
        None => with_engine(engine, cmd),
        Some(_) => cmd.to_string(),
    }
}

/// A prefix that runs `docker <args> <whatever follows>` on `engine`.
pub fn engine_prefix(engine: Option<Engine>, args: &str) -> String {
    format!(
        "sh -c {} sh {args}",
        shell_quote(&format!("{}docker \"$@\"", shim(engine)))
    )
}

pub fn engine_line(host: &Machine, cmd: &str) -> String {
    run_in(
        host.inside.as_deref(),
        &with_engine_on(host.platform, host.engine, cmd),
    )
}

pub async fn engine_stdout(host: &Machine, cmd: &str, limit: Duration) -> Result<String, String> {
    stdout_within(&host.handle, &engine_line(host, cmd), limit).await
}

pub async fn engine_captured(
    host: &Machine,
    cmd: &str,
    limit: Duration,
) -> Result<Captured, String> {
    tokio::time::timeout(limit, run_captured(&host.handle, &engine_line(host, cmd)))
        .await
        .map_err(|_| "docker_timeout".to_string())?
}

fn engine_of(line: &str) -> Option<Engine> {
    let line = line.trim_start().to_ascii_lowercase();
    if line.starts_with("podman version") {
        Some(Engine::Podman)
    } else if line.starts_with("docker version") {
        Some(Engine::Docker)
    } else {
        None
    }
}

/// The engines whose version lines `out` holds, Docker first.
pub fn parse_engines(out: &str) -> Vec<Engine> {
    let mut engines: Vec<Engine> = Vec::new();
    for engine in out.lines().filter_map(engine_of) {
        if !engines.contains(&engine) {
            engines.push(engine);
        }
    }
    engines.sort_by_key(|e| *e == Engine::Podman);
    engines
}

pub async fn detect(host: &Machine) -> Result<Vec<Engine>, String> {
    let script = if host.platform.is_none() {
        PROBE
    } else {
        "docker --version"
    };
    let line = run_in(
        host.inside.as_deref(),
        &with_engine_on(host.platform, Some(Engine::Docker), script),
    );
    Ok(parse_engines(
        &stdout_within(&host.handle, &line, VERSION_TIMEOUT).await?,
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    const PS: &str = "docker ps --format '{{json .}}'";

    #[test]
    fn behind_an_lxc_prefix_the_line_is_quoted_once() {
        let line = run_in(Some("pct exec 101 --"), &with_engine(None, PS));
        assert!(line.starts_with("pct exec 101 -- sh -c '"), "{line}");
        assert!(!line.contains("\\'\\'"), "{line}");
    }

    #[test]
    fn the_prefix_passes_the_words_after_it_to_docker() {
        let prefix = engine_prefix(None, "exec -i 'web'");
        assert!(prefix.starts_with("sh -c '"), "{prefix}");
        assert!(prefix.ends_with(" sh exec -i 'web'"), "{prefix}");
    }

    #[test]
    fn a_host_without_a_posix_shell_runs_the_line_as_is() {
        assert_eq!(
            with_engine_on(Some("windows"), Some(Engine::Podman), PS),
            PS
        );
        assert_eq!(with_engine_on(None, None, PS), with_engine(None, PS));
    }

    #[test]
    fn each_choice_has_its_own_shim() {
        let auto = with_engine(None, PS);
        assert!(auto.contains("if ! command -v docker"), "{auto}");
        assert!(auto.contains("podman \"$@\""), "{auto}");

        let docker = with_engine(Some(Engine::Docker), PS);
        assert_eq!(docker, format!("sh -c {}", shell_quote(PS)));

        let podman = with_engine(Some(Engine::Podman), PS);
        assert!(
            podman.starts_with("sh -c 'docker() { podman \"$@\"; }; docker ps"),
            "{podman}"
        );
        assert!(!podman.contains("command -v"), "{podman}");
    }

    #[test]
    fn version_lines_name_the_installed_engines_docker_first() {
        assert_eq!(
            parse_engines("Docker version 27.3.1, build ce12230\n"),
            [Engine::Docker]
        );
        assert_eq!(
            parse_engines("podman version 5.2.2\nDocker version 27.3.1\n"),
            [Engine::Docker, Engine::Podman]
        );
        assert_eq!(
            parse_engines("Welcome to the box\npodman version 4.9.4\npodman version 4.9.4\n"),
            [Engine::Podman]
        );
        assert!(parse_engines("").is_empty());
        assert!(parse_engines("sh: docker: not found").is_empty());
    }

    #[test]
    fn wraps_the_command_in_one_sh_argument() {
        let wrapped = with_engine(None, PS);
        assert!(wrapped.starts_with("sh -c '"), "{wrapped}");
        assert!(
            wrapped.ends_with("--format '\\''{{json .}}'\\'''"),
            "{wrapped}"
        );
    }

    #[cfg(unix)]
    fn run_with(tools: &[&str], line: &str) -> (i32, String, String) {
        use std::os::unix::fs::PermissionsExt;
        #[allow(clippy::disallowed_methods)] // tests run on desktop
        let dir = std::env::temp_dir().join(format!("voltius-engine-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        // The line starts `sh -c`, so sh must be on the fakes-only PATH too.
        std::os::unix::fs::symlink("/bin/sh", dir.join("sh")).unwrap();
        for tool in tools {
            let path = dir.join(tool);
            std::fs::write(&path, format!("#!/bin/sh\necho {tool} \"$@\"\n")).unwrap();
            std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o755)).unwrap();
        }
        let out = std::process::Command::new("/bin/sh")
            .arg("-c")
            .arg(line)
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
        let line = |engine| {
            format!(
                "{} cat /etc/hostname",
                engine_prefix(engine, "exec -i 'web'")
            )
        };
        assert_eq!(
            run_with(&["podman"], &line(None)).1,
            "podman exec -i web cat /etc/hostname"
        );
        assert_eq!(
            run_with(&["docker"], &line(None)).1,
            "docker exec -i web cat /etc/hostname"
        );
        assert_eq!(
            run_with(&["docker", "podman"], &line(Some(Engine::Podman))).1,
            "podman exec -i web cat /etc/hostname"
        );
    }

    #[cfg(unix)]
    #[test]
    fn docker_wins_podman_stands_in_and_neither_says_so() {
        let cmd = "docker ps -a && docker compose ls";
        assert_eq!(
            run_with(&["docker", "podman"], &with_engine(None, cmd)).1,
            "docker ps -a\ndocker compose ls"
        );
        assert_eq!(
            run_with(&["podman"], &with_engine(None, cmd)).1,
            "podman ps -a\npodman compose ls"
        );
        let (code, _, err) = run_with(&[], &with_engine(None, cmd));
        assert_eq!(code, 127);
        assert!(err.contains("command not found"), "{err}");
    }

    #[cfg(unix)]
    #[test]
    fn a_chosen_engine_runs_even_when_the_other_is_installed() {
        let both = ["docker", "podman"];
        assert_eq!(
            run_with(&both, &with_engine(Some(Engine::Podman), "docker ps -a")).1,
            "podman ps -a"
        );
        assert_eq!(
            run_with(&both, &with_engine(Some(Engine::Docker), "docker ps -a")).1,
            "docker ps -a"
        );
    }

    #[cfg(unix)]
    #[test]
    fn the_probe_lists_every_installed_engine() {
        let line = with_engine(Some(Engine::Docker), PROBE);
        assert_eq!(
            run_with(&["docker", "podman"], &line).1,
            "docker --version\npodman --version"
        );
        assert_eq!(run_with(&["podman"], &line).1, "podman --version");
    }
}
