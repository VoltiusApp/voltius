use russh::ChannelMsg;
use tauri::{AppHandle, Emitter};
use tokio::io::AsyncWriteExt;
use tokio::sync::mpsc;

use crate::shell_integration::container_shell;
use crate::ssh::client::{persistent_session_state, SessionInput, SshClient};
use crate::ssh::control_mode::{Action, ControlSession};
use crate::ssh::exec::{pct_exec, run_in, shell_quote};
use crate::ssh::session::SessionManager;
use crate::terminal_output::{emit_closed, emit_output};

/// Channels the frontend drives a session's channel with.
pub struct ChannelIo {
    pub input_tx: mpsc::Sender<SessionInput>,
    pub shutdown_tx: mpsc::Sender<()>,
}

/// A finished command reports exit-status/exit-signal, possibly after EOF but always
/// before CLOSE; a dropped link never reports one.
#[derive(Default)]
struct CloseWatch {
    remote_exit: bool,
    clean_exit: bool,
}

impl CloseWatch {
    fn observe(&mut self, msg: Option<&ChannelMsg>) -> Option<bool> {
        match msg {
            Some(ChannelMsg::Close) | None => Some(self.remote_exit),
            Some(msg @ (ChannelMsg::ExitStatus { .. } | ChannelMsg::ExitSignal { .. })) => {
                self.remote_exit = true;
                self.clean_exit = matches!(msg, ChannelMsg::ExitStatus { exit_status: 0 });
                None
            }
            _ => None,
        }
    }
}

/// Spawn the I/O loop for an opened channel: forward input and resizes, stream the
/// channel's output to the session's terminal, and close that stream when the far
/// side ends it, carrying whether the session is over for good.
pub fn spawn_channel_io(
    app: AppHandle,
    session_id: &str,
    channel: russh::Channel<russh::client::Msg>,
) -> ChannelIo {
    let (read_half, write_half) = channel.split();
    spawn_channel_io_split(
        app,
        session_id,
        read_half,
        write_half,
        ControlSession::raw(),
        None,
    )
}

enum Write {
    Data(Vec<u8>),
    Resize(u32, u32),
    Close,
}

/// `spawn_channel_io` for callers that already split the channel. A clean exit of the
/// `multiplexer` wrapper may be a detach, so it ends the session only once that is gone.
/// A multiplexer that died under the shell is a drop, and the frontend reconnects.
pub fn spawn_channel_io_split(
    app: AppHandle,
    session_id: &str,
    mut read_half: russh::ChannelReadHalf,
    write_half: russh::ChannelWriteHalf<russh::client::Msg>,
    mut session: ControlSession,
    multiplexer: Option<(std::sync::Arc<russh::client::Handle<SshClient>>, String)>,
) -> ChannelIo {
    let (input_tx, mut input_rx) = mpsc::channel::<SessionInput>(256);
    let (shutdown_tx, mut shutdown_rx) = mpsc::channel::<()>(1);
    let (writes_tx, mut writes_rx) = mpsc::unbounded_channel::<Write>();

    let session_id = session_id.to_string();
    let mux_event = format!("ssh-mux-mode-{}", session_id);

    // A raw session prints no marker, and the tab may have run tmux before this reconnect.
    if session.is_raw() {
        let _ = app.emit(&mux_event, MuxMode::fallback(String::new()));
    }

    // Writes wait on russh's session loop, which waits on this read loop while
    // output is paused, so the read loop must never await a write.
    tokio::spawn(async move {
        let mut writer = write_half.make_writer();
        while let Some(write) = writes_rx.recv().await {
            match write {
                Write::Data(data) => {
                    if writer.write_all(&data).await.is_err() {
                        break;
                    }
                }
                Write::Resize(cols, rows) => {
                    let _ = write_half.window_change(cols, rows, 0, 0).await;
                }
                Write::Close => {
                    let _ = write_half.close().await;
                    break;
                }
            }
        }
    });

    tokio::spawn(async move {
        let mut watch = CloseWatch::default();
        let mut paused = false;
        loop {
            tokio::select! {
                // Dropping a split channel leaves it open, and the connection may outlive this tab.
                _ = shutdown_rx.recv() => {
                    let _ = writes_tx.send(Write::Close);
                    break;
                }
                input = input_rx.recv() => {
                    let actions = match input {
                        None => break,
                        Some(SessionInput::Data(data)) => session.on_input(data),
                        Some(SessionInput::Resize(cols, rows)) => session.on_resize(cols, rows),
                        Some(SessionInput::Colors(colors)) => session.on_colors(colors),
                        Some(SessionInput::PauseOutput(p)) => {
                            paused = p;
                            Vec::new()
                        }
                    };
                    apply(actions, &writes_tx, &app, &session_id, &mux_event);
                }
                msg = read_half.wait(), if !paused => {
                    match msg {
                        Some(ChannelMsg::Data { data }) | Some(ChannelMsg::ExtendedData { data, .. }) => {
                            apply(session.on_output(&data), &writes_tx, &app, &session_id, &mux_event);
                        }
                        other => {
                            let Some(remote_exit) = watch.observe(other.as_ref()) else {
                                continue;
                            };
                            let ended = remote_exit
                                && match &multiplexer {
                                    Some((handle, key)) => {
                                        persistent_session_state(handle, key)
                                            .await
                                            .is_some_and(|s| s.ended(watch.clean_exit))
                                    }
                                    None => true,
                                };
                            emit_closed(&app, &session_id, ended);
                            break;
                        }
                    }
                }
            }
        }
    });

    ChannelIo {
        input_tx,
        shutdown_tx,
    }
}

