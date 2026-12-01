//! `ProxyCommand`: the first hop is a local program whose stdin and stdout
//! carry the SSH stream, as in OpenSSH (`ssh -W %h:%p bastion`,
//! `cloudflared access ssh --hostname %h`, …).
//!
//! A host's command reaches this device through sync, a team vault, an import or
//! the MCP server, so it only runs once the user allowed that exact command here.
//! The allow list lives in this device's config dir, below `local/`, which
//! neither sync, the backup blob nor an account switch touches.

use super::ProxyError;
use crate::error::{AppError, ErrorCode};
use std::collections::{HashMap, VecDeque};
use std::fmt;
use std::io;
use std::path::PathBuf;
use std::pin::Pin;
use std::process::Stdio;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, LazyLock, Mutex};
use std::task::{Context, Poll};
use tokio::io::{AsyncRead, AsyncReadExt, AsyncWrite, ReadBuf};
use tokio::process::{Child, ChildStderr, ChildStdin, ChildStdout};

const STDERR_TAIL_LINES: usize = 5;
const STDERR_LINE_MAX: usize = 512;
const STDERR_GRACE: std::time::Duration = std::time::Duration::from_millis(200);

type StderrTail = Arc<Mutex<VecDeque<String>>>;
type Drain = Pin<Box<dyn std::future::Future<Output = ()> + Send + Sync>>;

/// Why a proxy command could not be prepared or started.
#[derive(Debug)]
pub enum CommandFailure {
    Unsupported,
    Empty,
    Hidden,
    Token(String),
    NoUser,
    Name(String),
    Start(String),
}

impl fmt::Display for CommandFailure {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Unsupported => f.write_str("proxy commands are not available on this device"),
            Self::Empty => f.write_str("the proxy command is empty"),
            Self::Hidden => {
                f.write_str("the proxy command contains control or invisible characters")
            }
            Self::Token(t) => write!(f, "the token %{t} is not supported in a proxy command"),
            Self::NoUser => f.write_str("the proxy command uses %r but the host has no user"),
            Self::Name(n) => write!(f, "the name {n:?} can't be passed to a proxy command"),
            Self::Start(e) => write!(f, "could not start the proxy command: {e}"),
        }
    }
}

impl CommandFailure {
    pub(crate) fn code(&self) -> ErrorCode {
        match self {
            Self::Unsupported => ErrorCode::ProxyCommandUnsupported,
            Self::Empty => ErrorCode::ProxyCommandEmpty,
            Self::Hidden => ErrorCode::ProxyCommandHiddenCharacters,
            Self::Token(_) => ErrorCode::ProxyCommandToken,
            Self::NoUser => ErrorCode::ProxyCommandNoUser,
            Self::Name(_) => ErrorCode::ProxyCommandName,
            Self::Start(_) => ErrorCode::ProxyCommandStartFailed,
        }
    }

    pub(crate) fn params(&self) -> Vec<(&'static str, String)> {
        match self {
            Self::Token(t) => vec![("token", t.clone())],
            Self::Name(n) => vec![("name", n.clone())],
            Self::Start(e) => vec![("error", e.clone())],
            _ => Vec::new(),
        }
    }
}

impl From<CommandFailure> for ProxyError {
    fn from(e: CommandFailure) -> Self {
        ProxyError::Command(e)
    }
}

// ─── Running programs ────────────────────────────────────────────────────────

/// Every program a live stream runs, so the app can end them all when it quits.
static RUNNING: LazyLock<Mutex<HashMap<u64, Child>>> = LazyLock::new(Default::default);
static NEXT_ID: AtomicU64 = AtomicU64::new(0);

fn running() -> std::sync::MutexGuard<'static, HashMap<u64, Child>> {
    RUNNING.lock().unwrap_or_else(|e| e.into_inner())
}

/// Removes the program from [`RUNNING`] when its stream goes; `kill_on_drop` ends it.
struct Running(u64);

impl Running {
    fn register(child: Child) -> Self {
        let id = NEXT_ID.fetch_add(1, Ordering::Relaxed);
        running().insert(id, child);
        Self(id)
    }
}

impl Drop for Running {
    fn drop(&mut self) {
        let child = running().remove(&self.0);
        drop(child);
    }
}

/// Ends every proxy command still running. Called once the app is exiting.
pub fn kill_all() {
    let children: Vec<Child> = running().drain().map(|(_, c)| c).collect();
    drop(children);
}

