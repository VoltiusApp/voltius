//! `ProxyCommand`: the first hop is a local program whose stdin and stdout
//! carry the SSH stream, as in OpenSSH (`ssh -W %h:%p bastion`,
//! `cloudflared access ssh --hostname %h`, …).
//!
//! A host's command reaches this device through sync, a team vault, an import or
//! the MCP server, so it only runs once the user allowed that exact command here
//! ([`proxy_command_trust`]). The allow list lives in this device's config dir,
//! below `local/`, which neither sync nor the backup blob collects.

use super::ProxyError;
use sha2::{Digest, Sha256};
use std::collections::VecDeque;
use std::io;
use std::path::PathBuf;
use std::pin::Pin;
use std::process::Stdio;
use std::sync::{Arc, LazyLock, Mutex};
use std::task::{Context, Poll};
use tokio::io::{AsyncBufReadExt, AsyncRead, AsyncWrite, BufReader, ReadBuf};
use tokio::process::{Child, ChildStdin, ChildStdout};

/// The program's last stderr lines, shown when it quits before the server answered.
const STDERR_TAIL_LINES: usize = 5;
/// How long a program that quit early gets to finish writing why.
const STDERR_GRACE: std::time::Duration = std::time::Duration::from_millis(200);

type StderrTail = Arc<Mutex<VecDeque<String>>>;
type Drain = Pin<Box<dyn std::future::Future<Output = ()> + Send + Sync>>;

/// The program's pipes; the program is killed when the stream is dropped.
pub struct CommandStream {
    _child: Child,
    stdin: ChildStdin,
    stdout: ChildStdout,
    stderr: StderrTail,
    /// Fires once the program's stderr is closed and read to the end.
    stderr_done: Option<tokio::sync::oneshot::Receiver<()>>,
    /// Waiting for that after an early end, before reporting it.
    drain: Option<Drain>,
    answered: bool,
}

impl AsyncRead for CommandStream {
    fn poll_read(
        self: Pin<&mut Self>,
        cx: &mut Context<'_>,
        buf: &mut ReadBuf<'_>,
    ) -> Poll<io::Result<()>> {
        let this = self.get_mut();
        if let Some(drain) = this.drain.as_mut() {
            std::task::ready!(drain.as_mut().poll(cx));
            this.drain = None;
            return Poll::Ready(Err(quit_early(&this.stderr)));
        }
        let before = buf.filled().len();
        let room = buf.remaining() > 0;
        let polled = Pin::new(&mut this.stdout).poll_read(cx, buf);
        if let Poll::Ready(Ok(())) = polled {
            if buf.filled().len() > before {
                this.answered = true;
            } else if room && !this.answered {
                // The program quit before a single byte of the server came through
                // (a typo, an unknown host, a bastion refusing). Say why, and as a
                // non-transient error, so the connect isn't retried into the same wall.
                // Its stderr may still be on the way, so give it a moment first.
                let done = this.stderr_done.take();
                let mut drain: Drain = Box::pin(async move {
                    if let Some(done) = done {
                        let _ = tokio::time::timeout(STDERR_GRACE, done).await;
                    }
                });
                if drain.as_mut().poll(cx).is_pending() {
                    this.drain = Some(drain);
                    return Poll::Pending;
                }
                return Poll::Ready(Err(quit_early(&this.stderr)));
            }
        }
        polled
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

fn quit_early(stderr: &StderrTail) -> io::Error {
    let tail = stderr
        .lock()
        .map(|t| t.iter().cloned().collect::<Vec<_>>().join(" / "))
        .unwrap_or_default();
    io::Error::other(if tail.is_empty() {
        "the proxy command ended before the server answered".to_string()
    } else {
        format!("the proxy command ended before the server answered: {tail}")
    })
}

/// Unicode format characters that make a command read differently from how it
/// runs: bidi overrides and isolates, zero-width characters, the BOM.
fn is_deceptive(c: char) -> bool {
    matches!(
        c,
        '\u{00AD}'
            | '\u{061C}'
            | '\u{180E}'
            | '\u{200B}'..='\u{200F}'
            | '\u{202A}'..='\u{202E}'
            | '\u{2060}'..='\u{206F}'
            | '\u{FEFF}'
            | '\u{FFF9}'..='\u{FFFB}'
            | '\u{E0000}'..='\u{E007F}'
    )
}

/// What every command must be before it is approved or run: one visible line.
fn check_command(command: &str) -> Result<(), ProxyError> {
    if command.trim().is_empty() {
        return Err(command_error("the proxy command is empty".into()));
    }
    // A tab is harmless to both shells and common in imported configs.
    if command
        .chars()
        .any(|c| (c.is_control() && c != '\t') || is_deceptive(c))
    {
        return Err(command_error(
            "the proxy command contains control or invisible characters".into(),
        ));
    }
    Ok(())
}

/// A host or user name that goes into a command line the user approved without
/// seeing it: no shell syntax, no option (`-oProxyCommand=…`), no glob.
fn check_name(kind: &str, value: &str) -> Result<(), ProxyError> {
    let plain = |s: &str| {
        !s.is_empty()
            && s.chars()
                .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '_' | ':'))
    };
    let ok = !value.starts_with('-')
        && match value.strip_prefix('[').and_then(|v| v.strip_suffix(']')) {
            // A bracketed IPv6 literal, as OpenSSH writes it.
            Some(inner) => {
                !inner.is_empty()
                    && inner
                        .chars()
                        .all(|c| c.is_ascii_hexdigit() || matches!(c, ':' | '.'))
            }
            None => plain(value),
        };
    if ok {
        Ok(())
    } else {
        Err(command_error(format!(
            "the {kind} {value:?} can't be passed to a proxy command"
        )))
    }
}

