//! Telnet sessions: a plain TCP stream, optionally reached through a proxy, a port
//! knock or SSH jump hosts, carrying RFC 854 into a terminal.

mod login;
mod protocol;

use std::collections::HashMap;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};

use serde::Deserialize;
use tauri::async_runtime::JoinHandle;
use tauri::{AppHandle, Manager, State};
use tokio::io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt};
use tokio::sync::mpsc;

use crate::connect_cancel::ConnectCancels;
use crate::error::AppError;
use crate::knock::KnockSpec;
use crate::known_hosts::KnownHostsStore;
use crate::proxy::ProxySpec;
use crate::ssh::auth_prompt::{AuthAsk, Hop, PendingPrompts};
use crate::ssh::client::{emit_step, HopRoute, JumpHostConnect, Progress};
use crate::ssh::target::{self, Target, TargetAt};
use crate::terminal_output::{emit_closed, emit_output, TerminalOutputs};

use login::AutoLogin;
use protocol::{local_echo, Telnet};

const READ_BUFFER: usize = 16 * 1024;
/// On the Telnet port the client opens the negotiation itself, as BSD telnet does; on any
/// other port it stays quiet, since that is often a raw TCP console that would print the bytes.
const TELNET_PORT: u16 = 23;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TelnetOpenOptions {
    pub host: String,
    pub port: u16,
    #[serde(default)]
    pub username: Option<String>,
    #[serde(default)]
    pub password: Option<String>,
    pub cols: u16,
    pub rows: u16,
    /// The app sends null while the host follows the server.
    #[serde(default)]
    pub local_echo: Option<LocalEcho>,
}

/// Whether the client shows what the user types itself.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum LocalEcho {
    /// Always echo: for a device that claims to echo but does not.
    On,
    /// Never echo: for a raw console port that echoes by itself without negotiating.
    Off,
    /// Echo until the server says it echoes (RFC 857). Unknown values land here too.
    #[default]
    #[serde(other)]
    Auto,
}

impl LocalEcho {
    fn shows(self, negotiated: bool) -> bool {
        match self {
            Self::Auto => negotiated,
            Self::On => true,
            Self::Off => false,
        }
    }
}

enum Outgoing {
    /// What the user typed, still to be encoded.
    Input(Vec<u8>),
    Resize(u16, u16),
    /// Negotiation replies and sign-in answers, already encoded.
    Encoded(Vec<u8>),
}

/// The protocol state both halves of a session touch: the reader parses and
/// answers prompts, the writer encodes input. Never held across an await.
struct Shared {
    telnet: Telnet,
    login: AutoLogin,
    local_echo: LocalEcho,
}

impl Shared {
    fn new(
        (cols, rows): (u16, u16),
        username: Option<String>,
        password: Option<String>,
        local_echo: LocalEcho,
    ) -> Self {
        Self {
            telnet: Telnet::new(cols, rows),
            login: AutoLogin::new(username, password),
            local_echo,
        }
    }

    /// What to send, and what to show in the terminal for it while the client echoes.
    fn encode(&mut self, outgoing: Outgoing) -> (Vec<u8>, Vec<u8>) {
        match outgoing {
            Outgoing::Input(data) => {
                self.login.on_input(&data);
                let shown = if self.local_echo.shows(self.telnet.echoes_locally()) {
                    local_echo(&data)
                } else {
                    Vec::new()
                };
                (self.telnet.encode_input(&data), shown)
            }
            Outgoing::Resize(cols, rows) => (self.telnet.resize(cols, rows), Vec::new()),
            Outgoing::Encoded(bytes) => (bytes, Vec::new()),
        }
    }
}

/// Carries the session until it ends; true when the server closed it.
///
/// Reading and writing run side by side, so a large paste into a server that echoes
/// it cannot stall: a writer waiting on the server never stops the reader draining it.
async fn pump(
    stream: impl AsyncRead + AsyncWrite + Unpin,
    shared: Shared,
    sender: mpsc::UnboundedSender<Outgoing>,
    mut outgoing: mpsc::UnboundedReceiver<Outgoing>,
    output: impl Fn(&[u8]),
) -> bool {
    let shared = Mutex::new(shared);
    let lock = || shared.lock().unwrap_or_else(|e| e.into_inner());
    let output = &output;
    let (mut reader, mut writer) = tokio::io::split(stream);
    let read = async {
        let mut buf = vec![0u8; READ_BUFFER];
        loop {
            let n = match reader.read(&mut buf).await {
                Ok(0) => return true,
                Ok(n) => n,
                Err(_) => return false,
            };
            let reply = {
                let mut shared = lock();
                let received = shared.telnet.receive(&buf[..n]);
                if !received.output.is_empty() {
                    output(&received.output);
                }
                let mut reply = received.reply;
                if let Some(answer) = shared.login.on_output(&received.output) {
                    reply.extend(shared.telnet.encode_input(answer.as_bytes()));
                }
                reply
            };
            if !reply.is_empty() {
                let _ = sender.send(Outgoing::Encoded(reply));
            }
        }
    };
    let write = async {
        while let Some(next) = outgoing.recv().await {
            let (bytes, shown) = lock().encode(next);
            if !shown.is_empty() {
                output(&shown);
            }
            if bytes.is_empty() {
                continue;
            }
            if writer.write_all(&bytes).await.is_err() || writer.flush().await.is_err() {
                return false;
            }
        }
        true
    };
    tokio::select! {
        clean = read => clean,
        clean = write => clean,
    }
}

