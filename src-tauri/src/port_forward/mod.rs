mod bind;
pub(crate) mod keepalive;
pub(crate) mod pipe;
pub mod poller;
pub mod socks;
#[cfg(test)]
pub(crate) mod test_ssh;
pub mod tunnel;

use crate::error::{AppError, Classify, ErrorCode};
use crate::ssh::live_cells::read_cell;
use crate::ssh::session::SessionHandle;
use crate::storage::config::TunnelType;
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;
use tauri::{AppHandle, Emitter};
use tokio::sync::Mutex;
use tokio_util::sync::CancellationToken;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case", tag = "type")]
pub enum TunnelOrigin {
    Auto,
    /// Detected and forwarded by the user: ends with the remote listener, like `Auto`.
    Detected,
    AdHoc,
    Rule {
        rule_id: String,
        rule_name: String,
    },
}

impl TunnelOrigin {
    pub(crate) fn follows_listener(&self) -> bool {
        matches!(self, Self::Auto | Self::Detected)
    }
}

/// What a host does with the ports its server starts listening on.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum DetectedPortsMode {
    Off,
    Ask,
    /// Forward the listed ports only.
    Selected,
    Auto,
}

/// A host's mode, with the port ranges `Selected` forwards.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DetectPolicy {
    pub mode: DetectedPortsMode,
    pub ports: Vec<(u16, u16)>,
}

impl From<DetectedPortsMode> for DetectPolicy {
    fn from(mode: DetectedPortsMode) -> Self {
        Self::new(mode, Vec::new())
    }
}

impl DetectPolicy {
    pub fn new(mode: DetectedPortsMode, ports: Vec<(u16, u16)>) -> Self {
        Self { mode, ports }
    }

    fn is_automatic(&self) -> bool {
        matches!(
            self.mode,
            DetectedPortsMode::Selected | DetectedPortsMode::Auto
        )
    }

    /// Whether an automatic tunnel to `port` outlives a switch to this policy.
    fn keeps(&self, port: u16) -> bool {
        self.mode == DetectedPortsMode::Auto || self.forwards(port)
    }

    /// A port the user listed is forwarded even where `Auto` would skip it.
    pub(crate) fn forwards(&self, port: u16) -> bool {
        match self.mode {
            DetectedPortsMode::Auto => poller::is_forwardable(port),
            DetectedPortsMode::Selected => {
                self.ports.iter().any(|&(lo, hi)| (lo..=hi).contains(&port))
            }
            DetectedPortsMode::Off | DetectedPortsMode::Ask => false,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum TunnelState {
    Active,
    Error(String),
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ActiveTunnel {
    pub id: String,
    pub tunnel_type: TunnelType,
    pub local_port: u16,
    pub remote_port: u16,
    pub remote_host: String,
    /// Listener address: on the server for remote tunnels, on this machine otherwise
    #[serde(default)]
    pub bind_host: Option<String>,
    /// Remote/local tunnels: final target host
    #[serde(default)]
    pub target_host: Option<String>,
    pub origin: TunnelOrigin,
    pub state: TunnelState,
    #[serde(default)]
    pub bytes_transferred: u64,
    /// Far end of a local forward: `None` means unknown, not "nothing listening".
    #[serde(default)]
    pub remote_listening: Option<bool>,
}

/// Cleanup metadata needed to cancel a remote forward on the SSH server.
pub(crate) struct RemoteCleanup {
    pub(crate) bind_host: String,
    pub(crate) remote_port: u16,
    pub(crate) handle: SessionHandle,
    pub(crate) routes: RemoteRouteMap,
}

/// Internal tunnel entry — wraps `ActiveTunnel` with its cancellation token and bytes counter.
pub(crate) struct TunnelEntry {
    pub(crate) tunnel: ActiveTunnel,
    pub(crate) _cancel: CancellationToken,
    pub(crate) bytes: Arc<AtomicU64>,
    pub(crate) remote_cleanup: Option<RemoteCleanup>,
}

pub(crate) struct SessionPfState {
    pub(crate) tunnels: Vec<TunnelEntry>,
    pub(crate) detect: DetectPolicy,
    /// The user stopped automatic forwarding until the host's last terminal closes.
    pub(crate) paused: bool,
    pub(crate) poller_cancel: Option<CancellationToken>,
    /// Ports the user has manually closed — poller won't re-open them.
    pub(crate) suppressed_ports: HashSet<u16>,
    /// Listeners seen by the last successful poll, before IGNORED_PORTS is
    /// applied: that list gates auto-forwarding only, never liveness.
    pub(crate) detected_ports: Option<HashSet<u16>>,
    /// Terminal whose SSH handle currently backs this host's poller + tunnels.
    /// When it disconnects (and siblings remain) the forwards are rebound onto a
    /// surviving terminal's handle. `None` until the first poller/tunnel.
    pub(crate) owner_session: Option<String>,
}

impl SessionPfState {
    pub(crate) fn new(owner_session: Option<String>, detect: impl Into<DetectPolicy>) -> Self {
        Self {
            tunnels: Vec::new(),
            detect: detect.into(),
            paused: false,
            poller_cancel: None,
            suppressed_ports: HashSet::new(),
            detected_ports: None,
            owner_session,
        }
    }

    /// Returns the automatic tunnels the new policy ends, for cancelling.
    pub(crate) fn switch_policy(&mut self, policy: DetectPolicy) -> Vec<TunnelEntry> {
        self.paused &= policy.is_automatic();
        let closed = self.take_automatic(|port| !policy.keeps(port));
        self.detect = policy;
        closed
    }

    fn take_automatic(&mut self, which: impl Fn(u16) -> bool) -> Vec<TunnelEntry> {
        poller::take_tunnels(self, |t| {
            matches!(t.origin, TunnelOrigin::Auto) && which(t.remote_port)
        })
    }
}

/// Terminals still attached to a host key.
pub(crate) async fn attached_sessions(
    session_keys: &Mutex<HashMap<String, String>>,
    key: &str,
) -> Vec<String> {
    session_keys
        .lock()
        .await
        .iter()
        .filter(|(_, v)| v.as_str() == key)
        .map(|(k, _)| k.clone())
        .collect()
}

/// Event targets for a host: its terminals, or the key itself when the last one
/// has already detached, so a final clearing event still reaches the panel.
pub(crate) async fn event_targets_for_key(
    session_keys: &Mutex<HashMap<String, String>>,
    key: &str,
) -> Vec<String> {
    let live = attached_sessions(session_keys, key).await;
    if live.is_empty() {
        vec![key.to_string()]
    } else {
        live
    }
}

/// Fan a host's shared port-forward state out to every terminal of that host.
pub(crate) async fn emit_state_for(
    sessions: &Mutex<HashMap<String, SessionPfState>>,
    session_keys: &Mutex<HashMap<String, String>>,
    app: &AppHandle,
    key: &str,
) {
    let state = {
        let sessions = sessions.lock().await;
        keepalive::sync(&sessions);
        PfSessionState::of(sessions.get(key))
    };
    for session_id in event_targets_for_key(session_keys, key).await {
        let _ = app.emit(
            "pf-state-changed",
            PfStatePayload {
                session_id,
                state: state.clone(),
            },
        );
    }
}

/// False when another terminal of the host already claimed it. Check and insert
/// must share one lock hold — terminals of a host reconnect concurrently.
async fn claim_key(
    sessions: &Mutex<HashMap<String, SessionPfState>>,
    key: &str,
    owner: &str,
) -> bool {
    let mut sessions = sessions.lock().await;
    if sessions.contains_key(key) {
        return false;
    }
    sessions.insert(
        key.to_string(),
        SessionPfState::new(Some(owner.to_string()), DetectedPortsMode::Off),
    );
    true
}

#[derive(Debug)]
pub enum ForwardError {
    PortInUse(u16, u8),
    BindAddressUnavailable(String),
    Io(std::io::Error),
    Ssh(russh::Error),
}

impl std::fmt::Display for ForwardError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::PortInUse(port, attempts) => {
                write!(f, "Port {port} already in use after {attempts} attempts")
            }
            Self::BindAddressUnavailable(address) => {
                write!(f, "{address} is not an address of this machine")
            }
            Self::Io(e) => write!(f, "IO error: {e}"),
            Self::Ssh(e) => write!(f, "SSH error: {e}"),
        }
    }
}

impl From<std::io::Error> for ForwardError {
    fn from(e: std::io::Error) -> Self {
        Self::Io(e)
    }
}

impl From<russh::Error> for ForwardError {
    fn from(e: russh::Error) -> Self {
        Self::Ssh(e)
    }
}

impl Classify for ForwardError {
    fn error_code(&self) -> Option<ErrorCode> {
        match self {
            Self::PortInUse(..) => Some(ErrorCode::PortInUse),
            Self::BindAddressUnavailable(_) => Some(ErrorCode::BindAddressUnavailable),
            Self::Io(e) => e.error_code(),
            // The only global request a tunnel sends is `tcpip-forward`.
            Self::Ssh(russh::Error::RequestDenied) => Some(ErrorCode::RemoteForwardDenied),
            Self::Ssh(e) => e.error_code(),
        }
    }

