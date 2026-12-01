//! `ProxyCommand`: the first hop is a local program whose stdin and stdout
//! carry the SSH stream, as in OpenSSH (`ssh -W %h:%p bastion`,
//! `cloudflared access ssh --hostname %h`, …).
//!
//! A host's command reaches this device through sync, a team vault or an
//! import, so it only runs once the user allowed that exact command here
//! ([`trust`]). The allow list lives in this device's config dir and never syncs.

use super::ProxyError;
use sha2::{Digest, Sha256};
use std::io;
use std::pin::Pin;
use std::process::Stdio;
use std::sync::{LazyLock, Mutex};
use std::task::{Context, Poll};
use tokio::io::{AsyncBufReadExt, AsyncRead, AsyncWrite, BufReader, ReadBuf};
use tokio::process::{Child, ChildStdin, ChildStdout};

/// The program's pipes; the program is killed when the stream is dropped.
pub struct CommandStream {
    _child: Child,
    stdin: ChildStdin,
    stdout: ChildStdout,
}

impl AsyncRead for CommandStream {
    fn poll_read(
        self: Pin<&mut Self>,
        cx: &mut Context<'_>,
        buf: &mut ReadBuf<'_>,
    ) -> Poll<io::Result<()>> {
        Pin::new(&mut self.get_mut().stdout).poll_read(cx, buf)
    }
}

impl AsyncWrite for CommandStream {
    fn poll_write(
        self: Pin<&mut Self>,
        cx: &mut Context<'_>,
        buf: &[u8],
    ) -> Poll<io::Result<usize>> {
        Pin::new(&mut self.get_mut().stdin).poll_write(cx, buf)
    }
    fn poll_flush(self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<io::Result<()>> {
        Pin::new(&mut self.get_mut().stdin).poll_flush(cx)
    }
    fn poll_shutdown(self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<io::Result<()>> {
        Pin::new(&mut self.get_mut().stdin).poll_shutdown(cx)
    }
}

/// Fills in OpenSSH's tokens: `%h` and `%n` (the host), `%p` (the port), `%%`.
/// The host is checked first, since it lands in a shell command line and,
/// unlike the command, was never shown to the user for approval.
pub(crate) fn expand(template: &str, host: &str, port: u16) -> Result<String, ProxyError> {
    if host.is_empty()
        || !host
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '_' | ':' | '[' | ']'))
    {
        return Err(command_error(format!(
            "the host name {host:?} can't be passed to a proxy command"
        )));
    }
    let mut out = String::with_capacity(template.len() + host.len());
    let mut chars = template.chars();
    while let Some(c) = chars.next() {
        if c != '%' {
            out.push(c);
            continue;
        }
        match chars.next() {
            Some('h' | 'n') => out.push_str(host),
            Some('p') => out.push_str(&port.to_string()),
            Some('%') => out.push('%'),
            Some(other) => {
                return Err(command_error(format!(
                    "the token %{other} is not supported in a proxy command"
                )))
            }
            None => return Err(command_error("a proxy command can't end with %".into())),
        }
    }
    Ok(out)
}

fn command_error(detail: String) -> ProxyError {
    ProxyError::Command { detail }
}

/// Starts the command through the system shell, like OpenSSH does.
pub(crate) fn spawn(template: &str, host: &str, port: u16) -> Result<CommandStream, ProxyError> {
    if !is_trusted(template) {
        return Err(ProxyError::CommandNotTrusted {
            command: template.to_string(),
        });
    }
    start(template, host, port)
}

fn start(template: &str, host: &str, port: u16) -> Result<CommandStream, ProxyError> {
    let line = expand(template, host, port)?;
    let mut cmd = shell(&line)?;
    cmd.stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);
    let mut child = cmd
        .spawn()
        .map_err(|e| command_error(format!("could not start the proxy command: {e}")))?;
    let (Some(stdin), Some(stdout)) = (child.stdin.take(), child.stdout.take()) else {
        return Err(command_error("the proxy command has no pipes".into()));
    };
    if let Some(stderr) = child.stderr.take() {
        // The program's own complaints ("Could not resolve hostname …") go to the log.
        tokio::spawn(async move {
            let mut lines = BufReader::new(stderr).lines();
            while let Ok(Some(line)) = lines.next_line().await {
                log::warn!("proxy command: {line}");
            }
        });
    }
    Ok(CommandStream {
        _child: child,
        stdin,
        stdout,
    })
}