/// The program's pipes; the program is killed when the stream is dropped.
pub struct CommandStream {
    _running: Running,
    stdin: ChildStdin,
    stdout: ChildStdout,
    stderr: StderrTail,
    stderr_done: Option<tokio::sync::oneshot::Receiver<()>>,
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
                // Its stderr may still be on the way when the program quits.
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

/// Coded so neither the connect nor the reconnect loop starts the program again.
fn quit_early(stderr: &StderrTail) -> io::Error {
    let tail = stderr
        .lock()
        .map(|t| t.iter().cloned().collect::<Vec<_>>().join(" / "))
        .unwrap_or_default();
    let message = if tail.is_empty() {
        "the proxy command ended before the server answered".to_string()
    } else {
        format!("the proxy command ended before the server answered: {tail}")
    };
    let err = AppError::coded(ErrorCode::ProxyCommandQuitEarly, message);
    io::Error::other(err.with_param("output", tail))
}

fn keep_line(tail: &StderrTail, line: &mut Vec<u8>) {
    let text = String::from_utf8_lossy(line).trim_end().to_string();
    line.clear();
    if text.is_empty() {
        return;
    }
    log::debug!("proxy command: {text}");
    if let Ok(mut t) = tail.lock() {
        if t.len() == STDERR_TAIL_LINES {
            t.pop_front();
        }
        t.push_back(text);
    }
}

async fn read_stderr(mut stderr: ChildStderr, tail: StderrTail) {
    let mut buf = [0u8; 1024];
    let mut line = Vec::new();
    while let Ok(n @ 1..) = stderr.read(&mut buf).await {
        for &b in &buf[..n] {
            if b == b'\n' {
                keep_line(&tail, &mut line);
            } else if line.len() < STDERR_LINE_MAX {
                line.push(b);
            }
        }
    }
    keep_line(&tail, &mut line);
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
fn check_command(command: &str) -> Result<(), CommandFailure> {
    if command.trim().is_empty() {
        return Err(CommandFailure::Empty);
    }
    // A tab is harmless to both shells and common in imported configs.
    if command
        .chars()
        .any(|c| (c.is_control() && c != '\t') || is_deceptive(c))
    {
        return Err(CommandFailure::Hidden);
    }
    Ok(())
}

/// A host or user name lands in a command line the user approved without seeing
/// it: no shell syntax, no option (`-oProxyCommand=…`), no glob.
fn check_name(value: &str) -> Result<(), CommandFailure> {
    let plain = |s: &str| {
        !s.is_empty()
            && s.chars()
                .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '_' | ':'))
    };
    let ok = !value.starts_with('-')
        && match value.strip_prefix('[').and_then(|v| v.strip_suffix(']')) {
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
        Err(CommandFailure::Name(value.to_string()))
    }
}

/// Fills in OpenSSH's tokens: `%h` and `%n` (the host), `%p` (the port), `%r`
/// (the user the hop signs in as), `%%`.
pub(crate) fn expand(
    template: &str,
    host: &str,
    port: u16,
    user: Option<&str>,
) -> Result<String, CommandFailure> {
    check_command(template)?;
    check_name(host)?;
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
                let user = user.unwrap_or_default();
                if user.is_empty() {
                    return Err(CommandFailure::NoUser);
                }
                check_name(user)?;
                out.push_str(user);
            }
            Some('%') => out.push('%'),
            Some(other) => return Err(CommandFailure::Token(other.to_string())),
            None => return Err(CommandFailure::Token(String::new())),
        }
    }
    Ok(out)
}

/// Starts the host's command through the system shell, like OpenSSH does, once
/// this device allowed it.
pub(crate) fn spawn(
    template: &str,
    host: &str,
    port: u16,
    user: Option<&str>,
) -> Result<CommandStream, ProxyError> {
    spawn_trusted_by(&device_trust(), template, host, port, user)
}

fn spawn_trusted_by(
    trust: &Trust,
    template: &str,
    host: &str,
    port: u16,
    user: Option<&str>,
) -> Result<CommandStream, ProxyError> {
    // Before the approval check: an "Allow" button that can't help is no use.
    if !SUPPORTED {
        return Err(CommandFailure::Unsupported.into());
    }
    check_command(template)?;
    if !trust.contains(template) {
        return Err(ProxyError::CommandNotTrusted {
            command: template.to_string(),
        });
    }
    Ok(start(template, host, port, user)?)
}