    fn error_params(&self) -> Vec<(&'static str, String)> {
        match self {
            Self::PortInUse(port, attempts) => {
                vec![
                    ("port", port.to_string()),
                    ("attempts", attempts.to_string()),
                ]
            }
            Self::BindAddressUnavailable(address) => vec![("address", address.clone())],
            _ => Vec::new(),
        }
    }
}

impl From<ForwardError> for AppError {
    fn from(e: ForwardError) -> Self {
        AppError::classified(&e)
    }
}

/// Sent on every state change.
#[derive(Clone, Serialize)]
pub(crate) struct PfStatePayload {
    pub(crate) session_id: String,
    #[serde(flatten)]
    pub(crate) state: PfSessionState,
}

/// Returned by `pf_get_state` command for initial load.
#[derive(Clone, Default, Serialize)]
pub struct PfSessionState {
    pub tunnels: Vec<ActiveTunnel>,
    pub suppressed_ports: Vec<u16>,
    /// Ports listed for the user to forward, not opened automatically.
    pub detected_ports: Vec<u16>,
    /// `None` once the host has no live session.
    pub detect_mode: Option<DetectedPortsMode>,
    pub paused: bool,
}

impl PfSessionState {
    fn of(state: Option<&SessionPfState>) -> Self {
        state.map_or_else(Self::default, |s| Self {
            tunnels: snapshot_tunnels(s),
            suppressed_ports: s.suppressed_ports.iter().copied().collect(),
            detected_ports: poller::undecided_ports(s),
            detect_mode: Some(s.detect.mode),
            paused: s.paused,
        })
    }
}

/// Route entry used by the SSH client handler when a remote-forwarded connection arrives.
#[derive(Clone)]
pub struct RemoteRoute {
    pub target_host: String,
    pub target_port: u16,
    pub bytes: Arc<AtomicU64>,
}

/// Shared remote-forward route table for one SSH session.
pub type RemoteRouteMap = Arc<Mutex<HashMap<(String, u16), RemoteRoute>>>;

pub struct PortForwardManager {
    /// Port-forward state, keyed by `pf_key` (the connection id) so all terminals
    /// of the same host share one set of tunnels — not one per terminal.
    pub(crate) sessions: Arc<Mutex<HashMap<String, SessionPfState>>>,
    /// `session_id` (terminal) -> `pf_key` (host). Lets us translate the
    /// per-terminal ids the frontend speaks into the shared host key, and fan
    /// state events back out to every live terminal of a host.
    pub(crate) session_keys: Arc<Mutex<HashMap<String, String>>>,
    pub(crate) app: AppHandle,
}

impl PortForwardManager {
    pub fn new(app: AppHandle) -> Self {
        Self {
            sessions: Arc::new(Mutex::new(HashMap::new())),
            session_keys: Arc::new(Mutex::new(HashMap::new())),
            app,
        }
    }

    /// Register a terminal under its host key. `connection_id` empty → the
    /// terminal is its own host (no sharing).
    pub async fn register_session(&self, session_id: &str, connection_id: &str) {
        let key = if connection_id.is_empty() {
            session_id.to_string()
        } else {
            connection_id.to_string()
        };
        self.session_keys
            .lock()
            .await
            .insert(session_id.to_string(), key);
    }

    /// Translate a terminal `session_id` into its host `pf_key` (falls back to
    /// the id itself for unregistered sessions).
    pub(crate) async fn key_of(&self, session_id: &str) -> String {
        self.session_keys
            .lock()
            .await
            .get(session_id)
            .cloned()
            .unwrap_or_else(|| session_id.to_string())
    }

    pub async fn get_session_state(&self, session_id: &str) -> PfSessionState {
        let key = self.key_of(session_id).await;
        let sessions = self.sessions.lock().await;
        PfSessionState::of(sessions.get(&key))
    }

    pub async fn list_tunnels(&self, session_id: &str) -> Vec<ActiveTunnel> {
        let key = self.key_of(session_id).await;
        let sessions = self.sessions.lock().await;
        sessions.get(&key).map(snapshot_tunnels).unwrap_or_default()
    }

