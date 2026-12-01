//! Podman in place of Docker. Podman's CLI takes Docker's commands and flags
//! (`ps --format`, `exec -it`, `logs --follow`, `compose`), so on a host without
//! `docker` but with `podman`, every docker command line runs under a small
//! POSIX `sh` shim that makes `docker` call `podman`. A host with Docker runs as
//! before; on a host with neither, the command exits 127 with "docker: command not
//! found" on stderr, as it did before the shim.

use crate::ssh::exec::{run_in, shell_quote, stdout_within};
use crate::ssh::session::Machine;
use std::time::Duration;

const SHIM: &str = "if ! command -v docker >/dev/null 2>&1; then \
    if command -v podman >/dev/null 2>&1; then docker() { podman \"$@\"; }; \
    else echo 'docker: command not found' >&2; exit 127; fi; fi; ";

/// `cmd` (docker command lines, in sh syntax) run by `sh`, with Podman standing in
/// for a missing Docker. `sh` also keeps the shim independent of the login shell.
pub fn with_engine(cmd: &str) -> String {
    format!("sh -c {}", shell_quote(&format!("{SHIM}{cmd}")))
}

/// A prefix that runs `docker <args> <whatever follows>` with the engine shim:
/// the words appended after it reach docker as its further arguments.
pub fn engine_prefix(args: &str) -> String {
    format!(
        "sh -c {} sh {args}",
        shell_quote(&format!("{SHIM}docker \"$@\""))
    )
}

/// Runs `cmd` on `host` with the engine shim. It is already an `sh -c` line, so it
/// goes behind the host's prefix (an LXC's `pct exec`) as is, quoted only once,
/// which login shells such as fish read the same as sh.
pub async fn engine_stdout(host: &Machine, cmd: &str, limit: Duration) -> Result<String, String> {
    stdout_within(
        &host.handle,
        &run_in(host.inside.as_deref(), &with_engine(cmd)),
        limit,
    )
    .await
}

/// The same line `engine_stdout` runs, for a channel the caller opens itself.
pub fn engine_line(host: &Machine, cmd: &str) -> String {
    run_in(host.inside.as_deref(), &with_engine(cmd))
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
        // One level of quoting: no backslash ever sits inside a quoted span.
        assert!(!line.contains("\\'\\'"), "{line}");
    }

    #[test]
    fn the_prefix_passes_the_words_after_it_to_docker() {
        let prefix = engine_prefix("exec -i 'web'");
        assert!(prefix.starts_with("sh -c '"), "{prefix}");
        assert!(prefix.ends_with(" sh exec -i 'web'"), "{prefix}");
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

    /// Runs the wrapped line in a real `sh` with a PATH holding only fakes.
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
