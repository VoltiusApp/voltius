//! Running one-shot commands over an SSH session: quoting, starting the
//! command, and collecting its stdout, stderr and exit status.

use russh::client::{Handle, Msg};
use russh::{Channel, ChannelMsg, ChannelReadHalf};
use std::future::Future;
use std::time::Duration;
use tokio::io::{AsyncReadExt, AsyncWrite, AsyncWriteExt};
use tokio_util::sync::CancellationToken;

const STDERR_KEEP: usize = 16 * 1024;

pub type OnData<'a> = dyn FnMut(&[u8]) + Send + 'a;

/// Single-quote a string for a POSIX shell.
pub fn shell_quote(s: &str) -> String {
    format!("'{}'", s.replace('\'', r"'\''"))
}

/// `sh -c '<script>' x <arg…>`: dynamic values reach the fixed script as `$1…`,
/// quoted exactly once, so the script never has to escape user data.
pub fn sh_c(script: &str, args: &[&str]) -> String {
    let mut cmd = format!("sh -c {} x", shell_quote(script));
    for a in args {
        cmd.push(' ');
        cmd.push_str(&shell_quote(a));
    }
    cmd
}

/// The prefix that runs a host command line inside `container` on `engine`, stdin attached.
pub fn docker_exec(engine: Option<crate::docker::engine::Engine>, container: &str) -> String {
    crate::docker::engine::engine_prefix(engine, &format!("exec -i {}", shell_quote(container)))
}

/// The prefix that runs a Proxmox host command line inside LXC `vmid`.
pub fn pct_exec(vmid: u32) -> String {
    format!("pct exec {vmid} --")
}

/// `argv`, a host command line, run where `inside` puts it: behind a prefix such as
/// `docker exec -i <id>` or `pct exec <vmid> --`, or on the host itself.
pub fn run_in(inside: Option<&str>, argv: &str) -> String {
    match inside {
        Some(prefix) => format!("{prefix} {argv}"),
        None => argv.to_string(),
    }
}

/// `cmd`, written in the session's dialect, run where `inside` puts it; a container runs it through its `sh`.
pub fn wrap(inside: Option<&str>, cmd: &str) -> String {
    match inside {
        Some(_) => run_in(inside, &format!("sh -c {}", shell_quote(cmd))),
        None => cmd.to_string(),
    }
}

/// The prefix `inner` run behind `outer`. `inner` may hold shell syntax, which `outer`'s shell expands.
pub fn nest(outer: Option<&str>, inner: String) -> String {
    match outer {
        Some(_) => run_in(outer, &sh_c(&format!("{inner} \"$@\""), &[])),
        None => inner,
    }
}

const CHANNEL_REFUSED: &str = "The SSH server refused another channel";

/// Whether `open_exec` failed because the server turned the channel down (MaxSessions).
pub fn channel_refused(e: &str) -> bool {
    e.starts_with(CHANNEL_REFUSED)
}

pub(crate) fn channel_error(e: russh::Error) -> String {
    match e {
        russh::Error::ChannelOpenFailure(why) => format!("{CHANNEL_REFUSED} ({why:?})"),
        e => format!("Channel error: {e}"),
    }
}

/// Paces a poller whose channel opens fail: after each miss it skips twice as many ticks (up to
/// 15), and it logs once per run of misses rather than every tick.
#[derive(Default)]
pub struct OpenBackoff {
    misses: u32,
    skip: u32,
}

impl OpenBackoff {
    pub fn ready(&mut self) -> bool {
        if self.skip == 0 {
            return true;
        }
        self.skip -= 1;
        false
    }

    pub fn opened(&mut self) {
        self.misses = 0;
    }

    pub fn missed(&mut self, what: &str, error: &dyn std::fmt::Display) {
        if self.misses == 0 {
            log::warn!("{what}: no channel ({error}), backing off");
        }
        self.misses += 1;
        self.skip = (1 << self.misses.min(4)) - 1;
    }
}

/// Open a session channel on `handle` and start `cmd` on it.
pub async fn open_exec<H: russh::client::Handler>(
    handle: &Handle<H>,
    cmd: &str,
) -> Result<Channel<Msg>, String> {
    let channel = handle.channel_open_session().await.map_err(channel_error)?;
    channel
        .exec(true, cmd)
        .await
        .map_err(|e| format!("Exec error: {e}"))?;
    Ok(channel)
}