struct Entry {
    id: u64,
    outgoing: mpsc::UnboundedSender<Outgoing>,
    task: JoinHandle<()>,
}

#[derive(Default)]
pub struct TelnetSessions {
    entries: Mutex<HashMap<String, Entry>>,
    next: AtomicU64,
}

impl TelnetSessions {
    fn entries(&self) -> std::sync::MutexGuard<'_, HashMap<String, Entry>> {
        self.entries.lock().unwrap_or_else(|e| e.into_inner())
    }

    fn send(&self, session_id: &str, outgoing: Outgoing) -> Result<(), AppError> {
        let entries = self.entries();
        let entry = entries.get(session_id).ok_or("Telnet session not found")?;
        entry
            .outgoing
            .send(outgoing)
            .map_err(|_| "Telnet session closed".into())
    }

    /// Removes the session; with `only`, just the open that `only` names, so a
    /// finished old connection never tears down the one that replaced it.
    fn remove(&self, session_id: &str, only: Option<u64>) {
        let mut entries = self.entries();
        if only.is_some_and(|id| entries.get(session_id).map(|e| e.id) != Some(id)) {
            return;
        }
        if let Some(entry) = entries.remove(session_id) {
            entry.task.abort();
        }
    }

    pub fn close_all(&self) {
        for (_, entry) in self.entries().drain() {
            entry.task.abort();
        }
    }
}

#[allow(clippy::too_many_arguments)]
#[tauri::command]
pub async fn telnet_connect(
    app: AppHandle,
    sessions: State<'_, TelnetSessions>,
    cancels: State<'_, ConnectCancels>,
    known_hosts: State<'_, Arc<KnownHostsStore>>,
    pending_prompts: State<'_, Arc<PendingPrompts>>,
    session_id: String,
    options: TelnetOpenOptions,
    jump_hosts: Option<Vec<JumpHostConnect>>,
    proxy: Option<ProxySpec>,
    knock: Option<KnockSpec>,
) -> Result<(), AppError> {
    let attempt = cancels.begin(&session_id);
    // A reconnect: devices often allow a single Telnet session, so the old one goes first.
    sessions.remove(&session_id, None);
    let TelnetOpenOptions {
        host,
        port,
        username,
        password,
        cols,
        rows,
        local_echo,
    } = options;
    let ask = AuthAsk::via_app(
        app.clone(),
        "ssh-auth-prompt",
        session_id.clone(),
        Hop::target(&host, port),
        Arc::clone(&*pending_prompts),
    );
    let step = |kind, detail: String| emit_step(&app, &session_id, kind, detail);
    let progress = Progress {
        ask: Some(&ask),
        step: &step,
    };
    let jumps = jump_hosts.unwrap_or_default();
    let user = username.clone().unwrap_or_default();
    let to = Target {
        label: "Telnet server",
        host: &host,
        port,
        user: &user,
        at: TargetAt::Address,
    };
    // Boxed: Android builds this command's future on the WebView's ~1 MB JavaBridge stack.
    let (stream, _redial, hops) = attempt
        .run(Box::pin(target::open(
            &jumps,
            HopRoute { proxy, knock },
            &known_hosts,
            &progress,
            to,
            false,
        )))
        .await?;
    let stream = stream.ok_or("Could not reach the Telnet server")?;
    let local_echo = local_echo.unwrap_or_default();
    let mut shared = Shared::new((cols, rows), username, password, local_echo);
    let (sender, receiver) = mpsc::unbounded_channel();
    if port == TELNET_PORT {
        let _ = sender.send(Outgoing::Encoded(shared.telnet.start()));
    }
    let id = sessions.next.fetch_add(1, Ordering::Relaxed);
    let mut entries = sessions.entries();
    if let Some(cancelled) = attempt.cancelled() {
        return Err(cancelled);
    }
    // The banner and login prompt arrive before the terminal has subscribed; the
    // terminal releases them with `local_ready`, as for a local shell.
    app.state::<TerminalOutputs>().gate(&session_id);
    let (owner, closing, replies) = (app.clone(), session_id.clone(), sender.clone());
    let task = tauri::async_runtime::spawn(async move {
        let _hops = hops;
        let output = |data: &[u8]| emit_output(&owner, &closing, data);
        let clean = pump(stream, shared, replies, receiver, output).await;
        emit_closed(&owner, &closing, clean);
        owner.state::<TelnetSessions>().remove(&closing, Some(id));
    });
    let entry = Entry {
        id,
        outgoing: sender,
        task,
    };
    if let Some(old) = entries.insert(session_id, entry) {
        old.task.abort();
    }
    Ok(())
}