/// Fills in OpenSSH's tokens: `%h` and `%n` (the host), `%p` (the port), `%r`
/// (the user), `%%`. The values are checked first, since they land in a shell
/// command line and, unlike the command, were never shown to the user.
pub(crate) fn expand(
    template: &str,
    host: &str,
    port: u16,
    user: Option<&str>,
) -> Result<String, ProxyError> {
    check_command(template)?;
    check_name("host name", host)?;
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
            Some('r') => {
                let user = user.filter(|u| !u.is_empty()).ok_or_else(|| {
                    command_error("the proxy command uses %r but the host has no user".into())
                })?;
                check_name("user name", user)?;
                out.push_str(user);
            }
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

/// Starts the host's command through the system shell, like OpenSSH does, once
/// this device allowed it.
pub(crate) fn spawn(
    template: &str,
    host: &str,
    port: u16,
    user: Option<&str>,
) -> Result<CommandStream, ProxyError> {
    spawn_trusted_by(&mut Trust::device(), template, host, port, user)
}

fn spawn_trusted_by(
    trust: &mut Trust,
    template: &str,
    host: &str,
    port: u16,
    user: Option<&str>,
) -> Result<CommandStream, ProxyError> {
    // Before the approval check: an "Allow" button that can't help is no use.
    if !SUPPORTED {
        return Err(command_error(
            "proxy commands are not available on this device".into(),
        ));
    }
    check_command(template)?;
    if !trust.contains(template) {
        return Err(ProxyError::CommandNotTrusted {
            command: template.to_string(),
        });
    }
    start(template, host, port, user)
}

fn start(
    template: &str,
    host: &str,
    port: u16,
    user: Option<&str>,
) -> Result<CommandStream, ProxyError> {
    let line = expand(template, host, port, user)?;
    let mut cmd = shell(&line);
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
    let tail: StderrTail = Arc::default();
    let (done_tx, done_rx) = tokio::sync::oneshot::channel();
    if let Some(stderr) = child.stderr.take() {
        let tail = Arc::clone(&tail);
        tokio::spawn(async move {
            let mut lines = BufReader::new(stderr).lines();
            while let Ok(Some(line)) = lines.next_line().await {
                log::warn!("proxy command: {line}");
                if let Ok(mut t) = tail.lock() {
                    if t.len() == STDERR_TAIL_LINES {
                        t.pop_front();
                    }
                    t.push_back(line);
                }
            }
            let _ = done_tx.send(());
        });
    }
    Ok(CommandStream {
        _child: child,
        stdin,
        stdout,
        stderr: tail,
        stderr_done: Some(done_rx),
        drain: None,
        answered: false,
    })
}

#[cfg(not(any(target_os = "android", target_os = "ios")))]
const SUPPORTED: bool = true;
#[cfg(any(target_os = "android", target_os = "ios"))]
const SUPPORTED: bool = false;

#[cfg(all(unix, not(any(target_os = "android", target_os = "ios"))))]
fn shell(line: &str) -> tokio::process::Command {
    let mut cmd = tokio::process::Command::new("/bin/sh");
    cmd.arg("-c").arg(format!("exec {line}"));
    cmd
}

/// `cmd.exe` from System32 by full path, never one found next to the app. It
/// expands `%VAR%` in the line, as it does for any command typed into it.
#[cfg(windows)]
fn shell(line: &str) -> tokio::process::Command {
    use std::os::windows::process::CommandExt;
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    let root = std::env::var_os("SystemRoot").unwrap_or_else(|| r"C:\Windows".into());
    let mut cmd = std::process::Command::new(PathBuf::from(root).join(r"System32\cmd.exe"));
    // `raw_arg`: cmd.exe parses its own command line, so the line goes in unquoted.
    cmd.args(["/d", "/s", "/c"])
        .raw_arg(format!("\"{line}\""))
        .creation_flags(CREATE_NO_WINDOW);
    cmd.into()
}

/// Never reached: [`spawn`] refuses first on these platforms.
#[cfg(any(target_os = "android", target_os = "ios"))]
fn shell(line: &str) -> tokio::process::Command {
    tokio::process::Command::new(line)
}

// ─── Approval on this device ─────────────────────────────────────────────────

/// SHA-256 digests of the commands this device allowed, kept in one file.
struct Trust {
    path: PathBuf,
    digests: Option<Vec<String>>,
}

static DEVICE_TRUST: LazyLock<Mutex<Trust>> = LazyLock::new(|| {
    Mutex::new(Trust::at(
        crate::storage::config::config_dir_peek()
            .join("local")
            .join("proxy_command_trust.json"),
    ))
});

fn digest(command: &str) -> String {
    let hash = Sha256::digest(command.as_bytes());
    hash.iter().map(|b| format!("{b:02x}")).collect()
}

impl Trust {
    fn at(path: PathBuf) -> Self {
        Self {
            path,
            digests: None,
        }
    }

    fn device() -> std::sync::MutexGuard<'static, Trust> {
        DEVICE_TRUST.lock().unwrap_or_else(|e| e.into_inner())
    }

    fn digests(&mut self) -> &mut Vec<String> {
        let path = &self.path;
        self.digests.get_or_insert_with(|| {
            std::fs::read_to_string(path)
                .ok()
                .and_then(|text| serde_json::from_str(&text).ok())
                .unwrap_or_default()
        })
    }

    fn contains(&mut self, command: &str) -> bool {
        let d = digest(command);
        self.digests().contains(&d)
    }

    /// Writes the file first; the command counts as allowed only once it is saved.
    fn allow(&mut self, command: &str) -> Result<(), String> {
        check_command(command).map_err(|e| e.to_string())?;
        let d = digest(command);
        if self.digests().contains(&d) {
            return Ok(());
        }
        let mut next = self.digests().clone();
        next.push(d);
        if let Some(dir) = self.path.parent() {
            std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
        }
        let text = serde_json::to_string_pretty(&next).map_err(|e| e.to_string())?;
        crate::storage::secrets::write_atomic(&self.path, text.as_bytes()).map_err(String::from)?;
        self.digests = Some(next);
        Ok(())
    }
}