fn start(
    template: &str,
    host: &str,
    port: u16,
    user: Option<&str>,
) -> Result<CommandStream, CommandFailure> {
    let line = expand(template, host, port, user)?;
    let mut cmd = shell(&line);
    cmd.stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);
    let mut child = match cmd.spawn() {
        Ok(child) => child,
        Err(e) => return Err(CommandFailure::Start(e.to_string())),
    };
    let (Some(stdin), Some(stdout)) = (child.stdin.take(), child.stdout.take()) else {
        return Err(CommandFailure::Start("no pipes".into()));
    };
    let tail: StderrTail = Arc::default();
    let (done_tx, done_rx) = tokio::sync::oneshot::channel();
    if let Some(stderr) = child.stderr.take() {
        let tail = Arc::clone(&tail);
        tokio::spawn(async move {
            read_stderr(stderr, tail).await;
            let _ = done_tx.send(());
        });
    }
    Ok(CommandStream {
        _running: Running::register(child),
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
    // cmd.exe parses its own command line, so the line goes in unquoted.
    cmd.args(["/d", "/s", "/c"])
        .raw_arg(format!("\"{line}\""))
        .creation_flags(CREATE_NO_WINDOW);
    cmd.into()
}

#[cfg(any(target_os = "android", target_os = "ios"))]
fn shell(line: &str) -> tokio::process::Command {
    tokio::process::Command::new(line)
}

// ─── Approval on this device ─────────────────────────────────────────────────

/// The commands this device allowed, read from disk on every use so a revoke or
/// a deleted file takes effect at once.
struct Trust {
    path: PathBuf,
}

static DEVICE_TRUST: LazyLock<Mutex<Trust>> = LazyLock::new(|| {
    Mutex::new(Trust {
        path: crate::storage::config::config_dir_peek()
            .join("local")
            .join("proxy_command_trust.json"),
    })
});

fn device_trust() -> std::sync::MutexGuard<'static, Trust> {
    DEVICE_TRUST.lock().unwrap_or_else(|e| e.into_inner())
}

impl Trust {
    fn list(&self) -> Vec<String> {
        std::fs::read_to_string(&self.path)
            .ok()
            .and_then(|text| serde_json::from_str(&text).ok())
            .unwrap_or_default()
    }

    fn contains(&self, command: &str) -> bool {
        self.list().iter().any(|c| c == command)
    }

    fn save(&self, commands: &[String]) -> Result<(), String> {
        if let Some(dir) = self.path.parent() {
            std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
        }
        let text = serde_json::to_string_pretty(commands).map_err(|e| e.to_string())?;
        crate::storage::secrets::write_atomic(&self.path, text.as_bytes()).map_err(String::from)
    }

    fn allow(&self, command: &str) -> Result<(), String> {
        check_command(command).map_err(|e| e.to_string())?;
        let mut commands = self.list();
        if commands.iter().any(|c| c == command) {
            return Ok(());
        }
        commands.push(command.to_string());
        self.save(&commands)
    }

    fn revoke(&self, command: &str) -> Result<(), String> {
        let mut commands = self.list();
        let before = commands.len();
        commands.retain(|c| c != command);
        if commands.len() == before {
            return Ok(());
        }
        self.save(&commands)
    }
}

/// Allows `command` on this device. Only an "Allow" button calls this, with the
/// command the refusal named; no MCP tool or synced setting reaches it.
#[tauri::command]
pub fn proxy_command_trust(command: String) -> Result<(), String> {
    device_trust().allow(&command)
}

#[tauri::command]
pub fn proxy_command_trusted() -> Vec<String> {
    device_trust().list()
}