#[tauri::command]
pub fn telnet_write(
    sessions: State<'_, TelnetSessions>,
    session_id: String,
    data: Vec<u8>,
) -> Result<(), AppError> {
    sessions.send(&session_id, Outgoing::Input(data))
}

#[tauri::command]
pub fn telnet_resize(
    sessions: State<'_, TelnetSessions>,
    session_id: String,
    cols: u16,
    rows: u16,
) -> Result<(), AppError> {
    sessions.send(&session_id, Outgoing::Resize(cols, rows))
}

#[tauri::command]
pub fn telnet_disconnect(
    sessions: State<'_, TelnetSessions>,
    cancels: State<'_, ConnectCancels>,
    outputs: State<'_, TerminalOutputs>,
    session_id: String,
    reconnecting: Option<bool>,
) -> Result<(), AppError> {
    let reconnecting = reconnecting.unwrap_or(false);
    cancels.close(&session_id, reconnecting);
    sessions.remove(&session_id, None);
    // Output held for a terminal that never attached would otherwise stay until exit.
    if !reconnecting {
        outputs.remove(&session_id);
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Mutex as StdMutex;
    use tokio::io::duplex;

    fn session(
        username: Option<&str>,
        password: Option<&str>,
    ) -> (
        Shared,
        mpsc::UnboundedSender<Outgoing>,
        mpsc::UnboundedReceiver<Outgoing>,
    ) {
        let shared = Shared::new(
            (80, 24),
            username.map(Into::into),
            password.map(Into::into),
            LocalEcho::Auto,
        );
        let (sender, receiver) = mpsc::unbounded_channel();
        (shared, sender, receiver)
    }

    async fn read_until(server: &mut (impl AsyncRead + Unpin), want: &[u8]) -> Vec<u8> {
        let mut got = Vec::new();
        let mut buf = [0u8; 256];
        while !got.ends_with(want) {
            let n = server.read(&mut buf).await.unwrap();
            assert!(n > 0, "closed before {want:?}; got {got:?}");
            got.extend_from_slice(&buf[..n]);
        }
        got
    }

    #[tokio::test]
    async fn signs_in_answers_negotiation_and_reports_a_clean_close() {
        let (client, mut server) = duplex(1024);
        let (shared, sender, receiver) = session(Some("admin"), Some("pw"));
        let seen = Arc::new(StdMutex::new(Vec::new()));
        let sink = Arc::clone(&seen);
        let run = tokio::spawn(pump(client, shared, sender, receiver, move |d: &[u8]| {
            sink.lock().unwrap().extend_from_slice(d)
        }));

        server
            .write_all(&[protocol::IAC, 253, 31, b'U', b's', b'e', b'r', b':', b' '])
            .await
            .unwrap();
        let got = read_until(&mut server, b"admin\r\0").await;
        assert!(got.starts_with(&[protocol::IAC, 251, 31]), "{got:?}");
        server.write_all(b"\r\nPassword: ").await.unwrap();
        read_until(&mut server, b"pw\r\0").await;
        server.write_all(b"\r\nOLT#").await.unwrap();
        drop(server);

        assert!(run.await.unwrap(), "EOF from the server is a clean close");
        assert_eq!(&*seen.lock().unwrap(), b"User: \r\nPassword: \r\nOLT#");
    }

    #[tokio::test]
    async fn typing_stops_the_sign_in_and_input_is_encoded() {
        let (client, mut server) = duplex(1024);
        let (shared, sender, receiver) = session(Some("admin"), None);
        let input = sender.clone();
        let run = tokio::spawn(pump(client, shared, sender, receiver, |_: &[u8]| {}));

        input.send(Outgoing::Input(b"guest\r".to_vec())).unwrap();
        read_until(&mut server, b"guest\r\0").await;
        server.write_all(b"login: ").await.unwrap();
        input.send(Outgoing::Input(vec![protocol::IAC])).unwrap();
        let got = read_until(&mut server, &[protocol::IAC, protocol::IAC]).await;
        assert_eq!(got, [protocol::IAC, protocol::IAC], "no user name was sent");
        drop(server);
        run.await.unwrap();
    }

    #[tokio::test]
    async fn a_large_paste_into_an_echoing_server_does_not_stall() {
        // The pipe holds far less than the paste, so the client must keep reading the
        // echo while its write is still waiting on the server.
        let (client, server) = duplex(64);
        let (shared, sender, receiver) = session(None, None);
        let input = sender.clone();
        let run = tokio::spawn(pump(client, shared, sender, receiver, |_: &[u8]| {}));
        let paste = vec![b'x'; 64 * 1024];
        input.send(Outgoing::Input(paste.clone())).unwrap();

        let (mut from_client, mut to_client) = tokio::io::split(server);
        let echo = tokio::spawn(async move {
            let mut buf = [0u8; 16];
            let mut total = 0;
            while total < paste.len() {
                let n = from_client.read(&mut buf).await.unwrap();
                to_client.write_all(&buf[..n]).await.unwrap();
                total += n;
            }
        });
        tokio::time::timeout(std::time::Duration::from_secs(10), echo)
            .await
            .expect("the echo stalled")
            .unwrap();
        drop(input);
        run.abort();
    }

    #[tokio::test]
    async fn the_client_echoes_until_the_server_takes_over() {
        let (client, mut server) = duplex(1024);
        let (shared, sender, receiver) = session(None, None);
        let input = sender.clone();
        let seen = Arc::new(StdMutex::new(Vec::new()));
        let sink = Arc::clone(&seen);
        let run = tokio::spawn(pump(client, shared, sender, receiver, move |d: &[u8]| {
            sink.lock().unwrap().extend_from_slice(d)
        }));

        input.send(Outgoing::Input(b"ls\r".to_vec())).unwrap();
        read_until(&mut server, b"ls\r\0").await;
        assert_eq!(&*seen.lock().unwrap(), b"ls\r\n");

        server.write_all(&[protocol::IAC, 251, 1]).await.unwrap();
        read_until(&mut server, &[protocol::IAC, 253, 1]).await;
        input.send(Outgoing::Input(b"pw".to_vec())).unwrap();
        read_until(&mut server, b"pw").await;
        assert_eq!(&*seen.lock().unwrap(), b"ls\r\n", "the server echoes now");
        drop(server);
        run.await.unwrap();
    }

    fn shown_for(local_echo: LocalEcho, server_echoes: bool) -> Vec<u8> {
        let mut shared = Shared::new((80, 24), None, None, local_echo);
        if server_echoes {
            shared.telnet.receive(&[protocol::IAC, 251, 1]);
        }
        shared.encode(Outgoing::Input(b"ls\r".to_vec())).1
    }

    #[test]
    fn the_local_echo_setting_overrides_the_negotiation() {
        assert_eq!(shown_for(LocalEcho::Auto, false), b"ls\r\n");
        assert!(shown_for(LocalEcho::Auto, true).is_empty());
        // A raw console that echoes by itself and never says so.
        assert!(shown_for(LocalEcho::Off, false).is_empty());
        // A device that claims to echo and does not.
        assert_eq!(shown_for(LocalEcho::On, true), b"ls\r\n");
    }

    #[test]
    fn the_local_echo_setting_reads_on_off_and_falls_back_to_auto() {
        let read = |extra: &str| {
            let json = format!(r#"{{"host":"h","port":23,"cols":80,"rows":24{extra}}}"#);
            serde_json::from_str::<TelnetOpenOptions>(&json)
                .unwrap()
                .local_echo
                .unwrap_or_default()
        };
        assert_eq!(read(r#","localEcho":"on""#), LocalEcho::On);
        assert_eq!(read(r#","localEcho":"off""#), LocalEcho::Off);
        assert_eq!(read(""), LocalEcho::Auto);
        assert_eq!(read(r#","localEcho":null"#), LocalEcho::Auto);
        assert_eq!(read(r#","localEcho":"sideways""#), LocalEcho::Auto);
    }

    #[tokio::test]
    async fn resize_sends_naws_once_the_server_asked_for_it() {
        let (client, mut server) = duplex(1024);
        let (shared, sender, receiver) = session(None, None);
        let input = sender.clone();
        let run = tokio::spawn(pump(client, shared, sender, receiver, |_: &[u8]| {}));
        server.write_all(&[protocol::IAC, 253, 31]).await.unwrap();
        read_until(&mut server, &[0, 80, 0, 24, protocol::IAC, 240]).await;
        input.send(Outgoing::Resize(120, 50)).unwrap();
        read_until(&mut server, &[0, 120, 0, 50, protocol::IAC, 240]).await;
        drop(server);
        run.await.unwrap();
    }
}
