mod files;
mod gateway;
#[cfg(test)]
mod live;
mod pinned;
mod vencrypt;

use std::collections::HashMap;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;

use base64::{engine::general_purpose::STANDARD, Engine};
use futures_util::future::BoxFuture;
use serde::{Deserialize, Serialize};
use tauri::async_runtime::JoinHandle;
use tauri::ipc::{Channel, InvokeResponseBody};
use tauri::{AppHandle, Manager, State};
use tokio::sync::mpsc;
use voltius_desktop::rdp::{Image, Kerberos, Login, Rdp, Route};
use voltius_desktop::vnc::{Auth, Vnc};
use voltius_desktop::{
    AsyncStream, Command, ConnectInfo, DesktopError, FrameSink, Framebuffer, Input, Prompt,
    Protocol, RemoteFile, Screen, Security, ServerEvent, Surface,
};

use crate::commands::sftp::TransferProgress;
use crate::connect_cancel::ConnectCancels;
use crate::error::{AppError, ErrorCode};
use crate::knock::KnockSpec;
use crate::known_hosts::{ConflictPrompt, KnownHostsStore, PendingConflicts};
use crate::proxy::{authority, ProxySpec};
use crate::sftp::backend::TransferEvents;
use crate::ssh::auth_prompt::{AuthAsk, Hop, PendingPrompts, PromptItem, PromptKindTag};
use crate::ssh::client::{emit_step, hop_detail, HopRoute, JumpHostConnect, Progress, SshStep};
use crate::ssh::target::{self, Hops, Target, TargetAt};
pub use files::*;
use files::{Cache, Fetches};

const COMMAND_QUEUE: usize = 64;
const HANDSHAKE_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(15);
const RDP_SIZE: (u16, u16) = (1280, 800);

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum DesktopProtocol {
    Vnc,
    Rdp,
}