#[cfg(unix)]
#[cfg(not(any(target_os = "android", target_os = "ios")))]
fn shell(line: &str) -> Result<tokio::process::Command, ProxyError> {
    let mut cmd = tokio::process::Command::new("/bin/sh");
    cmd.arg("-c").arg(format!("exec {line}"));
    Ok(cmd)
}

#[cfg(windows)]
fn shell(line: &str) -> Result<tokio::process::Command, ProxyError> {
    use std::os::windows::process::CommandExt;
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    let mut cmd = std::process::Command::new("cmd.exe");
    // `raw_arg`: cmd.exe parses its own command line, so the line goes in unquoted.
    cmd.args(["/d", "/s", "/c"])
        .raw_arg(format!("\"{line}\""))
        .creation_flags(CREATE_NO_WINDOW);
    Ok(cmd.into())
}

#[cfg(any(target_os = "android", target_os = "ios"))]
fn shell(_line: &str) -> Result<tokio::process::Command, ProxyError> {
    Err(command_error(
        "proxy commands are not available on this device".into(),
    ))
}

// ─── Approval on this device ─────────────────────────────────────────────────

static TRUSTED: LazyLock<Mutex<Option<Vec<String>>>> = LazyLock::new(Default::default);

fn digest(command: &str) -> String {
    let hash = Sha256::digest(command.as_bytes());
    hash.iter().map(|b| format!("{b:02x}")).collect()
}

fn with_trusted<T>(f: impl FnOnce(&mut Vec<String>) -> T) -> T {
    let mut guard = TRUSTED.lock().unwrap_or_else(|e| e.into_inner());
    let list = guard.get_or_insert_with(|| {
        crate::storage::config::load_proxy_command_trust().unwrap_or_else(|e| {
            log::warn!("proxy command approvals: {e}");
            Vec::new()
        })
    });
    f(list)
}

pub(crate) fn is_trusted(command: &str) -> bool {
    let d = digest(command);
    with_trusted(|list| list.contains(&d))
}

/// Allows `command` on this device. Only the app's own prompt calls this; no
/// MCP tool or synced setting reaches it.
#[tauri::command]
pub fn proxy_command_trust(command: String) -> Result<(), String> {
    let d = digest(&command);
    with_trusted(|list| {
        if list.contains(&d) {
            return Ok(());
        }
        list.push(d);
        crate::storage::config::save_proxy_command_trust(list)
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn expands_openssh_tokens() {
        assert_eq!(
            expand("ssh -W %h:%p bastion", "db.internal", 2222).unwrap(),
            "ssh -W db.internal:2222 bastion"
        );
        assert_eq!(expand("echo %n 100%%", "h", 22).unwrap(), "echo h 100%");
        assert_eq!(expand("nc %h %p", "[::1]", 22).unwrap(), "nc [::1] 22");
    }

    #[test]
    fn rejects_unknown_tokens() {
        assert!(matches!(
            expand("ssh -l %r %h", "h", 22),
            Err(ProxyError::Command { .. })
        ));
        assert!(matches!(
            expand("nc %h 22 %", "h", 22),
            Err(ProxyError::Command { .. })
        ));
    }

    #[test]
    fn a_host_cannot_smuggle_shell_syntax_into_an_approved_command() {
        for host in [
            "h; rm -rf ~",
            "h$(id)",
            "h`id`",
            "h|nc",
            "h&calc",
            "h x",
            "",
        ] {
            assert!(
                matches!(
                    expand("nc %h %p", host, 22),
                    Err(ProxyError::Command { .. })
                ),
                "{host:?} was accepted"
            );
        }
    }

    #[tokio::test]
    async fn an_unapproved_command_never_starts() {
        let marker = format!("echo voltius-{}", uuid::Uuid::new_v4());
        assert!(matches!(
            spawn(&marker, "h", 22),
            Err(ProxyError::CommandNotTrusted { command }) if command == marker
        ));
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn the_stream_is_the_programs_stdin_and_stdout() {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        let mut stream = start("cat", "h", 22).unwrap();
        stream
            .write_all(
                b"SSH-2.0-test
",
            )
            .await
            .unwrap();
        let mut buf = [0u8; 14];
        stream.read_exact(&mut buf).await.unwrap();
        assert_eq!(
            &buf,
            b"SSH-2.0-test
"
        );
    }

    #[test]
    fn approval_is_per_exact_command() {
        assert_ne!(digest("nc %h %p"), digest("nc %h %p "));
        assert_eq!(digest("nc %h %p"), digest("nc %h %p"));
    }
}