    /// The terminal whose connection backs the host's forwards, else `session_id` itself.
    pub async fn owner_of(&self, session_id: &str) -> String {
        let key = self.key_of(session_id).await;
        let sessions = self.sessions.lock().await;
        sessions
            .get(&key)
            .and_then(|s| s.owner_session.clone())
            .unwrap_or_else(|| session_id.to_string())
    }

    /// `handle` must be `session_id`'s own: that terminal becomes the host's owner.
    pub async fn set_detect_policy(
        &self,
        session_id: &str,
        policy: DetectPolicy,
        handle: SessionHandle,
    ) {
        let enabled = policy.mode != DetectedPortsMode::Off;
        let key = self.key_of(session_id).await;
        let persisted = match saved_connection(&key, session_id).filter(|_| enabled) {
            Some(cid) => {
                crate::storage::config::load_pf_suppressed_ports(cid).unwrap_or_else(|e| {
                    eprintln!("pf_suppressed_ports: {e}");
                    Default::default()
                })
            }
            None => Default::default(),
        };
        let mut sessions = self.sessions.lock().await;
        let state = sessions
            .entry(key.clone())
            .or_insert_with(|| SessionPfState::new(None, DetectedPortsMode::Off));

        if policy == state.detect {
            return;
        }

        let closed = state.switch_policy(policy);
        if enabled {
            state.suppressed_ports.extend(persisted);
            state.owner_session = Some(session_id.to_string());
        } else {
            state.detected_ports = None;
        }
        self.restart_poller(&key, state, handle);
        drop(sessions);
        closed.iter().for_each(cancel_entry);
        self.emit_state_for_key(&key).await;
    }

    /// Replaces the host's poller, or just stops it when detection is off. A new
    /// poller handles every port already open as newly opened.
    fn restart_poller(&self, key: &str, state: &mut SessionPfState, handle: SessionHandle) {
        if let Some(cancel) = state.poller_cancel.take() {
            cancel.cancel();
        }
        if state.detect.mode == DetectedPortsMode::Off {
            return;
        }
        let cancel = CancellationToken::new();
        state.poller_cancel = Some(cancel.clone());
        tokio::spawn(poller::start_poller(
            key.to_string(),
            handle,
            Arc::clone(&self.sessions),
            Arc::clone(&self.session_keys),
            self.app.clone(),
            cancel,
        ));
    }

    /// Pausing closes the host's automatic tunnels and opens no more until resumed.
    /// `handle` must be the owner's.
    pub async fn set_paused(&self, session_id: &str, paused: bool, handle: SessionHandle) {
        let key = self.key_of(session_id).await;
        let closed = {
            let mut sessions = self.sessions.lock().await;
            let Some(state) = sessions.get_mut(&key) else {
                return;
            };
            if state.paused == paused || !state.detect.is_automatic() {
                return;
            }
            state.paused = paused;
            if paused {
                state.take_automatic(|_| true)
            } else {
                self.restart_poller(&key, state, handle);
                Vec::new()
            }
        };
        closed.iter().for_each(cancel_entry);
        self.emit_state_for_key(&key).await;
    }

    /// Forward a detected port, or re-open a suppressed one.
    pub async fn forward_detected_port(
        &self,
        session_id: &str,
        handle: SessionHandle,
        port: u16,
    ) -> Result<ActiveTunnel, ForwardError> {
        let key = self.key_of(session_id).await;
        let origin = {
            let sessions = self.sessions.lock().await;
            let state = sessions.get(&key);
            if let Some(open) = state.and_then(|s| poller::detected_tunnel(s, port)) {
                return Ok(open.clone());
            }
            state.map_or(TunnelOrigin::Auto, |s| poller::forward_origin(s, port))
        };
        self.open_local_tunnel(
            session_id,
            handle,
            bind::LOOPBACK.into(),
            port,
            port,
            "127.0.0.1".into(),
            origin,
        )
        .await
    }

    pub async fn open_local_tunnel(
        &self,
        session_id: &str,
        handle: SessionHandle,
        bind_host: String,
        local_port: u16,
        remote_port: u16,
        remote_host: String,
        origin: TunnelOrigin,
    ) -> Result<ActiveTunnel, ForwardError> {
        let cancel = CancellationToken::new();
        let (bound_port, bytes) = tunnel::create_tunnel(
            Arc::clone(&handle),
            &bind_host,
            local_port,
            remote_port,
            &remote_host,
            cancel.clone(),
        )
        .await?;

        let tunnel = ActiveTunnel {
            id: uuid::Uuid::new_v4().to_string(),
            tunnel_type: TunnelType::Local,
            local_port: bound_port,
            remote_port: tunnel::target_port(&remote_host, remote_port),
            remote_host,
            bind_host: Some(bind_host),
            target_host: None,
            origin,
            state: TunnelState::Active,
            bytes_transferred: 0,
            remote_listening: None,
        };

        let entry = TunnelEntry {
            tunnel: tunnel.clone(),
            _cancel: cancel,
            bytes,
            remote_cleanup: None,
        };

        let key = self.key_of(session_id).await;
        let unsuppressed;
        {
            let mut sessions = self.sessions.lock().await;
            let state = sessions
                .entry(key.clone())
                .or_insert_with(|| SessionPfState::new(None, DetectedPortsMode::Off));
            unsuppressed = state.suppressed_ports.remove(&remote_port);
            state.tunnels.push(entry);
            state
                .owner_session
                .get_or_insert_with(|| session_id.to_string());
        }
        if unsuppressed {
            persist_suppressed(&key, session_id, remote_port, false);
        }

        self.emit_state_for_key(&key).await;
        Ok(tunnel)
    }