#[tauri::command]
pub fn proxy_command_revoke(command: String) -> Result<(), String> {
    device_trust().revoke(&command)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::error::Classify;

    #[allow(clippy::disallowed_methods)]
    fn scratch() -> PathBuf {
        std::env::temp_dir().join(format!("voltius-trust-{}", uuid::Uuid::new_v4()))
    }

    fn trust_at(path: PathBuf) -> Trust {
        Trust { path }
    }

    #[cfg(unix)]
    fn output_of(err: &io::Error) -> String {
        let params = err.error_params();
        let found = params.into_iter().find(|(k, _)| *k == "output");
        found.map(|(_, v)| v).unwrap_or_default()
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
        assert!(matches!(
            expand("ssh -l %u %h", "h", 22, Some("u")),
            Err(CommandFailure::Token(t)) if t == "u"
        ));
        assert!(matches!(
            expand("nc %h 22 %", "h", 22, None),
            Err(CommandFailure::Token(t)) if t.is_empty()
        ));
        assert!(matches!(
            expand("ssh %r@%h", "h", 22, None),
            Err(CommandFailure::NoUser)
        ));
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
                    Err(CommandFailure::Name(_))
                ),
                "host {host:?} was accepted"
            );
        }
        for user in ["-oX", "u;id", "u x"] {
            assert!(
                matches!(
                    expand("ssh %r@%h", "h", 22, Some(user)),
                    Err(CommandFailure::Name(_))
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
            assert!(check_command(command).is_err(), "{command:?}");
            assert!(
                trust_at(scratch().join("t.json")).allow(command).is_err(),
                "{command:?}"
            );
        }
    }

    #[test]
    fn every_failure_is_coded() {
        let failures = [
            CommandFailure::Unsupported,
            CommandFailure::Empty,
            CommandFailure::Hidden,
            CommandFailure::Token("u".into()),
            CommandFailure::NoUser,
            CommandFailure::Name("-x".into()),
            CommandFailure::Start("denied".into()),
        ];
        for failure in failures {
            let err = ProxyError::from(failure);
            assert!(err.error_code().is_some(), "{err}");
        }
    }

    #[test]
    fn an_unapproved_command_never_starts() {
        let marker = format!("echo voltius-{}", uuid::Uuid::new_v4());
        let trust = trust_at(scratch().join("t.json"));
        assert!(matches!(
            spawn_trusted_by(&trust, &marker, "h", 22, None),
            Err(ProxyError::CommandNotTrusted { command }) if command == marker
        ));
    }

    #[test]
    fn approval_is_saved_and_per_exact_command() {
        let dir = scratch();
        let path = dir.join("local").join("t.json");
        trust_at(path.clone()).allow("nc %h %p").unwrap();
        let reloaded = trust_at(path);
        assert!(reloaded.contains("nc %h %p"));
        assert!(!reloaded.contains("nc %h %p "));
        assert!(!reloaded.contains("nc %h  %p"));
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn a_revoked_or_deleted_approval_stops_at_once_and_stays_gone() {
        let dir = scratch();
        let path = dir.join("t.json");
        let trust = trust_at(path.clone());
        trust.allow("nc %h %p").unwrap();
        trust.allow("ssh -W %h:%p b").unwrap();
        trust.revoke("nc %h %p").unwrap();
        assert!(!trust.contains("nc %h %p"));
        assert_eq!(trust.list(), vec!["ssh -W %h:%p b".to_string()]);

        std::fs::remove_file(&path).unwrap();
        assert!(!trust.contains("ssh -W %h:%p b"));
        trust.allow("cat").unwrap();
        assert_eq!(trust.list(), vec!["cat".to_string()]);
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn a_failed_save_allows_nothing() {
        let dir = scratch();
        let path = dir.join("t.json");
        std::fs::create_dir_all(&path).unwrap();
        let trust = trust_at(path);
        assert!(trust.allow("nc %h %p").is_err());
        assert!(!trust.contains("nc %h %p"));
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn the_device_list_stays_out_of_sync_and_backups() {
        let path = device_trust().path.clone();
        let parent = path.parent().unwrap();
        assert_ne!(parent, crate::storage::config::config_dir_peek());
        assert_eq!(parent.file_name().unwrap(), "local");
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn the_stream_is_the_programs_stdin_and_stdout() {
        use tokio::io::AsyncWriteExt;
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
        let mut stream = start("sh -c 'echo no route to bastion >&2'", "h", 22, None).unwrap();
        let mut buf = [0u8; 8];
        let err = stream.read(&mut buf).await.unwrap_err();
        assert!(!crate::proxy::is_transient_io_kind(err.kind()));
        assert!(err.to_string().contains("no route to bastion"), "{err}");
        assert_eq!(err.error_code(), Some(ErrorCode::ProxyCommandQuitEarly));
        assert!(output_of(&err).contains("no route to bastion"));
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn a_long_stderr_line_is_cut() {
        let mut stream = start(
            "sh -c 'head -c 100000 /dev/zero | tr \"\\0\" x >&2'",
            "h",
            22,
            None,
        )
        .unwrap();
        let mut buf = [0u8; 8];
        let err = stream.read(&mut buf).await.unwrap_err();
        let output = output_of(&err);
        assert!(output.starts_with("xxx"), "{output}");
        assert!(output.len() <= STDERR_LINE_MAX, "{}", output.len());
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn a_running_program_is_tracked_until_its_stream_goes() {
        let stream = start("cat", "h", 22, None).unwrap();
        let id = stream._running.0;
        assert!(running().contains_key(&id));
        drop(stream);
        assert!(!running().contains_key(&id));
    }
}