impl DesktopProtocol {
    fn name(self) -> &'static str {
        match self {
            Self::Vnc => "VNC",
            Self::Rdp => "RDP",
        }
    }

    fn server(self) -> &'static str {
        match self {
            Self::Vnc => "VNC server",
            Self::Rdp => "RDP server",
        }
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DesktopOpenOptions {
    pub protocol: DesktopProtocol,
    pub host: String,
    pub port: u16,
    #[serde(default)]
    pub username: Option<String>,
    #[serde(default)]
    pub password: Option<String>,
    #[serde(default)]
    pub domain: Option<String>,
    #[serde(default)]
    pub kdc: Option<String>,
    #[serde(default)]
    pub gateway: Option<gateway::GatewayOptions>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DesktopOpened {
    pub width: u16,
    pub height: u16,
    pub name: String,
    pub security: &'static str,
    pub tunnelled: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(tag = "t", rename_all = "lowercase")]
pub enum DesktopInput {
    Key {
        code: String,
        key: String,
        down: bool,
    },
    Pointer {
        x: u16,
        y: u16,
        buttons: u8,
    },
    Wheel {
        dx: i16,
        dy: i16,
    },
    Locks {
        caps: bool,
        num: bool,
        scroll: bool,
    },
}

impl From<DesktopInput> for Input {
    fn from(input: DesktopInput) -> Self {
        match input {
            DesktopInput::Key { code, key, down } => Input::Key { code, key, down },
            DesktopInput::Pointer { x, y, buttons } => Input::Pointer { x, y, buttons },
            DesktopInput::Wheel { dx, dy } => Input::Wheel { dx, dy },
            DesktopInput::Locks { caps, num, scroll } => Input::Locks { caps, num, scroll },
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum DesktopEvent {
    Resized {
        width: u16,
        height: u16,
    },
    #[serde(rename_all = "camelCase")]
    Cursor {
        width: u16,
        height: u16,
        hot_x: u16,
        hot_y: u16,
        rgba: String,
    },
    CursorDefault,
    Clipboard {
        text: String,
    },
    ClipboardTooLarge {
        bytes: usize,
    },
    Bell,
    ResizeSupported,
    ResizeRejected,
    FileCopySupported,
    #[serde(rename_all = "camelCase")]
    RemoteFiles {
        list_id: u64,
        files: Vec<RemoteFileEntry>,
    },
    #[serde(rename_all = "camelCase")]
    TransferProgress {
        transfer_id: String,
        transferred: u64,
        total: u64,
    },
    #[serde(rename_all = "camelCase")]
    TransferEnded {
        transfer_id: String,
        error: Option<String>,
    },
    #[serde(rename_all = "camelCase")]
    OfferSkipped {
        transfer_id: String,
        paths: Vec<String>,
    },
    Closed {
        reason: Option<String>,
        dropped: bool,
    },
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RemoteFileEntry {
    index: u32,
    path: String,
    size: Option<u64>,
    is_dir: bool,
}

impl From<RemoteFile> for RemoteFileEntry {
    fn from(file: RemoteFile) -> Self {
        Self {
            index: file.index,
            path: file.path,
            size: file.size,
            is_dir: file.is_dir,
        }
    }
}

impl DesktopEvent {
    fn closed(ended: Result<(), DesktopError>) -> Self {
        match ended {
            Ok(()) => Self::Closed {
                reason: None,
                dropped: false,
            },
            Err(e) => Self::Closed {
                dropped: e.dropped(),
                reason: Some(e.to_string()),
            },
        }
    }
}

impl From<ServerEvent> for DesktopEvent {
    fn from(event: ServerEvent) -> Self {
        match event {
            ServerEvent::Resized { width, height } => Self::Resized { width, height },
            ServerEvent::Cursor(cursor) => Self::Cursor {
                width: cursor.width,
                height: cursor.height,
                hot_x: cursor.hot_x,
                hot_y: cursor.hot_y,
                rgba: STANDARD.encode(&cursor.rgba),
            },
            ServerEvent::CursorDefault => Self::CursorDefault,
            ServerEvent::Clipboard(text) => Self::Clipboard { text },
            ServerEvent::ClipboardTooLarge { bytes } => Self::ClipboardTooLarge { bytes },
            ServerEvent::Bell => Self::Bell,
            ServerEvent::ResizeSupported => Self::ResizeSupported,
            ServerEvent::ResizeRejected => Self::ResizeRejected,
            ServerEvent::FileCopySupported => Self::FileCopySupported,
            ServerEvent::RemoteFiles { list_id, files } => Self::RemoteFiles {
                list_id,
                files: files.into_iter().map(Into::into).collect(),
            },
            ServerEvent::TransferProgress {
                transfer_id,
                transferred,
                total,
            } => Self::TransferProgress {
                transfer_id,
                transferred,
                total,
            },
            ServerEvent::TransferEnded {
                transfer_id, error, ..
            } => Self::TransferEnded {
                transfer_id,
                error: error.map(|e| e.to_string()),
            },
            ServerEvent::OfferSkipped { transfer_id, paths } => {
                Self::OfferSkipped { transfer_id, paths }
            }
        }
    }
}

fn security_name(security: &Security) -> &'static str {
    match security {
        Security::None => "none",
        Security::VncPassword => "vnc_password",
        Security::VencryptX509 => "vencrypt_x509",
        Security::Ard => "ard",
        Security::RdpTls => "rdp_tls",
        Security::RdpNla => "rdp_nla",
    }
}

struct ChannelSink<E: TransferEvents = AppHandle> {
    app: E,
    session_id: String,
    fetches: Arc<Fetches>,
    cache: Option<Cache>,
    frames: Channel<InvokeResponseBody>,
    events: Channel<DesktopEvent>,
}

impl<E: TransferEvents + 'static> FrameSink for ChannelSink<E> {
    fn frame(&self, bytes: Vec<u8>) {
        let _ = self.frames.send(InvokeResponseBody::Raw(bytes));
    }

    fn event(&self, event: ServerEvent) {
        if let ServerEvent::RemoteFiles { list_id, files } = &event {
            self.fetches
                .set_list(&self.session_id, *list_id, files.clone());
            if let Some(cache) = self.cache.clone() {
                let session_id = self.session_id.clone();
                let list_id = *list_id;
                let removing = move || cache.remove_older(&session_id, list_id);
                tauri::async_runtime::spawn_blocking(removing);
            }
        }
        if let ServerEvent::TransferEnded {
            transfer_id,
            error,
            paths,
        } = &event
        {
            let ended = match error {
                Some(error) => Err(error.clone()),
                None => Ok(paths.clone()),
            };
            self.fetches.ended(transfer_id, ended);
        }
        match DesktopEvent::from(event) {
            DesktopEvent::TransferProgress {
                transfer_id,
                transferred,
                total,
            } => {
                let name = format!("sftp-progress-{transfer_id}");
                let progress = TransferProgress { transferred, total };
                self.app.send(&name, progress);
            }
            DesktopEvent::OfferSkipped { transfer_id, paths } => {
                let name = format!("sftp-skipped-{transfer_id}");
                for path in paths {
                    self.app.send(&name, path);
                }
            }
            event => {
                let _ = self.events.send(event);
            }
        }
    }
}

// Keeps a prompt's own error, so a refused question reaches the frontend with its code.
#[derive(Default)]
struct Refusal(std::sync::Mutex<Option<AppError>>);

impl Refusal {
    fn keep(&self, e: AppError) -> DesktopError {
        *self.0.lock().unwrap_or_else(|e| e.into_inner()) = Some(e);
        DesktopError::Cancelled
    }

    fn or(&self, e: DesktopError) -> AppError {
        let kept = self.0.lock().unwrap_or_else(|e| e.into_inner()).take();
        kept.unwrap_or_else(|| e.into())
    }
}

struct Via<'a> {
    redial: &'a target::Redial,
    gateway: Option<&'a gateway::Dial<'a>>,
    server: &'static str,
    host: &'a str,
    port: u16,
    user: &'a str,
}

impl Via<'_> {
    async fn redial(&self) -> Result<Box<dyn AsyncStream>, AppError> {
        if let Some(gateway) = self.gateway {
            return gateway.open(self.host, self.port).await;
        }
        let (stream, _) = self
            .redial
            .dial(self.server, self.host, self.port, self.user)
            .await?
            .ok_or_else(|| unreached(self.server))?;
        Ok(Box::new(stream))
    }
}

fn maybe_gateway(host: &str, port: u16) -> AppError {
    let address = authority(host, port);
    let message = format!(
        "{address} closed the connection. If it is an RD Gateway, enter it in the host's \
         Gateway field and use the computer behind it as the host."
    );
    AppError::coded(ErrorCode::DesktopMaybeGateway, message).with_param("address", address)
}

fn unreached(server: &str) -> AppError {
    AppError::from(format!("The {server} was not reached"))
}

fn io(e: AppError) -> DesktopError {
    DesktopError::Io(std::io::Error::other(e.to_string()))
}

impl Route for Via<'_> {
    fn kdc<'a>(
        &'a self,
        host: &'a str,
        port: u16,
    ) -> BoxFuture<'a, Result<Box<dyn AsyncStream>, DesktopError>> {
        Box::pin(async move {
            let stream = self.redial.dial_beside("KDC", host, port, self.user).await;
            Ok(Box::new(stream.map_err(io)?) as Box<dyn AsyncStream>)
        })
    }

    fn again(&self) -> BoxFuture<'_, Result<Box<dyn AsyncStream>, DesktopError>> {
        Box::pin(async move { self.redial().await.map_err(io) })
    }
}