    pub async fn open_remote_tunnel(
        &self,
        session_id: &str,
        handle: SessionHandle,
        routes: RemoteRouteMap,
        bind_host: String,
        remote_port: u16,
        target_host: String,
        local_port: u16,
        origin: TunnelOrigin,
    ) -> Result<ActiveTunnel, ForwardError> {
        let bytes = Arc::new(AtomicU64::new(0));

        let route = RemoteRoute {
            target_host: target_host.clone(),
            target_port: local_port,
            bytes: Arc::clone(&bytes),
        };

        // Register route BEFORE sending tcpip_forward to avoid a race.
        {
            let mut map = routes.lock().await;
            map.insert((bind_host.clone(), remote_port), route);
        }

        match read_cell(&handle)
            .tcpip_forward(&bind_host, remote_port as u32)
            .await
        {
            Ok(_) => {}
            Err(e) => {
                // Roll back route registration on failure.
                routes
                    .lock()
                    .await
                    .remove(&(bind_host.clone(), remote_port));
                return Err(ForwardError::Ssh(e));
            }
        }

        let tunnel = ActiveTunnel {
            id: uuid::Uuid::new_v4().to_string(),
            tunnel_type: TunnelType::Remote,
            local_port,
            remote_port,
            remote_host: target_host.clone(),
            bind_host: Some(bind_host.clone()),
            target_host: Some(target_host),
            origin,
            state: TunnelState::Active,
            bytes_transferred: 0,
            remote_listening: None,
        };

        let cancel = CancellationToken::new();
        let entry = TunnelEntry {
            tunnel: tunnel.clone(),
            _cancel: cancel,
            bytes,
            remote_cleanup: Some(RemoteCleanup {
                bind_host: bind_host.clone(),
                remote_port,
                handle: Arc::clone(&handle),
                routes,
            }),
        };

        let key = self.key_of(session_id).await;
        {
            let mut sessions = self.sessions.lock().await;
            let state = sessions
                .entry(key.clone())
                .or_insert_with(|| SessionPfState::new(None, DetectedPortsMode::Off));
            state.tunnels.push(entry);
            state
                .owner_session
                .get_or_insert_with(|| session_id.to_string());
        }

        self.emit_state_for_key(&key).await;
        Ok(tunnel)
    }

    pub async fn open_dynamic_tunnel(
        &self,
        session_id: &str,
        handle: SessionHandle,
        bind_host: String,
        local_port: u16,
        origin: TunnelOrigin,
    ) -> Result<ActiveTunnel, ForwardError> {
        let cancel = CancellationToken::new();
        let (bound_port, bytes) =
            socks::create_socks_tunnel(Arc::clone(&handle), &bind_host, local_port, cancel.clone())
                .await?;

        let tunnel = ActiveTunnel {
            id: uuid::Uuid::new_v4().to_string(),
            tunnel_type: TunnelType::Dynamic,
            local_port: bound_port,
            remote_port: 0,
            remote_host: String::new(),
            bind_host: Some(bind_host),
            target_host: None,
            origin,
            state: TunnelState::Active,
            bytes_transferred: 0,
            remote_listening: None,
        };

        let entry = TunnelEntry {
            tunnel: tunnel.clone(),
            _cancel: cancel,
            bytes,
            remote_cleanup: None,
        };

        let key = self.key_of(session_id).await;
        {
            let mut sessions = self.sessions.lock().await;
            let state = sessions
                .entry(key.clone())
                .or_insert_with(|| SessionPfState::new(None, DetectedPortsMode::Off));
            state.tunnels.push(entry);
            state
                .owner_session
                .get_or_insert_with(|| session_id.to_string());
        }

        self.emit_state_for_key(&key).await;
        Ok(tunnel)
    }

    pub async fn close_tunnel(&self, session_id: &str, tunnel_id: &str) -> Result<(), String> {
        let key = self.key_of(session_id).await;
        let mut sessions = self.sessions.lock().await;
        let state = sessions
            .get_mut(&key)
            .ok_or_else(|| format!("Session not found: {}", session_id))?;

        let pos = state
            .tunnels
            .iter()
            .position(|e| e.tunnel.id == tunnel_id)
            .ok_or_else(|| format!("Tunnel not found: {}", tunnel_id))?;

        let entry = state.tunnels.remove(pos);
        let port = entry.tunnel.remote_port;
        let suppressed = poller::would_reopen(state, &entry.tunnel).then_some(port);
        if let Some(port) = suppressed {
            state.suppressed_ports.insert(port);
        }
        // Stop the accept loop + bridges and free the local listener. Removing
        // the entry is not enough: its `_cancel` token is cloned into the loop,
        // and a CancellationToken does NOT cancel on drop.
        cancel_entry(&entry);
        drop(sessions);
        if let Some(port) = suppressed {
            persist_suppressed(&key, session_id, port, true);
        }

        // Best-effort remote forward cancellation (after releasing lock).
        if let Some(rc) = entry.remote_cleanup {
            rc.routes
                .lock()
                .await
                .remove(&(rc.bind_host.clone(), rc.remote_port));
            let _ = read_cell(&rc.handle)
                .cancel_tcpip_forward(&rc.bind_host, rc.remote_port as u32)
                .await;
        }

        self.emit_state_for_key(&key).await;
        Ok(())
    }

    /// Close every tunnel of every host, each the way the user closing it would (an auto
    /// port stays suppressed, so the poller doesn't reopen it). SSH sessions stay up.
    /// Returns how many closed. Used by the Android notification's "Stop tunnels".
    #[cfg_attr(not(target_os = "android"), allow(dead_code))]
    pub(crate) async fn stop_all_tunnels(&self) -> usize {
        let targets: Vec<(String, String)> = {
            let sessions = self.sessions.lock().await;
            sessions
                .iter()
                .flat_map(|(key, s)| {
                    let owner = s.owner_session.clone().unwrap_or_else(|| key.clone());
                    s.tunnels
                        .iter()
                        .map(move |e| (owner.clone(), e.tunnel.id.clone()))
                })
                .collect()
        };
        let mut closed = 0;
        for (session_id, tunnel_id) in targets {
            if self.close_tunnel(&session_id, &tunnel_id).await.is_ok() {
                closed += 1;
            }
        }
        closed
    }

    /// Tear down all port-forward state for a host (its last terminal closed).
    pub async fn teardown_key(&self, key: &str) {
        let mut sessions = self.sessions.lock().await;
        let removed = sessions.remove(key);
        keepalive::sync(&sessions);
        if let Some(state) = removed {
            if let Some(cancel) = state.poller_cancel {
                cancel.cancel();
            }
            for entry in &state.tunnels {
                // Stop the accept loop + bridges and free the local listener.
                // A CancellationToken does NOT cancel on drop, so dropping the
                // TunnelEntry would leak the bound port — the stale listener then
                // squats the port and the next auto-detect bind lands elsewhere.
                cancel_entry(entry);
                // Clear remote route registrations (SSH session is gone, so no cancel_tcpip_forward).
                if let Some(rc) = &entry.remote_cleanup {
                    let _ = rc
                        .routes
                        .lock()
                        .await
                        .remove(&(rc.bind_host.clone(), rc.remote_port));
                }
            }
        }
        drop(sessions);

        let _ = self.app.emit(
            "pf-state-changed",
            PfStatePayload {
                session_id: key.to_string(),
                state: PfSessionState::default(),
            },
        );
    }