#[derive(Clone, serde::Serialize)]
struct MuxMode {
    control: bool,
    tmux: String,
    fallback: Option<String>,
}

impl MuxMode {
    fn control(tmux: String) -> Self {
        Self {
            control: true,
            tmux,
            fallback: None,
        }
    }

    fn fallback(kind: String) -> Self {
        Self {
            control: false,
            tmux: String::new(),
            fallback: Some(kind),
        }
    }
}

fn apply(
    actions: Vec<Action>,
    writes: &mpsc::UnboundedSender<Write>,
    app: &AppHandle,
    session_id: &str,
    mux_event: &str,
) {
    for action in actions {
        match action {
            Action::Emit(data) => emit_output(app, session_id, &data),
            Action::Send(data) => {
                let _ = writes.send(Write::Data(data));
            }
            Action::WindowChange(cols, rows) => {
                let _ = writes.send(Write::Resize(cols, rows));
            }
            Action::Started { tmux } => {
                let _ = app.emit(mux_event, MuxMode::control(tmux));
            }
            Action::Fallback(kind) => {
                let _ = app.emit(mux_event, MuxMode::fallback(kind));
            }
        }
    }
}

#[derive(Clone, Debug, PartialEq, serde::Deserialize)]
#[serde(
    tag = "kind",
    rename_all = "lowercase",
    rename_all_fields = "camelCase"
)]
pub enum ContainerTarget {
    Lxc {
        vmid: u32,
    },
    /// `lxc_vmid`: the docker daemon runs inside that LXC rather than on the host.
    Docker {
        container_id: String,
        lxc_vmid: Option<u32>,
        #[serde(default)]
        engine: Option<crate::docker::engine::Engine>,
    },
    /// The current kubectl context's pod, reached from the host or from `lxc_vmid`.
    Kubernetes {
        namespace: String,
        pod: String,
        container: String,
        lxc_vmid: Option<u32>,
    },
}

impl ContainerTarget {
    /// Where the tab's tool commands run, and the command that opens its shell.
    pub fn shell(&self, platform: Option<&str>) -> (Option<String>, String) {
        match self {
            Self::Lxc { vmid } => {
                let inside = pct_exec(*vmid);
                let cmd = container_shell(&inside);
                (Some(inside), cmd)
            }
            Self::Docker {
                container_id,
                lxc_vmid,
                engine,
            } => {
                let host = lxc_vmid.map(pct_exec);
                let exec = format!("docker exec -it {}", shell_quote(container_id));
                let cmd = run_in(
                    host.as_deref(),
                    &crate::docker::engine::with_engine_on(
                        platform,
                        *engine,
                        &container_shell(&exec),
                    ),
                );
                (host, cmd)
            }
            Self::Kubernetes {
                namespace,
                pod,
                container,
                lxc_vmid,
            } => {
                let host = lxc_vmid.map(pct_exec);
                let exec = format!(
                    "kubectl exec -it --namespace={} {} --container={} --",
                    shell_quote(namespace),
                    shell_quote(pod),
                    shell_quote(container)
                );
                let cmd = run_in(host.as_deref(), &container_shell(&exec));
                (host, cmd)
            }
        }
    }
}

pub async fn open_pty_exec(
    app: &AppHandle,
    session_id: &str,
    handle: &russh::client::Handle<SshClient>,
    command: &str,
    cols: u32,
    rows: u32,
) -> Result<ChannelIo, String> {
    let channel = handle
        .channel_open_session()
        .await
        .map_err(|e| format!("channel error: {e}"))?;
    channel
        .request_pty(false, "xterm-256color", cols, rows, 0, 0, &[])
        .await
        .map_err(|e| format!("PTY error: {e}"))?;
    channel
        .exec(false, command)
        .await
        .map_err(|e| format!("exec error: {e}"))?;
    Ok(spawn_channel_io(app.clone(), session_id, channel))
}