/// Stdout of an exec'd `channel` until it ends or `limit` passes, and whether it ended in time.
pub async fn collect_stdout(channel: Channel<Msg>, limit: Duration) -> (Vec<u8>, bool) {
    let mut stream = channel.into_stream();
    let mut out = Vec::new();
    let completed = tokio::time::timeout(limit, async {
        let mut buf = [0u8; 16384];
        loop {
            match stream.read(&mut buf).await {
                Ok(0) | Err(_) => break,
                Ok(n) => out.extend_from_slice(&buf[..n]),
            }
        }
    })
    .await
    .is_ok();
    (out, completed)
}

/// What `cmd` printed on stdout before it ended or `limit` passed. Its exit status is ignored.
pub async fn stdout_within<H: russh::client::Handler>(
    handle: &Handle<H>,
    cmd: &str,
    limit: Duration,
) -> Result<String, String> {
    let (out, _) = collect_stdout(open_exec(handle, cmd).await?, limit).await;
    Ok(String::from_utf8_lossy(&out).into_owned())
}

/// What a finished command printed and how it exited.
pub struct Captured {
    pub stdout: Vec<u8>,
    pub stderr: String,
    pub code: Option<i32>,
}

impl Captured {
    pub fn stdout_text(&self) -> String {
        String::from_utf8_lossy(&self.stdout).into_owned()
    }
}

/// Run `cmd` on `handle` to completion, capturing its output and exit status.
pub async fn run_captured<H: russh::client::Handler>(
    handle: &Handle<H>,
    cmd: &str,
) -> Result<Captured, String> {
    run_captured_with_stdin(handle, cmd, None).await
}

pub async fn run_captured_with_stdin<H: russh::client::Handler>(
    handle: &Handle<H>,
    cmd: &str,
    stdin: Option<&[u8]>,
) -> Result<Captured, String> {
    let mut channel = open_exec(handle, cmd).await?;
    if let Some(input) = stdin {
        channel
            .data(input)
            .await
            .map_err(|e| format!("Write error: {e}"))?;
        channel
            .eof()
            .await
            .map_err(|e| format!("Write error: {e}"))?;
    }
    let mut stdout = Vec::new();
    let (code, err) = drain_channel(&mut channel, &mut stdout, None, None).await?;
    Ok(Captured {
        stdout,
        stderr: String::from_utf8_lossy(&err).into_owned(),
        code,
    })
}

pub trait MsgSource: Send {
    fn wait(&mut self) -> impl Future<Output = Option<ChannelMsg>> + Send;
}

impl MsgSource for Channel<Msg> {
    fn wait(&mut self) -> impl Future<Output = Option<ChannelMsg>> + Send {
        Channel::wait(self)
    }
}

impl MsgSource for ChannelReadHalf {
    fn wait(&mut self) -> impl Future<Output = Option<ChannelMsg>> + Send {
        ChannelReadHalf::wait(self)
    }
}

