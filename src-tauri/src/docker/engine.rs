//! Podman in place of Docker. Podman's CLI takes Docker's commands and flags
//! (`ps --format`, `exec -it`, `logs --follow`, `compose`), so on a host without
//! `docker` but with `podman`, every docker command line runs under a small
//! POSIX `sh` shim that makes `docker` call `podman`. A host with Docker runs as
//! before, and a host with neither still reports "docker: command not found",
//! which the Docker panel recognises.

use crate::ssh::exec::shell_quote;

const SHIM: &str = "if ! command -v docker >/dev/null 2>&1; then \
    if command -v podman >/dev/null 2>&1; then docker() { podman \"$@\"; }; \
    else echo 'docker: command not found' >&2; exit 127; fi; fi; ";

/// `cmd` (docker command lines, in sh syntax) run by `sh`, with Podman standing in
/// for a missing Docker. `sh` also keeps the shim independent of the login shell.
pub fn with_engine(cmd: &str) -> String {
    format!("sh -c {}", shell_quote(&format!("{SHIM}{cmd}")))
}

#[cfg(test)]
mod tests {
    use super::*;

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