    /// Detach a disconnecting terminal from its host. Returns the host `pf_key`,
    /// the session ids of terminals still attached to that host, and whether the
    /// disconnecting terminal was the one whose handle backed the forwards.
    pub async fn detach_session(&self, session_id: &str) -> (String, Vec<String>, bool) {
        let key = {
            let mut map = self.session_keys.lock().await;
            map.remove(session_id)
                .unwrap_or_else(|| session_id.to_string())
        };
        let remaining = attached_sessions(&self.session_keys, &key).await;
        let was_owner = {
            let sessions = self.sessions.lock().await;
            sessions
                .get(&key)
                .and_then(|s| s.owner_session.as_deref())
                .map(|o| o == session_id)
                .unwrap_or(false)
        };
        (key, remaining, was_owner)
    }

    /// Clear one terminal's ports panel (it is going away) without touching the
    /// host's shared state.
    pub async fn clear_session_panel(&self, session_id: &str) {
        let _ = self.app.emit(
            "pf-state-changed",
            PfStatePayload {
                session_id: session_id.to_string(),
                state: PfSessionState::default(),
            },
        );
    }

    /// Move a host's forwards onto a surviving terminal's SSH handle when the
    /// terminal that owned them disconnects, so forwarding continues without a
    /// user-visible interruption. Re-creates each tunnel and restarts the
    /// auto-detect poller on the new handle.
    pub async fn rebind_to_handle(
        &self,
        key: &str,
        new_owner: &str,
        handle: SessionHandle,
        routes: RemoteRouteMap,
    ) {
        let old_tunnels = {
            let mut sessions = self.sessions.lock().await;
            let Some(state) = sessions.get_mut(key) else {
                return;
            };
            if let Some(cancel) = state.poller_cancel.take() {
                cancel.cancel();
            }
            state.owner_session = Some(new_owner.to_string());
            std::mem::take(&mut state.tunnels)
        };

        // Stop the dead bridges and drop their stale remote-forward routes so
        // local ports free up before we re-bind.
        let mut gives_back = Vec::new();
        for e in &old_tunnels {
            e._cancel.cancel();
            if let Some(rc) = &e.remote_cleanup {
                rc.routes
                    .lock()
                    .await
                    .remove(&(rc.bind_host.clone(), rc.remote_port));
                // On the survivor's own connection the listener must be given back first,
                // or asking for the same remote port again is refused.
                let old = read_cell(&rc.handle);
                if listens_on(e, &routes) && !old.is_closed() {
                    let (bind_host, port) = (rc.bind_host.clone(), rc.remote_port as u32);
                    gives_back.push(async move {
                        let _ = tokio::time::timeout(
                            std::time::Duration::from_secs(3),
                            old.cancel_tcpip_forward(&bind_host, port),
                        )
                        .await;
                    });
                }
            }
        }
        // All at once: a half-dead connection costs one timeout, not one per forward.
        futures_util::future::join_all(gives_back).await;
        for e in &old_tunnels {
            if matches!(
                e.tunnel.tunnel_type,
                TunnelType::Local | TunnelType::Dynamic
            ) {
                let bind_host = e.tunnel.bind_host.as_deref().unwrap_or(bind::LOOPBACK);
                wait_until_port_free(bind_host, e.tunnel.local_port).await;
            }
        }

        // Re-create every tunnel on the new handle. The public open_* methods
        // translate the key back through `key_of` (an unknown id maps to itself).
        for e in old_tunnels {
            let t = e.tunnel;
            let bind_host = t.bind_host.unwrap_or_else(|| bind::LOOPBACK.to_string());
            match t.tunnel_type {
                TunnelType::Local => {
                    let _ = self
                        .open_local_tunnel(
                            key,
                            Arc::clone(&handle),
                            bind_host,
                            t.local_port,
                            t.remote_port,
                            t.remote_host,
                            t.origin,
                        )
                        .await;
                }
                TunnelType::Dynamic => {
                    let _ = self
                        .open_dynamic_tunnel(
                            key,
                            Arc::clone(&handle),
                            bind_host,
                            t.local_port,
                            t.origin,
                        )
                        .await;
                }
                TunnelType::Remote => {
                    let target_host = t.target_host.unwrap_or_else(|| "127.0.0.1".to_string());
                    let _ = self
                        .open_remote_tunnel(
                            key,
                            Arc::clone(&handle),
                            Arc::clone(&routes),
                            bind_host,
                            t.remote_port,
                            target_host,
                            t.local_port,
                            t.origin,
                        )
                        .await;
                }
            }
        }

        if let Some(state) = self.sessions.lock().await.get_mut(key) {
            self.restart_poller(key, state, handle);
        }

        self.emit_state_for_key(key).await;
    }

    /// Re-establish a host's forwards on a session that has just reconnected
    /// under the same id.
    ///
    /// Nothing was torn down over the drop, so local and dynamic tunnels keep
    /// their listeners and follow the new connection through the handle cell.
    /// Remote forwards have to be requested again — the server forgot them with
    /// the old connection — and re-registered in the new session's route table,
    /// keeping each tunnel's existing byte counter.
    pub async fn rearm_after_reconnect(
        &self,
        session_id: &str,
        handle: SessionHandle,
        routes: RemoteRouteMap,
    ) {
        let key = self.key_of(session_id).await;
        let specs = {
            let sessions = self.sessions.lock().await;
            match sessions.get(&key) {
                Some(state) => remote_forward_specs(&state.tunnels, &routes),
                None => return,
            }
        };
        if specs.is_empty() {
            return;
        }

        let mut restored: Vec<String> = Vec::new();
        for spec in &specs {
            routes.lock().await.insert(
                (spec.bind_host.clone(), spec.remote_port),
                RemoteRoute {
                    target_host: spec.target_host.clone(),
                    target_port: spec.target_port,
                    bytes: Arc::clone(&spec.bytes),
                },
            );
            if read_cell(&handle)
                .tcpip_forward(&spec.bind_host, spec.remote_port as u32)
                .await
                .is_ok()
            {
                restored.push(spec.tunnel_id.clone());
            } else {
                routes
                    .lock()
                    .await
                    .remove(&(spec.bind_host.clone(), spec.remote_port));
            }
        }

        {
            let mut sessions = self.sessions.lock().await;
            if let Some(state) = sessions.get_mut(&key) {
                state.owner_session = Some(session_id.to_string());
                for entry in state.tunnels.iter_mut() {
                    let Some(rc) = entry.remote_cleanup.as_mut() else {
                        continue;
                    };
                    if restored.contains(&entry.tunnel.id) {
                        // Point cleanup at the connection that now owns the forward.
                        rc.handle = Arc::clone(&handle);
                        rc.routes = Arc::clone(&routes);
                    } else {
                        entry.tunnel.state =
                            TunnelState::Error("Remote forward lost on reconnect".into());
                    }
                }
            }
        }

        self.emit_state_for_key(&key).await;
    }