/// Drain a russh channel until it ends: stdout goes to `out`, stderr is
/// collected, and the exit status is returned alongside it — turning that into
/// an error message is the caller's business, because each caller words it
/// differently. `on_data` sees every stdout chunk after it is written. With
/// `token` set, a cancellation aborts the drain, even during a silent wait.
///
/// The status is `None` when the channel ended without one, which every caller
/// must treat as a failure: reporting a missing status as exit 0 is how a
/// deleted path used to look like a successful command.
///
/// `Eof` is never a stopping point — the exit status follows it — and `Close`
/// only stops the drain once the status has actually arrived, because russh can
/// deliver the two in either order.
pub async fn drain_channel<C: MsgSource, W: AsyncWrite + Unpin>(
    channel: &mut C,
    out: &mut W,
    mut on_data: Option<&mut OnData<'_>>,
    token: Option<&CancellationToken>,
) -> Result<(Option<i32>, Vec<u8>), String> {
    let mut err = Vec::new();
    let code = drain_pipes(
        channel,
        out,
        &mut |pipe, data| match pipe {
            Pipe::Stdout => {
                if let Some(f) = on_data.as_mut() {
                    f(data);
                }
            }
            Pipe::Stderr => {
                err.extend_from_slice(data);
                let excess = err.len().saturating_sub(STDERR_KEEP);
                err.drain(..excess);
            }
        },
        token,
    )
    .await?;
    Ok((code, err))
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Pipe {
    Stdout,
    Stderr,
}

/// [`drain_channel`] with stderr handed to `on_chunk` as it arrives instead of collected.
pub async fn drain_pipes<C: MsgSource, W: AsyncWrite + Unpin>(
    channel: &mut C,
    out: &mut W,
    on_chunk: &mut (dyn FnMut(Pipe, &[u8]) + Send),
    token: Option<&CancellationToken>,
) -> Result<Option<i32>, String> {
    let mut code = None;
    loop {
        let msg = match token {
            Some(t) => tokio::select! {
                biased;
                _ = t.cancelled() => return Err(crate::sftp::TRANSFER_CANCELLED.into()),
                m = channel.wait() => m,
            },
            None => channel.wait().await,
        };
        match msg {
            Some(ChannelMsg::Data { data }) => {
                let write = out.write_all(&data);
                match token {
                    Some(t) => tokio::select! {
                        biased;
                        _ = t.cancelled() => return Err(crate::sftp::TRANSFER_CANCELLED.into()),
                        r = write => r,
                    },
                    None => write.await,
                }
                .map_err(|e| format!("Write error: {e}"))?;
                on_chunk(Pipe::Stdout, &data);
            }
            Some(ChannelMsg::ExtendedData { data, .. }) => on_chunk(Pipe::Stderr, &data),
            Some(ChannelMsg::ExitStatus { exit_status }) => code = Some(exit_status as i32),
            Some(ChannelMsg::Close) if code.is_some() => break,
            None => break,
            _ => {}
        }
    }
    Ok(code)
}

const STDIN_CHUNK: usize = 64 * 1024;

/// Runs `cmd`, feeding it `stdin` (`on_sent` sees each chunk's size) and its output to
/// `on_chunk`. A cancel stops the command with TERM and closes the channel.
pub async fn run_cancellable<H: russh::client::Handler>(
    handle: &Handle<H>,
    cmd: &str,
    stdin: &[u8],
    on_sent: &mut (dyn FnMut(usize) + Send),
    on_chunk: &mut (dyn FnMut(Pipe, &[u8]) + Send),
    token: &CancellationToken,
) -> Result<Option<i32>, String> {
    let mut channel = open_exec(handle, cmd).await?;
    let ran = async {
        for chunk in stdin.chunks(STDIN_CHUNK) {
            tokio::select! {
                biased;
                _ = token.cancelled() => return Err(crate::sftp::TRANSFER_CANCELLED.to_string()),
                r = channel.data(chunk) => r.map_err(|e| format!("Write error: {e}"))?,
            }
            on_sent(chunk.len());
        }
        let _ = channel.eof().await;
        drain_pipes(&mut channel, &mut tokio::io::sink(), on_chunk, Some(token)).await
    }
    .await;
    if ran.is_err() {
        let _ = channel.signal(russh::Sig::TERM).await;
    }
    let _ = channel.close().await;
    ran
}

/// The error a non-zero — or missing — exit status deserves, or `Ok` when the
/// command succeeded. `stderr` is used when it says anything.
pub fn exit_error(label: &str, code: Option<i32>, stderr: &str) -> Result<(), String> {
    match code {
        Some(0) => Ok(()),
        _ => Err(format!("{label}: {}", exit_detail(code, stderr))),
    }
}

fn exit_detail(code: Option<i32>, stderr: &str) -> String {
    let stderr = stderr.trim();
    if !stderr.is_empty() {
        return stderr.to_string();
    }
    match code {
        Some(c) => format!("exit {c}"),
        None => "no exit status".to_string(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_failing_poller_backs_off_doubling_and_resumes_on_success() {
        let mut backoff = OpenBackoff::default();
        let mut run = |misses: usize| {
            let mut skipped = Vec::new();
            for _ in 0..misses {
                assert!(backoff.ready());
                backoff.missed("probe", &"refused");
                let mut n = 0;
                while !backoff.ready() {
                    n += 1;
                }
                skipped.push(n);
            }
            skipped
        };
        assert_eq!(run(6), vec![1, 3, 7, 15, 15, 15]);
        backoff.opened();
        backoff.missed("probe", &"refused");
        assert!(
            !backoff.ready(),
            "a new run starts over at one skipped tick"
        );
        assert!(backoff.ready());
    }

    #[test]
    fn only_exit_zero_is_a_success() {
        assert_eq!(exit_error("delete failed", Some(0), ""), Ok(()));
        assert_eq!(
            exit_error("delete failed", Some(1), ""),
            Err("delete failed: exit 1".to_string())
        );
    }

    #[test]
    fn a_missing_exit_status_is_a_failure_not_a_success() {
        assert_eq!(
            exit_error("stat failed", None, ""),
            Err("stat failed: no exit status".to_string())
        );
    }

    #[test]
    fn stderr_wins_over_the_bare_exit_code() {
        assert_eq!(
            exit_error("read failed", Some(2), "  No such file\n"),
            Err("read failed: No such file".to_string())
        );
        assert_eq!(
            exit_error("read failed", None, "container is not running\n"),
            Err("read failed: container is not running".to_string())
        );
    }

    #[test]
    fn container_commands_run_inside_sh() {
        assert_eq!(wrap(None, "tar -xzf - -O"), "tar -xzf - -O");
        // The container prefix carries the docker/podman shim (docker::engine).
        let inside = wrap(Some(&docker_exec(None, "ab c")), "tar -xzf - -O");
        assert!(
            inside.ends_with(r#"docker "$@"' sh exec -i 'ab c' sh -c 'tar -xzf - -O'"#),
            "{inside}"
        );
        assert_eq!(
            wrap(Some("pct exec 7 --"), "tar -xzf - -O"),
            "pct exec 7 -- sh -c 'tar -xzf - -O'"
        );
    }

    #[test]
    fn a_nested_prefix_expands_inside_the_outer_one() {
        assert_eq!(nest(None, docker_exec(None, "c")), docker_exec(None, "c"));
        let nested = nest(Some("pct exec 7 --"), "x \"$(id -u)\"".into());
        assert_eq!(nested, r#"pct exec 7 -- sh -c 'x "$(id -u)" "$@"' x"#);
        assert_eq!(
            run_in(Some(&nested), "ls -l"),
            r#"pct exec 7 -- sh -c 'x "$(id -u)" "$@"' x ls -l"#
        );
    }

    #[cfg(unix)]
    #[test]
    fn a_nested_prefix_passes_every_argument_through() {
        let nested = nest(Some("env"), "printf '[%s]'".into());
        let cmd = run_in(Some(&nested), &sh_c("printf '%s' \"$1\"", &["a b'c"]));
        let out = std::process::Command::new("sh")
            .arg("-c")
            .arg(&cmd)
            .output()
            .unwrap();
        assert_eq!(
            String::from_utf8_lossy(&out.stdout),
            "[sh][-c][printf '%s' \"$1\"][x][a b'c]"
        );
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn a_channel_the_server_turns_down_reads_as_refused() {
        use crate::ssh::test_proc_server::{proc_server, ProcOptions};
        let refusing = ProcOptions {
            refuse_channels: 1,
            ..Default::default()
        };
        let (handle, _) = proc_server(refusing).await;
        let e = open_exec(&handle, "true").await.unwrap_err();
        assert!(channel_refused(&e), "{e}");
        assert!(open_exec(&handle, "true").await.is_ok());
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn a_command_runs_behind_a_nested_prefix_over_ssh() {
        use crate::ssh::test_proc_server::{proc_server, ProcOptions};
        let (handle, _) = proc_server(ProcOptions::default()).await;
        let inside = nest(Some("env OUTER=1"), "env INNER=2".into());
        let cmd = wrap(Some(&inside), "echo \"$OUTER$INNER\"");
        let out = stdout_within(&handle, &cmd, Duration::from_secs(5)).await;
        assert_eq!(out, Ok("12\n".to_string()));
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn run_cancellable_feeds_stdin_in_chunks() {
        use crate::ssh::test_proc_server::{proc_server, ProcOptions};
        let (handle, _) = proc_server(ProcOptions::default()).await;
        let input = vec![b'x'; 3 * STDIN_CHUNK + 5];
        let (mut sent, mut out) = (Vec::new(), Vec::new());
        let code = run_cancellable(
            &handle,
            "wc -c",
            &input,
            &mut |n| sent.push(n),
            &mut |pipe, data| {
                if pipe == Pipe::Stdout {
                    out.extend_from_slice(data);
                }
            },
            &CancellationToken::new(),
        )
        .await;
        assert_eq!(code, Ok(Some(0)));
        assert_eq!(sent, [STDIN_CHUNK, STDIN_CHUNK, STDIN_CHUNK, 5]);
        assert_eq!(
            String::from_utf8_lossy(&out).trim(),
            input.len().to_string()
        );
    }

    #[test]
    fn sh_c_passes_every_value_as_one_quoted_argument() {
        assert_eq!(
            sh_c("chmod \"$1\" -- \"$2\"", &["u+x", "/tmp/it's here"]),
            r#"sh -c 'chmod "$1" -- "$2"' x 'u+x' '/tmp/it'\''s here'"#
        );
    }
}
