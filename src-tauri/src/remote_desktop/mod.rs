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
use voltius_desktop::vnc::{Auth, Vnc};
use voltius_desktop::{
    AsyncStream, Command, ConnectInfo, DesktopError, FrameSink, Framebuffer, Input, Prompt,
    Protocol, Screen, Security, ServerEvent,
};

use crate::connect_cancel::ConnectCancels;
use crate::error::AppError;
use crate::knock::KnockSpec;
use crate::known_hosts::{ConflictPrompt, KnownHostsStore, PendingConflicts};
use crate::proxy::ProxySpec;
use crate::ssh::auth_prompt::{AuthAsk, Hop, PendingPrompts, PromptItem, PromptKindTag};
use crate::ssh::client::{emit_step, HopRoute, JumpHostConnect, Progress, SshStep};
use crate::ssh::target::{self, Hops, Target, TargetAt};

const COMMAND_QUEUE: usize = 64;
const HANDSHAKE_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(15);
const SERVER: &str = "VNC server";
const UNREACHED: &str = "The VNC server was not reached";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum DesktopProtocol {
    Vnc,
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
}

impl From<DesktopInput> for Input {
    fn from(input: DesktopInput) -> Self {
        match input {
            DesktopInput::Key { code, key, down } => Input::Key { code, key, down },
            DesktopInput::Pointer { x, y, buttons } => Input::Pointer { x, y, buttons },
            DesktopInput::Wheel { dx, dy } => Input::Wheel { dx, dy },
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
    Clipboard {
        text: String,
    },
    Bell,
    ResizeSupported,
    ResizeRejected,
    Closed {
        reason: Option<String>,
    },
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
            ServerEvent::Clipboard(text) => Self::Clipboard { text },
            ServerEvent::Bell => Self::Bell,
            ServerEvent::ResizeSupported => Self::ResizeSupported,
            ServerEvent::ResizeRejected => Self::ResizeRejected,
        }
    }
}

fn security_name(security: &Security) -> &'static str {
    match security {
        Security::None => "none",
        Security::VncPassword => "vnc_password",
        Security::VencryptX509 => "vencrypt_x509",
        Security::Ard => "ard",
    }
}

struct ChannelSink {
    frames: Channel<InvokeResponseBody>,
    events: Channel<DesktopEvent>,
}

impl FrameSink for ChannelSink {
    fn frame(&self, bytes: Vec<u8>) {
        let _ = self.frames.send(InvokeResponseBody::Raw(bytes));
    }

    fn event(&self, event: ServerEvent) {
        let _ = self.events.send(event.into());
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

struct AskPassword<'a> {
    ask: &'a AuthAsk,
    refusal: &'a Refusal,
}

impl Prompt for AskPassword<'_> {
    fn password(&self) -> BoxFuture<'_, Result<String, DesktopError>> {
        Box::pin(async move {
            let item = PromptItem {
                text: "Password".into(),
                echo: false,
                kind: PromptKindTag::Password,
            };
            match self.ask.ask("VNC", "", vec![item]).await {
                Ok(mut answers) => Ok(answers.pop().unwrap_or_default()),
                Err(e) => Err(self.refusal.keep(e)),
            }
        })
    }
}

struct Connected {
    vnc: Vnc,
    framebuffer: Framebuffer,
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
        protocol: DesktopProtocol::Vnc,
        host,
        port,
        username,
        password,
    } = options;
    let user = username.clone().unwrap_or_default();
    let to = Target {
        label: SERVER,
        host: &host,
        port,
        user: &user,
        at: TargetAt::Address,
    };
    let (stream, redial, hops) =
        target::open(&jumps, route, &known_hosts, &progress, to, false).await?;
    let stream = stream.ok_or(UNREACHED)?;
    step(SshStep::Authenticating, format!("{host}:{port}"));
    let refusal = Refusal::default();
    let prompt = AskPassword {
        ask,
        refusal: &refusal,
    };
    let tls = vencrypt::VencryptTls {
        host: &host,
        port,
        known_hosts: &known_hosts,
        prompt: conflicts,
        refusal: &refusal,
    };
    let auth = Auth {
        username,
        password,
        prompt: &prompt,
        tls: Some(&tls),
        require_tls: vencrypt::pinned(&known_hosts, &host, port).await,
    };
    let again = async {
        let (stream, _) = redial
            .dial(SERVER, &host, port, &user)
            .await?
            .ok_or(UNREACHED)?;
        Ok::<_, AppError>(Box::new(stream) as Box<dyn AsyncStream>)
    };
    let (vnc, framebuffer, info) =
        vencrypt::negotiate(Box::new(stream), auth, &refusal, again).await?;
    Ok(Connected {
        vnc,
        framebuffer,
        info,
        hops,
    })
}

struct Handle {
    id: u64,
    commands: mpsc::Sender<Command>,
    screen: Screen<Framebuffer>,
    task: JoinHandle<()>,
}

#[derive(Default)]
pub struct DesktopSessions {
    entries: std::sync::Mutex<HashMap<String, Handle>>,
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
        }
    }

    pub fn close_all(&self) {
        for (_, handle) in self.entries().drain() {
            handle.task.abort();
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
        vnc,
        framebuffer,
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
    let sink = ChannelSink {
        frames,
        events: events.clone(),
    };
    let screen = Screen::new(framebuffer, Arc::new(sink));
    let (commands, received) = mpsc::channel(COMMAND_QUEUE);
    let id = sessions.next.fetch_add(1, Ordering::Relaxed);
    let mut entries = sessions.entries();
    if let Some(cancelled) = attempt.cancelled() {
        return Err(cancelled);
    }
    let run = vnc.run(screen.clone(), received);
    let (owner, closing) = (app.clone(), session_id.clone());
    let task = tauri::async_runtime::spawn(async move {
        let _hops = hops;
        let reason = run.await.err().map(|e| e.to_string());
        let _ = events.send(DesktopEvent::Closed { reason });
        owner.state::<DesktopSessions>().remove(&closing, Some(id));
    });
    let handle = Handle {
        id,
        commands,
        screen,
        task,
    };
    if let Some(old) = entries.insert(session_id, handle) {
        old.task.abort();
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
) -> Result<(), AppError> {
    sessions
        .send(&session_id, Command::Resize { width, height })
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
    sessions: State<'_, DesktopSessions>,
    cancels: State<'_, ConnectCancels>,
    session_id: String,
    reconnecting: Option<bool>,
) -> Result<(), AppError> {
    cancels.close(&session_id, reconnecting.unwrap_or(false));
    sessions.remove(&session_id, None);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn inputs_parse_from_their_tagged_shape() {
        let inputs: Vec<DesktopInput> = serde_json::from_value(json!([
            { "t": "key", "code": "KeyA", "key": "a", "down": true },
            { "t": "pointer", "x": 10, "y": 20, "buttons": 4 },
            { "t": "wheel", "dx": 0, "dy": -2 },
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
            (DesktopEvent::Bell, json!({ "kind": "bell" })),
            (
                DesktopEvent::ResizeSupported,
                json!({ "kind": "resizeSupported" }),
            ),
            (
                DesktopEvent::ResizeRejected,
                json!({ "kind": "resizeRejected" }),
            ),
            (
                DesktopEvent::Closed { reason: None },
                json!({ "kind": "closed", "reason": null }),
            ),
        ];
        for (event, expected) in cases {
            assert_eq!(serde_json::to_value(event).unwrap(), expected);
        }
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
    }
}