    /// Auto-activate port forwarding rules matching `connection_id` for a newly connected session.
    pub async fn auto_activate_rules(
        &self,
        session_id: &str,
        connection_id: &str,
        handle: SessionHandle,
        routes: RemoteRouteMap,
    ) {
        // Only the first terminal of a host activates rules; later terminals of
        // the same host share the tunnels the first one opened.
        let key = self.key_of(session_id).await;
        if !claim_key(&self.sessions, &key, session_id).await {
            return;
        }

        use crate::storage::config::{load_port_forwarding_rules, TunnelType as CfgTunnelType};
        let rules = load_port_forwarding_rules().unwrap_or_else(|e| {
            eprintln!("port_forwarding_rules: {e}");
            Vec::new()
        });
        for rule in rules {
            if rule.deleted_at.is_some() {
                continue;
            }
            if !rule.connection_ids.is_empty()
                && !rule.connection_ids.contains(&connection_id.to_string())
            {
                continue;
            }
            let origin = TunnelOrigin::Rule {
                rule_id: rule.id.clone(),
                rule_name: rule.name.clone(),
            };
            let result = match rule.tunnel_type {
                CfgTunnelType::Local => self
                    .open_local_tunnel(
                        session_id,
                        Arc::clone(&handle),
                        rule.bind_host.clone(),
                        rule.local_port,
                        rule.remote_port,
                        rule.remote_host.clone(),
                        origin,
                    )
                    .await
                    .map(|_| ()),
                CfgTunnelType::Remote => self
                    .open_remote_tunnel(
                        session_id,
                        Arc::clone(&handle),
                        Arc::clone(&routes),
                        rule.bind_host.clone(),
                        rule.remote_port,
                        rule.target_host.clone(),
                        rule.local_port,
                        origin,
                    )
                    .await
                    .map(|_| ()),
                CfgTunnelType::Dynamic => self
                    .open_dynamic_tunnel(
                        session_id,
                        Arc::clone(&handle),
                        rule.bind_host.clone(),
                        rule.local_port,
                        origin,
                    )
                    .await
                    .map(|_| ()),
            };
            if let Err(e) = result {
                // Record a visible error entry for saved-rule activation failures.
                let err_tunnel = ActiveTunnel {
                    id: uuid::Uuid::new_v4().to_string(),
                    tunnel_type: rule.tunnel_type,
                    local_port: rule.local_port,
                    remote_port: rule.remote_port,
                    remote_host: rule.remote_host,
                    bind_host: Some(rule.bind_host),
                    target_host: Some(rule.target_host),
                    origin: TunnelOrigin::Rule {
                        rule_id: rule.id,
                        rule_name: rule.name,
                    },
                    state: TunnelState::Error(e.to_string()),
                    bytes_transferred: 0,
                    remote_listening: None,
                };
                let err_entry = TunnelEntry {
                    tunnel: err_tunnel,
                    _cancel: CancellationToken::new(),
                    bytes: Arc::new(AtomicU64::new(0)),
                    remote_cleanup: None,
                };
                let key = self.key_of(session_id).await;
                let mut s = self.sessions.lock().await;
                let state = s
                    .entry(key.clone())
                    .or_insert_with(|| SessionPfState::new(None, DetectedPortsMode::Off));
                state.tunnels.push(err_entry);
                drop(s);
                self.emit_state_for_key(&key).await;
            }
        }
    }

    async fn emit_state_for_key(&self, key: &str) {
        emit_state_for(&self.sessions, &self.session_keys, &self.app, key).await;
    }
}

fn snapshot_tunnel(entry: &TunnelEntry) -> ActiveTunnel {
    let mut t = entry.tunnel.clone();
    t.bytes_transferred = entry.bytes.load(Ordering::Relaxed);
    t
}

pub(crate) fn snapshot_tunnels(state: &SessionPfState) -> Vec<ActiveTunnel> {
    state
        .tunnels
        .iter()
        .map(|e| {
            let mut t = snapshot_tunnel(e);
            t.remote_listening = remote_listening_for(state, &t);
            t
        })
        .collect()
}

/// `None` wherever the poller cannot answer: detection off or silent so far, a
/// remote/dynamic forward, or a target the poller never probes.
fn remote_listening_for(state: &SessionPfState, tunnel: &ActiveTunnel) -> Option<bool> {
    if state.detect.mode == DetectedPortsMode::Off
        || !matches!(tunnel.tunnel_type, TunnelType::Local)
    {
        return None;
    }
    if !is_loopback_host(&tunnel.remote_host) {
        return None;
    }
    Some(state.detected_ports.as_ref()?.contains(&tunnel.remote_port))
}

/// A quick-connect's key is its own session id; only saved connections persist.
fn saved_connection<'a>(key: &'a str, session_id: &str) -> Option<&'a str> {
    (key != session_id).then_some(key)
}

fn persist_suppressed(key: &str, session_id: &str, port: u16, suppressed: bool) {
    let Some(cid) = saved_connection(key, session_id) else {
        return;
    };
    if let Err(e) = crate::storage::config::set_pf_port_suppressed(cid, port, suppressed) {
        eprintln!("pf_suppressed_ports: {e}");
    }
}

fn is_loopback_host(host: &str) -> bool {
    matches!(host, "" | "127.0.0.1" | "localhost" | "::1" | "[::1]")
}

/// Stop a tunnel's accept loop + bridges, freeing its local listener.
///
/// `create_tunnel` clones this token into the accept loop (and every bridge),
/// so the listener stays bound for as long as any clone lives. A
/// `CancellationToken` is NOT cancelled by being dropped — only `.cancel()`
/// does that — so removing/dropping a `TunnelEntry` does not stop anything.
/// Callers tearing tunnels down MUST cancel explicitly.
pub(crate) fn cancel_entry(entry: &TunnelEntry) {
    entry._cancel.cancel();
}

/// A cancelled accept loop frees its listener asynchronously; re-opening before
/// it lands ladders the tunnel onto the next port instead of keeping its own.
async fn wait_until_port_free(bind_host: &str, port: u16) {
    let Ok(addr) = bind::resolve(bind_host, port).await else {
        return;
    };
    for _ in 0..20 {
        if bind::bind_local(addr).await.is_ok() {
            return;
        }
        tokio::time::sleep(std::time::Duration::from_millis(25)).await;
    }
}