struct AskPassword<'a> {
    ask: &'a AuthAsk,
    refusal: &'a Refusal,
    protocol: DesktopProtocol,
}

impl Prompt for AskPassword<'_> {
    fn password(&self) -> BoxFuture<'_, Result<String, DesktopError>> {
        Box::pin(async move {
            let item = PromptItem {
                text: "Password".into(),
                echo: false,
                kind: PromptKindTag::Password,
            };
            match self.ask.ask(self.protocol.name(), "", vec![item]).await {
                Ok(mut answers) => Ok(answers.pop().unwrap_or_default()),
                Err(e) => Err(self.refusal.keep(e)),
            }
        })
    }
}

enum Session {
    Vnc(Vnc, Framebuffer),
    Rdp(Box<Rdp>, Image),
}

struct Connected {
    session: Session,
    info: ConnectInfo,
    hops: Hops,
}

async fn connect(
    options: DesktopOpenOptions,
    jumps: Vec<JumpHostConnect>,
    route: HopRoute,
    known_hosts: Arc<KnownHostsStore>,
    ask: &AuthAsk,
    conflicts: Option<ConflictPrompt>,
    step: &(dyn Fn(SshStep, String) + Sync),
) -> Result<Connected, AppError> {
    let progress = Progress {
        ask: Some(ask),
        step,
    };
    let DesktopOpenOptions {
        protocol,
        host,
        port,
        username,
        password,
        domain,
        kdc,
        gateway,
    } = options;
    let server = protocol.server();
    let user = username.clone().unwrap_or_default();
    let refusal = Refusal::default();
    let prompt = AskPassword {
        ask,
        refusal: &refusal,
        protocol,
    };
    let tls = pinned::PinnedTls {
        server,
        host: &host,
        port,
        known_hosts: &known_hosts,
        prompt: conflicts,
        refusal: &refusal,
    };
    let mut password = password;
    let gateway = match gateway.filter(|_| protocol == DesktopProtocol::Rdp) {
        Some(options) => {
            let own = options.username.as_deref().is_some_and(|u| !u.is_empty());
            let mut creds = gateway::credentials(
                options,
                username.as_deref(),
                password.as_deref(),
                domain.as_deref(),
            );
            if creds.password.is_empty() {
                creds.password = prompt.password().await.map_err(|e| refusal.or(e))?;
                if !own {
                    password = Some(creds.password.clone());
                }
            }
            Some(gateway::Dial::new(creds, &known_hosts, tls.prompt.as_ref()))
        }
        None => None,
    };
    let (stream, redial, hops) = match &gateway {
        Some(dial) => {
            let stream = dial.open(&host, port).await?;
            step(
                SshStep::TcpConnected,
                hop_detail(&host, port, "", Some(dial.endpoint())),
            );
            (stream, target::Redial::Direct, Vec::new())
        }
        None => {
            let to = Target {
                label: server,
                host: &host,
                port,
                user: &user,
                at: TargetAt::Address,
            };
            let (stream, redial, hops) =
                target::open(&jumps, route, &known_hosts, &progress, to, false).await?;
            let stream: Box<dyn AsyncStream> = Box::new(stream.ok_or_else(|| unreached(server))?);
            (stream, redial, hops)
        }
    };
    let via = Via {
        redial: &redial,
        gateway: gateway.as_ref(),
        server,
        host: &host,
        port,
        user: &user,
    };
    step(SshStep::Authenticating, authority(&host, port));
    let (session, info) = match protocol {
        DesktopProtocol::Vnc => {
            let auth = Auth {
                username,
                password,
                prompt: &prompt,
                tls: Some(&tls),
                require_tls: pinned::pinned(&known_hosts, &host, port).await,
            };
            let (vnc, framebuffer, info) =
                vencrypt::negotiate(stream, auth, &refusal, via.redial()).await?;
            (Session::Vnc(vnc, framebuffer), info)
        }
        DesktopProtocol::Rdp => {
            let login = Login {
                username,
                password,
                domain,
                prompt: &prompt,
                tls: &tls,
                kerberos: Some(Kerberos { kdc, route: &via }),
            };
            let (rdp, image, info) =
                Rdp::connect(stream, &host, login, RDP_SIZE, HANDSHAKE_TIMEOUT)
                    .await
                    .map_err(|e| match e {
                        DesktopError::Io(_) if gateway.is_none() && port == 443 => {
                            maybe_gateway(&host, port)
                        }
                        e => refusal.or(e),
                    })?;
            (Session::Rdp(Box::new(rdp), image), info)
        }
    };
    Ok(Connected {
        session,
        info,
        hops,
    })
}