/// Open `target`'s shell as `session_id`, on the SSH connection `via_session_id` runs on.
/// The new session holds that connection itself, so it outlives `via_session_id`.
pub async fn open_exec_session(
    app: &AppHandle,
    session_manager: &SessionManager,
    session_id: String,
    via_session_id: &str,
    target: &ContainerTarget,
) -> Result<(), String> {
    let link = session_manager.link(via_session_id).await?;
    let (machine, command) = target.shell(link.platform);
    let io = tokio::time::timeout(
        std::time::Duration::from_secs(10),
        open_pty_exec(app, &session_id, &link.handle, &command, 80, 24),
    )
    .await
    .map_err(|_| "Timed out opening the container shell".to_string())??;
    session_manager
        .add(session_id, link.session(io, machine))
        .await;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn feed(msgs: &[Option<ChannelMsg>]) -> Vec<Option<bool>> {
        let mut watch = CloseWatch::default();
        msgs.iter().map(|m| watch.observe(m.as_ref())).collect()
    }

    #[test]
    fn exit_status_after_eof_still_counts() {
        // RouterOS sends EOF before the exit-status.
        assert_eq!(
            feed(&[
                Some(ChannelMsg::Eof),
                Some(ChannelMsg::ExitStatus { exit_status: 0 }),
                Some(ChannelMsg::Close),
            ]),
            [None, None, Some(true)]
        );
    }

    #[test]
    fn exit_status_before_eof_counts() {
        assert_eq!(
            feed(&[
                Some(ChannelMsg::ExitSignal {
                    signal_name: russh::Sig::TERM,
                    core_dumped: false,
                    error_message: String::new(),
                    lang_tag: String::new(),
                }),
                Some(ChannelMsg::Eof),
                Some(ChannelMsg::Close),
            ]),
            [None, None, Some(true)]
        );
    }

    #[test]
    fn a_close_without_an_exit_report_stays_reconnectable() {
        assert_eq!(
            feed(&[
                Some(ChannelMsg::WindowAdjusted { new_size: 4096 }),
                Some(ChannelMsg::Eof),
                None,
            ]),
            [None, None, Some(false)]
        );
        assert_eq!(feed(&[Some(ChannelMsg::Close)]), [Some(false)]);
    }

    #[test]
    fn only_a_zero_exit_status_is_clean() {
        for (exit_status, clean) in [(0, true), (1, false), (97, false)] {
            let mut watch = CloseWatch::default();
            watch.observe(Some(&ChannelMsg::ExitStatus { exit_status }));
            assert_eq!(watch.clean_exit, clean, "{exit_status}");
        }
    }

    fn target(json: &str) -> ContainerTarget {
        serde_json::from_str(json).unwrap()
    }

    #[test]
    fn an_lxc_shell_runs_and_keeps_its_tools_in_the_container() {
        let lxc = target(r#"{"kind":"lxc","vmid":101}"#);
        assert_eq!(lxc, ContainerTarget::Lxc { vmid: 101 });
        let (machine, cmd) = lxc.shell(None);
        assert_eq!(machine.as_deref(), Some("pct exec 101 --"));
        assert!(cmd.starts_with("pct exec 101 -- sh -c '"));
    }

    #[test]
    fn a_docker_shell_runs_on_the_daemon_it_was_opened_on() {
        let (machine, cmd) = target(r#"{"kind":"docker","containerId":"web"}"#).shell(None);
        assert_eq!(machine, None);
        assert!(cmd.starts_with("sh -c '"), "{cmd}");
        assert!(cmd.contains(r"docker exec -it '\''web'\'' sh -c "), "{cmd}");

        let (machine, cmd) =
            target(r#"{"kind":"docker","containerId":"web","lxcVmid":101}"#).shell(None);
        assert_eq!(machine.as_deref(), Some("pct exec 101 --"));
        assert!(cmd.starts_with("pct exec 101 -- sh -c '"), "{cmd}");
        assert!(cmd.contains(r"docker exec -it '\''web'\''"), "{cmd}");
    }

    #[test]
    fn a_docker_shell_runs_on_the_chosen_engine() {
        let (_, cmd) =
            target(r#"{"kind":"docker","containerId":"web","engine":"podman"}"#).shell(None);
        assert!(cmd.starts_with("sh -c 'docker() { podman"), "{cmd}");
    }

    #[test]
    fn a_kubernetes_shell_quotes_every_name() {
        let (machine, cmd) =
            target(r#"{"kind":"kubernetes","namespace":"prod","pod":"web-0","container":"app"}"#)
                .shell(None);
        assert_eq!(machine, None);
        assert!(
            cmd.starts_with(
                "kubectl exec -it --namespace='prod' 'web-0' --container='app' -- sh -c '"
            ),
            "{cmd}"
        );

        let (machine, cmd) = target(
            r#"{"kind":"kubernetes","namespace":"a b","pod":"p","container":"c","lxcVmid":101}"#,
        )
        .shell(None);
        assert_eq!(machine.as_deref(), Some("pct exec 101 --"));
        assert!(
            cmd.starts_with("pct exec 101 -- kubectl exec -it --namespace='a b' "),
            "{cmd}"
        );
    }

    #[test]
    fn a_docker_shell_on_windows_skips_the_sh_shim() {
        let (_, cmd) = target(r#"{"kind":"docker","containerId":"web"}"#).shell(Some("windows"));
        assert!(cmd.starts_with("docker exec -it 'web' sh -c '"), "{cmd}");
    }
}