/// What re-requesting one remote forward on a new connection needs.
pub(crate) struct RemoteForwardSpec {
    pub(crate) tunnel_id: String,
    pub(crate) bind_host: String,
    pub(crate) remote_port: u16,
    pub(crate) target_host: String,
    pub(crate) target_port: u16,
    pub(crate) bytes: Arc<AtomicU64>,
}

/// The forwards that a reconnect has to re-establish.
///
/// Local and dynamic tunnels need nothing: they open a channel per accepted
/// connection and read the session's handle cell each time, so they follow the
/// new connection on their own. A remote forward lives in the *server's* state,
/// which the old connection took with it, so it has to be requested again, unless
/// the connection `on` routes for already listens for it (a tab that joined it).
fn remote_forward_specs(tunnels: &[TunnelEntry], on: &RemoteRouteMap) -> Vec<RemoteForwardSpec> {
    tunnels
        .iter()
        .filter(|e| matches!(e.tunnel.tunnel_type, TunnelType::Remote))
        .filter(|e| !listens_on(e, on))
        .map(|e| RemoteForwardSpec {
            tunnel_id: e.tunnel.id.clone(),
            bind_host: e
                .tunnel
                .bind_host
                .clone()
                .unwrap_or_else(|| "127.0.0.1".to_string()),
            remote_port: e.tunnel.remote_port,
            target_host: e
                .tunnel
                .target_host
                .clone()
                .unwrap_or_else(|| "127.0.0.1".to_string()),
            target_port: e.tunnel.local_port,
            bytes: Arc::clone(&e.bytes),
        })
        .collect()
}