trait Paced: Send + Sync {
    fn ack(&self);
    fn set_visible(&self, visible: bool);
}

impl<S: Surface> Paced for Screen<S> {
    fn ack(&self) {
        Screen::ack(self);
    }

    fn set_visible(&self, visible: bool) {
        Screen::set_visible(self, visible);
    }
}

type Run = BoxFuture<'static, Result<(), DesktopError>>;

fn start<P: Protocol>(
    protocol: P,
    surface: P::Surface,
    sink: Arc<dyn FrameSink>,
    commands: mpsc::Receiver<Command>,
) -> (Box<dyn Paced>, Run) {
    let screen = Screen::new(surface, sink);
    (
        Box::new(screen.clone()),
        Box::pin(protocol.run(screen, commands)),
    )
}

struct Handle {
    id: u64,
    commands: mpsc::Sender<Command>,
    screen: Box<dyn Paced>,
    task: JoinHandle<()>,
}

#[derive(Default)]
pub struct DesktopSessions {
    entries: std::sync::Mutex<HashMap<String, Handle>>,
    fetches: Arc<Fetches>,
    next: AtomicU64,
}

impl DesktopSessions {
    fn entries(&self) -> std::sync::MutexGuard<'_, HashMap<String, Handle>> {
        self.entries.lock().unwrap_or_else(|e| e.into_inner())
    }

    fn with<T>(&self, id: &str, f: impl FnOnce(&Handle) -> T) -> Result<T, AppError> {
        self.entries()
            .get(id)
            .map(f)
            .ok_or_else(|| AppError::from("Remote desktop session not found"))
    }

    async fn send(&self, id: &str, command: Command) -> Result<(), AppError> {
        let commands = self.with(id, |handle| handle.commands.clone())?;
        commands
            .send(command)
            .await
            .map_err(|_| AppError::from("Remote desktop session closed"))
    }

    fn remove(&self, id: &str, only: Option<u64>) {
        let mut entries = self.entries();
        if only.is_some_and(|only| entries.get(id).is_some_and(|h| h.id != only)) {
            return;
        }
        if let Some(handle) = entries.remove(id) {
            handle.task.abort();
            self.fetches.end_session(id);
        }
    }

    pub fn close_all(&self) {
        for (id, handle) in self.entries().drain() {
            handle.task.abort();
            self.fetches.end_session(&id);
        }
    }
}