/// Allows `command` on this device. Only the connection overlay's button calls
/// this, with the command the refusal named; no MCP tool or synced setting reaches it.
#[tauri::command]
pub fn proxy_command_trust(command: String) -> Result<(), String> {
    Trust::device().allow(&command)
}

#[cfg(test)]
mod tests {
    use super::*;

    // Tests run on desktop, where the temp dir is writable.
    #[allow(clippy::disallowed_methods)]
    fn scratch() -> PathBuf {
        std::env::temp_dir().join(format!("voltius-trust-{}", uuid::Uuid::new_v4()))
    }

    #[test]
    fn expands_openssh_tokens() {
        assert_eq!(
            expand("ssh -W %h:%p bastion", "db.internal", 2222, None).unwrap(),
            "ssh -W db.internal:2222 bastion"
        );
        assert_eq!(
            expand("echo %n 100%%", "h", 22, None).unwrap(),
            "echo h 100%"
        );
        assert_eq!(
            expand("nc %h %p", "[::1]", 22, None).unwrap(),
            "nc [::1] 22"
        );
        assert_eq!(
            expand("tsh proxy ssh %r@%h:%p", "h", 22, Some("deploy")).unwrap(),
            "tsh proxy ssh deploy@h:22"
        );
    }

    #[test]
    fn rejects_unknown_tokens_and_a_missing_user() {
        for (template, user) in [
            ("ssh -l %u %h", Some("u")),
            ("nc %h 22 %", None),
            ("ssh %r@%h", None),
        ] {
            assert!(
                matches!(
                    expand(template, "h", 22, user),
                    Err(ProxyError::Command { .. })
                ),
                "{template:?} was accepted"
            );
        }
    }