/// Whether the connection `on` routes for already listens for this remote forward.
fn listens_on(entry: &TunnelEntry, on: &RemoteRouteMap) -> bool {
    matches!(&entry.remote_cleanup, Some(rc) if Arc::ptr_eq(&rc.routes, on))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::Duration;
    use tokio::net::TcpListener;

    /// Build a TunnelEntry whose `_cancel` token guards a real accept loop bound
    /// to `port`, mirroring `create_tunnel`: the loop holds a *clone* of the
    /// token, the entry holds the original.
    async fn entry_guarding(port_listener: TcpListener) -> TunnelEntry {
        let cancel = CancellationToken::new();
        let loop_cancel = cancel.clone();
        tokio::spawn(async move {
            loop {
                tokio::select! {
                    _ = loop_cancel.cancelled() => break,
                    _ = port_listener.accept() => {}
                }
            }
            // port_listener dropped here → port freed
        });
        TunnelEntry {
            tunnel: ActiveTunnel {
                id: "t".into(),
                tunnel_type: TunnelType::Local,
                local_port: 0,
                remote_port: 0,
                remote_host: "127.0.0.1".into(),
                bind_host: None,
                target_host: None,
                origin: TunnelOrigin::Auto,
                state: TunnelState::Active,
                bytes_transferred: 0,
                remote_listening: None,
            },
            _cancel: cancel,
            bytes: Arc::new(AtomicU64::new(0)),
            remote_cleanup: None,
        }
    }

    pub(super) fn entry_of(
        tunnel_type: TunnelType,
        bind_host: Option<&str>,
        target_host: Option<&str>,
    ) -> TunnelEntry {
        TunnelEntry {
            tunnel: ActiveTunnel {
                id: format!("{tunnel_type:?}"),
                tunnel_type,
                local_port: 8080,
                remote_port: 9090,
                remote_host: "127.0.0.1".into(),
                bind_host: bind_host.map(str::to_string),
                target_host: target_host.map(str::to_string),
                origin: TunnelOrigin::AdHoc,
                state: TunnelState::Active,
                bytes_transferred: 0,
                remote_listening: None,
            },
            _cancel: CancellationToken::new(),
            bytes: Arc::new(AtomicU64::new(0)),
            remote_cleanup: None,
        }
    }

    #[test]
    fn forward_errors_reach_the_frontend_with_their_codes() {
        let in_use = AppError::from(ForwardError::PortInUse(8080, 5));
        assert_eq!(
            serde_json::to_value(&in_use).unwrap(),
            serde_json::json!({
                "code": "port-in-use",
                "message": "Port 8080 already in use after 5 attempts",
                "params": { "port": "8080", "attempts": "5" },
            })
        );
        let denied = AppError::from(ForwardError::Ssh(russh::Error::RequestDenied));
        assert_eq!(denied.code(), Some(ErrorCode::RemoteForwardDenied));
        let io = std::io::Error::from(std::io::ErrorKind::PermissionDenied);
        let low_port = AppError::from(ForwardError::Io(io));
        assert_eq!(low_port.code(), Some(ErrorCode::PermissionDenied));
        assert!(low_port.to_string().starts_with("IO error: "));
    }

    #[test]
    fn only_remote_forwards_need_re_establishing_after_a_reconnect() {
        let tunnels = vec![
            entry_of(TunnelType::Local, None, None),
            entry_of(TunnelType::Dynamic, None, None),
            entry_of(TunnelType::Remote, Some("0.0.0.0"), Some("10.0.0.5")),
        ];
        let specs = remote_forward_specs(&tunnels, &Arc::default());
        assert_eq!(specs.len(), 1);
        assert_eq!(specs[0].bind_host, "0.0.0.0");
        assert_eq!(specs[0].remote_port, 9090);
        assert_eq!(specs[0].target_host, "10.0.0.5");
        assert_eq!(specs[0].target_port, 8080);
    }

    #[test]
    fn a_remote_forward_with_no_recorded_hosts_falls_back_to_loopback() {
        let specs =
            remote_forward_specs(&[entry_of(TunnelType::Remote, None, None)], &Arc::default());
        assert_eq!(specs[0].bind_host, "127.0.0.1");
        assert_eq!(specs[0].target_host, "127.0.0.1");
    }

    /// The byte counter must be the tunnel's own, so the transferred total keeps
    /// climbing across a reconnect instead of restarting at zero.
    #[test]
    fn re_establishing_keeps_the_tunnels_byte_counter() {
        let entry = entry_of(TunnelType::Remote, None, None);
        entry.bytes.store(4096, Ordering::Relaxed);
        let specs = remote_forward_specs(std::slice::from_ref(&entry), &Arc::default());
        assert!(Arc::ptr_eq(&specs[0].bytes, &entry.bytes));
        assert_eq!(specs[0].bytes.load(Ordering::Relaxed), 4096);
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn only_a_forward_on_another_connection_is_requested_again_or_given_back() {
        let handle = crate::ssh::test_proc_server::proc_server_pinned(Default::default()).await;
        let joined: RemoteRouteMap = Arc::default();
        let mut entry = entry_of(TunnelType::Remote, None, None);
        entry.remote_cleanup = Some(RemoteCleanup {
            bind_host: "127.0.0.1".into(),
            remote_port: 9090,
            handle: Arc::new(std::sync::RwLock::new(handle)),
            routes: Arc::clone(&joined),
        });
        let tunnels = [entry];

        assert!(listens_on(&tunnels[0], &joined));
        assert!(
            remote_forward_specs(&tunnels, &joined).is_empty(),
            "a tab that joined the forward's connection finds it already listening"
        );
        let dialed: RemoteRouteMap = Arc::default();
        assert!(!listens_on(&tunnels[0], &dialed));
        assert_eq!(remote_forward_specs(&tunnels, &dialed).len(), 1);
    }

    async fn port_is_free(port: u16) -> bool {
        for _ in 0..50 {
            if TcpListener::bind(("127.0.0.1", port)).await.is_ok() {
                return true;
            }
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
        false
    }

    /// Regression: tearing a tunnel down must free its local port. Before the
    /// fix `teardown_key`/`close_tunnel` relied on dropping `_cancel`, which does
    /// not cancel the token, so the listener leaked and stayed bound — after a
    /// reconnect the auto-detect rebind then landed on a different port and the
    /// original `localhost:PORT` kept hitting the dead listener.
    #[tokio::test]
    async fn cancel_entry_frees_the_local_listener() {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let entry = entry_guarding(listener).await;

        // Sanity: the port is held while the accept loop runs.
        assert!(
            TcpListener::bind(("127.0.0.1", port)).await.is_err(),
            "port should be bound while the tunnel is live"
        );

        cancel_entry(&entry);

        assert!(
            port_is_free(port).await,
            "cancel_entry must stop the accept loop and free the local port"
        );
    }

    /// Regression: five terminals of one host reconnect at once after a wake and
    /// every one of them activated the full rule set, each tunnel laddering onto
    /// the next free local port.
    #[tokio::test]
    async fn only_one_concurrent_terminal_claims_a_host() {
        let sessions: Arc<Mutex<HashMap<String, SessionPfState>>> =
            Arc::new(Mutex::new(HashMap::new()));
        let handles: Vec<_> = (0..5)
            .map(|i| {
                let sessions = Arc::clone(&sessions);
                tokio::spawn(
                    async move { claim_key(&sessions, "conn-1", &format!("term-{i}")).await },
                )
            })
            .collect();

        let mut claimed = 0;
        for h in handles {
            if h.await.unwrap() {
                claimed += 1;
            }
        }

        assert_eq!(claimed, 1);
        assert!(!claim_key(&sessions, "conn-1", "term-late").await);
    }

    #[tokio::test]
    async fn a_host_is_claimable_again_after_teardown() {
        let sessions: Arc<Mutex<HashMap<String, SessionPfState>>> =
            Arc::new(Mutex::new(HashMap::new()));
        assert!(claim_key(&sessions, "conn-1", "term-0").await);
        sessions.lock().await.remove("conn-1");
        assert!(claim_key(&sessions, "conn-1", "term-1").await);
    }

    /// Pins the gotcha the fix exists for: dropping the entry (and its `_cancel`)
    /// does NOT free the port, because the accept loop holds its own clone.
    #[tokio::test]
    async fn dropping_entry_does_not_free_the_listener() {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let entry = entry_guarding(listener).await;

        drop(entry);

        assert!(
            !port_is_free(port).await,
            "dropping the entry must NOT free the port — only an explicit cancel does"
        );
    }

    fn local_on(remote_port: u16, remote_host: &str) -> TunnelEntry {
        let mut e = entry_of(TunnelType::Local, None, None);
        e.tunnel.remote_port = remote_port;
        e.tunnel.remote_host = remote_host.into();
        e
    }

    pub(super) fn state_with(
        tunnels: Vec<TunnelEntry>,
        detecting: bool,
        detected: Option<&[u16]>,
    ) -> SessionPfState {
        let mode = if detecting {
            DetectedPortsMode::Auto
        } else {
            DetectedPortsMode::Off
        };
        let mut state = SessionPfState::new(None, mode);
        state.tunnels = tunnels;
        state.detected_ports = detected.map(|ports| ports.iter().copied().collect());
        state
    }

    fn liveness(state: &SessionPfState) -> Option<bool> {
        snapshot_tunnels(state)[0].remote_listening
    }

    #[test]
    fn a_local_forward_follows_the_remote_listener() {
        let listening = state_with(vec![local_on(8080, "127.0.0.1")], true, Some(&[8080]));
        assert_eq!(liveness(&listening), Some(true));

        let dead = state_with(vec![local_on(8080, "127.0.0.1")], true, Some(&[3000]));
        assert_eq!(liveness(&dead), Some(false));
    }

    /// Regression: IGNORED_PORTS keeps auto-detect off Postgres, but a rule
    /// forwarding 5432 to a live Postgres must not read as nothing listening.
    #[test]
    fn liveness_ignores_the_auto_forward_blocklist() {
        let state = state_with(vec![local_on(5432, "127.0.0.1")], true, Some(&[5432, 22]));
        assert_eq!(liveness(&state), Some(true));
    }

    /// No poller, no answer — "unknown" must never render as "dead".
    #[test]
    fn liveness_is_unknown_without_detection() {
        let off = state_with(vec![local_on(8080, "127.0.0.1")], false, Some(&[3000]));
        assert_eq!(liveness(&off), None);

        let not_polled_yet = state_with(vec![local_on(8080, "127.0.0.1")], true, None);
        assert_eq!(liveness(&not_polled_yet), None);
    }

    /// A remote forward's listener is ours by definition and SOCKS has no remote
    /// port, so neither says anything about the far end.
    #[test]
    fn only_local_forwards_can_answer_liveness() {
        let remote = state_with(
            vec![entry_of(
                TunnelType::Remote,
                Some("0.0.0.0"),
                Some("10.0.0.5"),
            )],
            true,
            Some(&[]),
        );
        assert_eq!(liveness(&remote), None);

        let dynamic = state_with(
            vec![entry_of(TunnelType::Dynamic, None, None)],
            true,
            Some(&[]),
        );
        assert_eq!(liveness(&dynamic), None);
    }

    /// The probe only sees the SSH host's own listeners.
    #[test]
    fn a_forward_past_the_ssh_host_cannot_answer_liveness() {
        let state = state_with(vec![local_on(8080, "10.0.0.5")], true, Some(&[]));
        assert_eq!(liveness(&state), None);
    }
}