#[tauri::command]
pub async fn desktop_open(
    app: AppHandle,
    sessions: State<'_, DesktopSessions>,
    cancels: State<'_, ConnectCancels>,
    known_hosts: State<'_, Arc<KnownHostsStore>>,
    pending_prompts: State<'_, Arc<PendingPrompts>>,
    pending_conflicts: State<'_, Arc<PendingConflicts>>,
    session_id: String,
    options: DesktopOpenOptions,
    jump_hosts: Option<Vec<JumpHostConnect>>,
    proxy: Option<ProxySpec>,
    knock: Option<KnockSpec>,
    interactive: Option<bool>,
    frames: Channel<InvokeResponseBody>,
    events: Channel<DesktopEvent>,
) -> Result<DesktopOpened, AppError> {
    let attempt = cancels.begin(&session_id);
    let conflicts = interactive.unwrap_or(false).then(|| {
        ConflictPrompt::via_app(
            app.clone(),
            "ssh-host-key-conflict",
            session_id.clone(),
            Arc::clone(&*pending_conflicts),
        )
    });
    let ask = AuthAsk::via_app(
        app.clone(),
        "ssh-auth-prompt",
        session_id.clone(),
        Hop::target(&options.host, options.port),
        Arc::clone(&*pending_prompts),
    );
    let step = |kind, detail: String| emit_step(&app, &session_id, kind, detail);
    let jumps = jump_hosts.unwrap_or_default();
    let tunnelled = !jumps.is_empty();
    // Boxed: Android builds this command's future on the WebView's ~1 MB JavaBridge stack.
    let Connected {
        session,
        info,
        hops,
    } = attempt
        .run(Box::pin(connect(
            options,
            jumps,
            HopRoute { proxy, knock },
            Arc::clone(&*known_hosts),
            &ask,
            conflicts,
            &step,
        )))
        .await?;
    let opened = DesktopOpened {
        width: info.width,
        height: info.height,
        name: info.name,
        security: security_name(&info.security),
        tunnelled,
    };
    let sink = Arc::new(ChannelSink {
        app: app.clone(),
        session_id: session_id.clone(),
        fetches: Arc::clone(&sessions.fetches),
        cache: Cache::of(&app).ok(),
        frames,
        events: events.clone(),
    });
    let (commands, received) = mpsc::channel(COMMAND_QUEUE);
    let (screen, run) = match session {
        Session::Vnc(vnc, framebuffer) => start(vnc, framebuffer, sink, received),
        Session::Rdp(rdp, image) => start(*rdp, image, sink, received),
    };
    let id = sessions.next.fetch_add(1, Ordering::Relaxed);
    let mut entries = sessions.entries();
    if let Some(cancelled) = attempt.cancelled() {
        return Err(cancelled);
    }
    let (owner, closing) = (app.clone(), session_id.clone());
    let task = tauri::async_runtime::spawn(async move {
        let _hops = hops;
        let _ = events.send(DesktopEvent::closed(run.await));
        owner.state::<DesktopSessions>().remove(&closing, Some(id));
    });
    let handle = Handle {
        id,
        commands,
        screen,
        task,
    };
    if let Some(old) = entries.insert(session_id.clone(), handle) {
        old.task.abort();
        sessions.fetches.end_waiters(&session_id);
    }
    Ok(opened)
}