    #[test]
    fn a_name_cannot_smuggle_shell_syntax_or_options_into_an_approved_command() {
        for host in [
            "h; rm -rf ~",
            "h$(id)",
            "h`id`",
            "h|nc",
            "h&calc",
            "h x",
            "",
            "-lp",
            "-oProxyCommand=calc",
            "h[ab]",
            "[h;id]",
            "[]",
        ] {
            assert!(
                matches!(
                    expand("nc %h %p", host, 22, None),
                    Err(ProxyError::Command { .. })
                ),
                "host {host:?} was accepted"
            );
        }
        for user in ["-oX", "u;id", "u x"] {
            assert!(
                matches!(
                    expand("ssh %r@%h", "h", 22, Some(user)),
                    Err(ProxyError::Command { .. })
                ),
                "user {user:?} was accepted"
            );
        }
    }

    #[test]
    fn a_command_must_read_as_it_runs() {
        for command in [
            "nc %h %p\nrm -rf ~",
            "nc %h %p\r",
            "nc %h %p \u{E0041}",
            "nc\0 %h",
            "nc %h %p \u{202E}txt.exe",
            "nc\u{200B} %h %p",
            "   ",
        ] {
            assert!(
                matches!(check_command(command), Err(ProxyError::Command { .. })),
                "{command:?}"
            );
            assert!(
                Trust::at(scratch().join("t.json")).allow(command).is_err(),
                "{command:?}"
            );
        }
    }

    #[test]
    fn an_unapproved_command_never_starts() {
        let marker = format!("echo voltius-{}", uuid::Uuid::new_v4());
        let mut trust = Trust::at(scratch().join("t.json"));
        assert!(matches!(
            spawn_trusted_by(&mut trust, &marker, "h", 22, None),
            Err(ProxyError::CommandNotTrusted { command }) if command == marker
        ));
    }

    #[test]
    fn approval_is_saved_and_per_exact_command() {
        let dir = scratch();
        let path = dir.join("local").join("t.json");
        Trust::at(path.clone()).allow("nc %h %p").unwrap();
        let mut reloaded = Trust::at(path);
        assert!(reloaded.contains("nc %h %p"));
        assert!(!reloaded.contains("nc %h %p "));
        assert!(!reloaded.contains("nc %h  %p"));
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn a_failed_save_allows_nothing() {
        let dir = scratch();
        // A directory where the file should be: the folder exists, the write fails.
        let path = dir.join("t.json");
        std::fs::create_dir_all(&path).unwrap();
        let mut trust = Trust::at(path);
        assert!(trust.allow("nc %h %p").is_err());
        assert!(!trust.contains("nc %h %p"));
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn the_device_list_stays_out_of_sync_and_backups() {
        // Sync and the backup blob collect the config dir's top-level *.json and plugin-data/.
        let path = Trust::device().path.clone();
        let parent = path.parent().unwrap();
        assert_ne!(parent, crate::storage::config::config_dir_peek());
        assert_eq!(parent.file_name().unwrap(), "local");
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn the_stream_is_the_programs_stdin_and_stdout() {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        let banner: &[u8] = b"SSH-2.0-test\r\n";
        let mut stream = start("cat", "h", 22, None).unwrap();
        stream.write_all(banner).await.unwrap();
        let mut buf = vec![0u8; banner.len()];
        stream.read_exact(&mut buf).await.unwrap();
        assert_eq!(buf, banner);
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn a_command_that_quits_early_says_why_and_is_not_retried() {
        use tokio::io::AsyncReadExt;
        let mut stream = start("sh -c 'echo no route to bastion >&2'", "h", 22, None).unwrap();
        let mut buf = [0u8; 8];
        let err = stream.read(&mut buf).await.unwrap_err();
        assert_eq!(err.kind(), io::ErrorKind::Other);
        assert!(!crate::proxy::is_transient_io_kind(err.kind()));
        assert!(err.to_string().contains("no route to bastion"), "{err}");
    }
}