#[tauri::command]
pub async fn desktop_input(
    sessions: State<'_, DesktopSessions>,
    session_id: String,
    events: Vec<DesktopInput>,
) -> Result<(), AppError> {
    let inputs = events.into_iter().map(Input::from).collect();
    sessions.send(&session_id, Command::Input(inputs)).await
}

#[tauri::command]
pub async fn desktop_clipboard(
    sessions: State<'_, DesktopSessions>,
    session_id: String,
    text: String,
) -> Result<(), AppError> {
    sessions.send(&session_id, Command::Clipboard(text)).await
}

#[tauri::command]
pub async fn desktop_resize(
    sessions: State<'_, DesktopSessions>,
    session_id: String,
    width: u16,
    height: u16,
    scale: u16,
) -> Result<(), AppError> {
    sessions
        .send(
            &session_id,
            Command::Resize {
                width,
                height,
                scale,
            },
        )
        .await
}

#[tauri::command]
pub async fn desktop_visible(
    sessions: State<'_, DesktopSessions>,
    session_id: String,
    visible: bool,
) -> Result<(), AppError> {
    sessions.with(&session_id, |handle| handle.screen.set_visible(visible))
}

#[tauri::command]
pub async fn desktop_frame_done(
    sessions: State<'_, DesktopSessions>,
    session_id: String,
) -> Result<(), AppError> {
    sessions.with(&session_id, |handle| handle.screen.ack())
}

#[tauri::command]
pub async fn desktop_close(
    app: AppHandle,
    sessions: State<'_, DesktopSessions>,
    cancels: State<'_, ConnectCancels>,
    session_id: String,
    reconnecting: Option<bool>,
) -> Result<(), AppError> {
    cancels.close(&session_id, reconnecting.unwrap_or(false));
    sessions.remove(&session_id, None);
    if let Ok(cache) = Cache::of(&app) {
        let removing = move || cache.remove_session(&session_id);
        let _ = tauri::async_runtime::spawn_blocking(removing).await;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::sftp::backend::test_tree::Recorder;
    use serde_json::json;
    use std::path::PathBuf;
    use voltius_desktop::TransferError;

    #[test]
    fn inputs_parse_from_their_tagged_shape() {
        let inputs: Vec<DesktopInput> = serde_json::from_value(json!([
            { "t": "key", "code": "KeyA", "key": "a", "down": true },
            { "t": "pointer", "x": 10, "y": 20, "buttons": 4 },
            { "t": "wheel", "dx": 0, "dy": -2 },
            { "t": "locks", "caps": true, "num": false, "scroll": false },
        ]))
        .unwrap();
        assert_eq!(
            inputs,
            [
                DesktopInput::Key {
                    code: "KeyA".into(),
                    key: "a".into(),
                    down: true
                },
                DesktopInput::Pointer {
                    x: 10,
                    y: 20,
                    buttons: 4
                },
                DesktopInput::Wheel { dx: 0, dy: -2 },
                DesktopInput::Locks {
                    caps: true,
                    num: false,
                    scroll: false
                },
            ]
        );
    }

    #[test]
    fn events_serialize_with_a_kind_and_camel_case_fields() {
        let cursor = DesktopEvent::from(ServerEvent::Cursor(voltius_desktop::CursorImage {
            width: 1,
            height: 1,
            hot_x: 0,
            hot_y: 0,
            rgba: vec![255, 0, 0, 255],
        }));
        assert_eq!(
            serde_json::to_value(cursor).unwrap(),
            json!({
                "kind": "cursor", "width": 1, "height": 1,
                "hotX": 0, "hotY": 0, "rgba": "/wAA/w==",
            })
        );
        let cases = [
            (
                DesktopEvent::Resized {
                    width: 800,
                    height: 600,
                },
                json!({ "kind": "resized", "width": 800, "height": 600 }),
            ),
            (
                DesktopEvent::Clipboard { text: "hi".into() },
                json!({ "kind": "clipboard", "text": "hi" }),
            ),
            (
                DesktopEvent::from(ServerEvent::ClipboardTooLarge { bytes: 9 }),
                json!({ "kind": "clipboardTooLarge", "bytes": 9 }),
            ),
            (DesktopEvent::Bell, json!({ "kind": "bell" })),
            (
                DesktopEvent::from(ServerEvent::CursorDefault),
                json!({ "kind": "cursorDefault" }),
            ),
            (
                DesktopEvent::ResizeSupported,
                json!({ "kind": "resizeSupported" }),
            ),
            (
                DesktopEvent::ResizeRejected,
                json!({ "kind": "resizeRejected" }),
            ),
            (
                DesktopEvent::FileCopySupported,
                json!({ "kind": "fileCopySupported" }),
            ),
            (
                DesktopEvent::from(ServerEvent::RemoteFiles {
                    list_id: 2,
                    files: vec![RemoteFile {
                        index: 1,
                        path: "d/b".into(),
                        size: None,
                        is_dir: false,
                    }],
                }),
                json!({
                    "kind": "remoteFiles",
                    "listId": 2,
                    "files": [{ "index": 1, "path": "d/b", "size": null, "isDir": false }],
                }),
            ),
            (
                DesktopEvent::from(ServerEvent::TransferEnded {
                    transfer_id: "t".into(),
                    error: Some(TransferError::Cancelled),
                    paths: Vec::new(),
                }),
                json!({ "kind": "transferEnded", "transferId": "t", "error": "Cancelled" }),
            ),
            (
                DesktopEvent::closed(Ok(())),
                json!({ "kind": "closed", "reason": null, "dropped": false }),
            ),
            (
                DesktopEvent::closed(Err(DesktopError::TimedOut)),
                json!({
                    "kind": "closed",
                    "reason": "The remote desktop did not answer in time",
                    "dropped": true,
                }),
            ),
            (
                DesktopEvent::closed(Err(DesktopError::Ended("logged off".into()))),
                json!({
                    "kind": "closed",
                    "reason": "The remote desktop ended the session: logged off",
                    "dropped": false,
                }),
            ),
        ];
        for (event, expected) in cases {
            assert_eq!(serde_json::to_value(event).unwrap(), expected);
        }
    }

    #[test]
    fn transfer_progress_becomes_the_sftp_progress_event_and_the_end_stays_on_the_channel() {
        let (sent, mut received) = tokio::sync::mpsc::unbounded_channel();
        let events = Channel::new(move |body| {
            if let InvokeResponseBody::Json(json) = body {
                let _ = sent.send(serde_json::from_str::<serde_json::Value>(&json).unwrap());
            }
            Ok(())
        });
        let sink = ChannelSink {
            app: Recorder::default(),
            session_id: "s".into(),
            fetches: Arc::default(),
            cache: None,
            frames: Channel::new(|_| Ok(())),
            events,
        };
        sink.event(ServerEvent::TransferProgress {
            transfer_id: "t".into(),
            transferred: 3,
            total: 9,
        });
        sink.event(ServerEvent::OfferSkipped {
            transfer_id: "t".into(),
            paths: vec!["/a/x".into(), "/a/y".into()],
        });
        sink.event(ServerEvent::TransferEnded {
            transfer_id: "t".into(),
            error: None,
            paths: Vec::new(),
        });
        let progress = sink.app.last("sftp-progress-t");
        assert_eq!(progress, Some(json!({ "transferred": 3, "total": 9 })));
        assert_eq!(sink.app.count("sftp-skipped-t"), 2);
        assert_eq!(sink.app.last("sftp-skipped-t"), Some(json!("/a/y")));
        let ended = json!({ "kind": "transferEnded", "transferId": "t", "error": null });
        assert_eq!(received.try_recv().unwrap(), ended);
        assert!(received.try_recv().is_err());
    }

    struct Idle;

    impl Paced for Idle {
        fn ack(&self) {}
        fn set_visible(&self, _: bool) {}
    }

    fn open_session(sessions: &DesktopSessions, id: &str) -> mpsc::Receiver<Command> {
        let (commands, received) = mpsc::channel(COMMAND_QUEUE);
        let task = tauri::async_runtime::spawn(std::future::pending::<()>());
        let handle = Handle {
            id: 1,
            commands,
            screen: Box::new(Idle),
            task,
        };
        sessions.entries().insert(id.into(), handle);
        received
    }

    #[test]
    fn a_waiting_fetch_fails_when_its_session_is_removed_or_closed() {
        tauri::async_runtime::block_on(async {
            for close_all in [false, true] {
                let sessions = DesktopSessions::default();
                let _commands = open_session(&sessions, "s");
                let ended = sessions.fetches.wait("s", "t");
                let token = tokio_util::sync::CancellationToken::new();
                let waiting = files::settle(&sessions, "s", "t", ended, token);
                match close_all {
                    true => sessions.close_all(),
                    false => sessions.remove("s", None),
                }
                let error = waiting.await.unwrap_err();
                assert!(error.to_string().contains("ended"), "{error}");
            }
        });
    }

    #[test]
    fn cancelling_the_transfer_tells_the_session_and_waits_for_its_end() {
        tauri::async_runtime::block_on(async {
            let sessions = DesktopSessions::default();
            let mut commands = open_session(&sessions, "s");
            let ended = sessions.fetches.wait("s", "t");
            let token = tokio_util::sync::CancellationToken::new();
            token.cancel();
            let waiting = files::settle(&sessions, "s", "t", ended, token);
            let ending = async {
                let command = commands.recv().await.unwrap();
                let Command::CancelTransfer { transfer_id } = command else {
                    panic!("expected a cancel");
                };
                assert_eq!(transfer_id, "t");
                sessions.fetches.ended("t", Err(TransferError::Cancelled));
            };
            let (result, ()) = tokio::join!(waiting, ending);
            assert_eq!(result.unwrap_err().to_string(), "Cancelled");
        });
    }

    #[test]
    fn the_sink_hands_the_end_to_the_waiter_and_records_the_list() {
        let root = tempfile::tempdir().unwrap();
        let cache = Cache::in_dir(root.path());
        let fetches = Arc::new(Fetches::default());
        let sink = ChannelSink {
            app: Recorder::default(),
            session_id: "s".into(),
            fetches: Arc::clone(&fetches),
            cache: Some(cache),
            frames: Channel::new(|_| Ok(())),
            events: Channel::new(|_| Ok(())),
        };
        let mut ended = fetches.wait("s", "t");
        sink.event(ServerEvent::TransferEnded {
            transfer_id: "t".into(),
            error: Some(TransferError::Refused),
            paths: Vec::new(),
        });
        assert_eq!(ended.try_recv().unwrap(), Err(TransferError::Refused));
        let mut done = fetches.wait("s", "u");
        sink.event(ServerEvent::TransferEnded {
            transfer_id: "u".into(),
            error: None,
            paths: vec![(4, PathBuf::from("/out/a"))],
        });
        assert_eq!(
            done.try_recv().unwrap(),
            Ok(vec![(4, PathBuf::from("/out/a"))])
        );
        sink.event(ServerEvent::RemoteFiles {
            list_id: 2,
            files: Vec::new(),
        });
        assert!(fetches.list("s", 2).is_some());
        assert!(fetches.list("s", 1).is_none());
    }

    #[test]
    fn open_options_and_result_use_camel_case() {
        let options: DesktopOpenOptions = serde_json::from_value(json!({
            "protocol": "vnc", "host": "10.0.0.5", "port": 5901
        }))
        .unwrap();
        assert_eq!(options.protocol, DesktopProtocol::Vnc);
        assert_eq!(options.password, None);

        let opened = DesktopOpened {
            width: 1280,
            height: 800,
            name: "desk".into(),
            security: security_name(&Security::VncPassword),
            tunnelled: false,
        };
        assert_eq!(
            serde_json::to_value(opened).unwrap(),
            json!({
                "width": 1280, "height": 800, "name": "desk",
                "security": "vnc_password", "tunnelled": false,
            })
        );
        assert_eq!(security_name(&Security::VencryptX509), "vencrypt_x509");
        assert_eq!(security_name(&Security::Ard), "ard");
        assert_eq!(security_name(&Security::RdpTls), "rdp_tls");
        assert_eq!(security_name(&Security::RdpNla), "rdp_nla");

        let rdp: DesktopOpenOptions = serde_json::from_value(json!({
            "protocol": "rdp", "host": "desk", "port": 3389,
            "username": "me", "domain": "CORP", "kdc": "dc1.corp.example.com"
        }))
        .unwrap();
        assert_eq!(rdp.protocol, DesktopProtocol::Rdp);
        assert_eq!(rdp.domain.as_deref(), Some("CORP"));
        assert_eq!(rdp.kdc.as_deref(), Some("dc1.corp.example.com"));
        assert_eq!(options.domain, None);
    }
}
