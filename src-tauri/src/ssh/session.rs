use crate::docker::engine::Engine;
use crate::ssh::channel_io::ChannelIo;
use crate::ssh::client::{ConnectedSession, SessionInput, SshClient};
use crate::ssh::exec::{nest, stdout_within, wrap};
use crate::ssh::live_cells::{Cell, LiveCells};
use serde::Serialize;
use std::collections::HashMap;
use std::sync::Arc;
use tokio::sync::Mutex;
use tokio::time::{timeout, Duration};

#[derive(Debug, Default, Serialize)]
pub struct SystemInfo {
    pub pretty_name: String,
    pub version_id: String,
    pub kernel: String,
    pub arch: String,
}

/// A session's SSH handle, re-pointed in place whenever the session reconnects.
pub type SessionHandle = Cell<Arc<russh::client::Handle<SshClient>>>;

/// Where a tab's tool commands run: its SSH connection, behind `inside` when its shell is in an LXC.
#[derive(Clone)]
pub struct Machine {
    pub handle: Arc<russh::client::Handle<SshClient>>,
    pub inside: Option<String>,
    pub platform: Option<&'static str>,
    /// The container engine docker command lines run on; `None` prefers Docker, then Podman.
    pub engine: Option<Engine>,
}

impl Machine {
    /// A connection with no terminal of its own: nothing to run inside, a POSIX shell assumed.
    pub fn over(handle: Arc<russh::client::Handle<SshClient>>, engine: Option<Engine>) -> Self {
        Self {
            handle,
            inside: None,
            platform: None,
            engine,
        }
    }

    pub fn using(self, engine: Option<Engine>) -> Self {
        Self { engine, ..self }
    }

    pub fn wrap(&self, cmd: &str) -> String {
        wrap(self.inside.as_deref(), cmd)
    }

    pub fn nest(&self, prefix: String) -> String {
        nest(self.inside.as_deref(), prefix)
    }

    pub async fn stdout(&self, cmd: &str, limit: Duration) -> Result<String, String> {
        stdout_within(&self.handle, &self.wrap(cmd), limit).await
    }
}

/// What every session on one SSH connection shares.
pub struct Link {
    pub handle: Arc<russh::client::Handle<SshClient>>,
    pub jump_handles: Vec<Arc<russh::client::Handle<SshClient>>>,
    pub remote_routes: crate::port_forward::RemoteRouteMap,
    pub platform: Option<&'static str>,
}

impl Link {
    pub fn session(self, io: ChannelIo, machine: Option<String>) -> ConnectedSession {
        ConnectedSession {
            handle: self.handle,
            input_tx: io.input_tx,
            shutdown_tx: io.shutdown_tx,
            persist: false,
            jump_handles: self.jump_handles,
            remote_routes: self.remote_routes,
            machine,
            platform: self.platform,
            share_key: None,
            fresh_shell: false,
        }
    }
}

/// Tabs one shared connection carries before the next dials its own, leaving sshd's default
/// `MaxSessions` (10) room for the SFTP and probe channels those tabs open.
pub const SHARED_TABS_MAX: usize = 6;

/// A shared connection that doesn't answer this fast is half dead: the tab dials its own.
pub const JOIN_PROBE: Duration = Duration::from_secs(3);

pub struct SessionManager {
    sessions: Arc<Mutex<HashMap<String, ConnectedSession>>>,
    /// Live handle per session id. Deliberately never pruned on disconnect: a
    /// reconnect disconnects and re-adds under the same id, and dropping the
    /// cell in between would orphan every consumer holding it (that is the bug
    /// this exists to fix). At most one dead handle per id is retained.
    handles: Arc<LiveCells<Arc<russh::client::Handle<SshClient>>>>,
}

impl SessionManager {
    pub fn new() -> Self {
        Self {
            sessions: Arc::new(Mutex::new(HashMap::new())),
            handles: Arc::new(LiveCells::new()),
        }
    }

    pub async fn add(&self, id: String, session: ConnectedSession) {
        self.handles.set(&id, Arc::clone(&session.handle)).await;
        let mut sessions = self.sessions.lock().await;
        sessions.insert(id, session);
        crate::port_forward::keepalive::sync_ssh_sessions(sessions.len());
    }

    /// The session's live handle cell. Long-lived consumers (SFTP sessions,
    /// port forwards) must hold this rather than a snapshot from `get_handle`,
    /// so they follow the session across a reconnect.
    pub async fn get_session_handle(&self, id: &str) -> Result<SessionHandle, String> {
        self.handles
            .get(id)
            .await
            .ok_or_else(|| "Session not found".into())
    }

    async fn input_tx(&self, id: &str) -> Result<tokio::sync::mpsc::Sender<SessionInput>, String> {
        self.with_session(id, |s| s.input_tx.clone()).await
    }

    async fn send_input(&self, id: &str, input: SessionInput, what: &str) -> Result<(), String> {
        self.input_tx(id)
            .await?
            .send(input)
            .await
            .map_err(|e| format!("Failed to {what}: {e}"))
    }

    pub async fn send_data(&self, id: &str, data: &[u8]) -> Result<(), String> {
        self.send_input(id, SessionInput::Data(data.to_vec()), "send data")
            .await
    }

    pub async fn resize(&self, id: &str, cols: u32, rows: u32) -> Result<(), String> {
        self.send_input(id, SessionInput::Resize(cols, rows), "resize")
            .await
    }

    pub async fn set_output_paused(&self, id: &str, paused: bool) -> Result<(), String> {
        self.send_input(id, SessionInput::PauseOutput(paused), "pause output")
            .await
    }

    pub async fn set_terminal_colors(
        &self,
        id: &str,
        colors: crate::ssh::control_mode::TerminalColors,
    ) -> Result<(), String> {
        if !colors.is_valid() {
            return Err("Invalid terminal colors".into());
        }
        let (persist, handle) = self
            .with_session(id, |s| (s.persist, Arc::clone(&s.handle)))
            .await?;
        let style = crate::shell_integration::legacy_mode_style_command(
            &crate::shell_integration::tmux_session_key(id),
            &colors,
        );
        self.send_input(id, SessionInput::Colors(colors), "set colors")
            .await?;
        if persist {
            crate::ssh::client::spawn_exec(handle, style, Duration::from_secs(10));
        }
        Ok(())
    }

    /// Latency of an SSH global-request round-trip on an existing session.
    /// None when the session is unknown, the peer never replies, or the
    /// connection is gone — callers treat that as "not measurable here".
    pub async fn ping(&self, id: &str) -> Option<u32> {
        let handle = self.get_handle(id).await.ok()?;
        let start = std::time::Instant::now();
        timeout(Duration::from_secs(5), handle.send_ping())
            .await
            .ok()?
            .ok()?;
        Some(start.elapsed().as_millis() as u32)
    }

    pub async fn detect_distro(&self, id: &str) -> Result<String, String> {
        let machine = self.get_machine(id).await?;
        detect_distro(&machine, machine.platform).await
    }

    pub async fn get_system_info(&self, id: &str) -> Result<SystemInfo, String> {
        let text = self
            .get_machine(id)
            .await?
            .stdout("grep -E '^(PRETTY_NAME|VERSION_ID)=' /etc/os-release 2>/dev/null; uname -srm 2>/dev/null; pveversion 2>/dev/null | head -1; proxmox-backup-manager versions 2>/dev/null | grep '^proxmox-backup-server:' | head -1", Duration::from_secs(5))
            .await?;
        let mut info = SystemInfo::default();
        for line in text.lines() {
            if let Some(v) = line.strip_prefix("PRETTY_NAME=") {
                info.pretty_name = v.trim().trim_matches('"').to_string();
            } else if let Some(v) = line.strip_prefix("VERSION_ID=") {
                info.version_id = v.trim().trim_matches('"').to_string();
            } else if line.starts_with("Linux ") {
                let parts: Vec<&str> = line.splitn(3, ' ').collect();
                if parts.len() == 3 {
                    info.kernel = parts[1].to_string();
                    info.arch = parts[2].trim().to_string();
                }
            } else if line.starts_with("pve-manager/") {
                // e.g. "pve-manager/8.2.4/43f4d7ca (running kernel: 6.8.12-5-pve)"
                if let Some(version) = line.split('/').nth(1) {
                    info.pretty_name = format!(
                        "Proxmox VE {}",
                        version.split_whitespace().next().unwrap_or(version)
                    );
                }
            } else if let Some(rest) = line.strip_prefix("proxmox-backup-server:") {
                // e.g. "proxmox-backup-server: 3.2.4-1"
                let version = rest.trim().split('-').next().unwrap_or(rest.trim());
                info.pretty_name = format!("Proxmox BS {}", version);
            }
        }
        Ok(info)
    }

    async fn with_session<T>(
        &self,
        id: &str,
        f: impl FnOnce(&ConnectedSession) -> T,
    ) -> Result<T, String> {
        let sessions = self.sessions.lock().await;
        sessions
            .get(id)
            .map(f)
            .ok_or_else(|| "Session not found".into())
    }

    pub async fn get_handle(
        &self,
        id: &str,
    ) -> Result<Arc<russh::client::Handle<SshClient>>, String> {
        self.with_session(id, |s| Arc::clone(&s.handle)).await
    }

    pub async fn link(&self, id: &str) -> Result<Link, String> {
        self.with_session(id, link_of).await
    }

    /// A connection a new tab with `key` may open its shell on: open, under
    /// [`SHARED_TABS_MAX`] tabs, and answering a ping within [`JOIN_PROBE`].
    pub async fn shared_link(&self, key: &str) -> Option<Link> {
        let candidates: Vec<Link> = {
            let sessions = self.sessions.lock().await;
            let tabs_on = |s: &ConnectedSession| {
                sessions
                    .values()
                    .filter(|o| Arc::ptr_eq(&o.handle, &s.handle))
                    .count()
            };
            let mut links: Vec<Link> = Vec::new();
            for s in sessions.values() {
                if s.share_key.as_deref() == Some(key)
                    && !s.handle.is_closed()
                    && tabs_on(s) < SHARED_TABS_MAX
                    && !links.iter().any(|l| Arc::ptr_eq(&l.handle, &s.handle))
                {
                    links.push(link_of(s));
                }
            }
            links
        };
        for link in candidates {
            if timeout(JOIN_PROBE, link.handle.send_ping())
                .await
                .is_ok_and(|sent| sent.is_ok())
            {
                return Some(link);
            }
        }
        None
    }

    pub async fn get_machine(&self, id: &str) -> Result<Machine, String> {
        self.with_session(id, |s| Machine {
            handle: Arc::clone(&s.handle),
            inside: s.machine.clone(),
            platform: s.platform,
            engine: None,
        })
        .await
    }

    pub async fn get_remote_routes(
        &self,
        id: &str,
    ) -> Result<crate::port_forward::RemoteRouteMap, String> {
        self.with_session(id, |s| Arc::clone(&s.remote_routes))
            .await
    }

    /// Returns whether the persistent multiplexer session was confirmed killed
    /// (VOLTIUS_KILLED sentinel), so the caller can publish a tombstone only
    /// for real closures. `attached` = this session's own channel is still
    /// attached, which sets the shared-session kill threshold (1 vs 0 clients).
    pub async fn disconnect(
        &self,
        id: &str,
        post_command: Option<String>,
        kill_persistent: bool,
        attached: bool,
    ) -> Result<bool, String> {
        let (session, last_on_link) = {
            let mut sessions = self.sessions.lock().await;
            let removed = sessions.remove(id);
            crate::port_forward::keepalive::sync_ssh_sessions(sessions.len());
            let last = removed
                .as_ref()
                .is_some_and(|r| !sessions.values().any(|s| Arc::ptr_eq(&s.handle, &r.handle)));
            (removed, last)
        };
        let mut killed = false;
        if let Some(session) = session {
            if kill_persistent && session.persist {
                let kill = crate::shell_integration::persistent_kill_command(
                    &crate::shell_integration::tmux_session_key(id),
                    if attached { 1 } else { 0 },
                );
                // The kill is awaited (3 s cap) because its sentinel decides the
                // tombstone; the frontend removes the tab optimistically, so this
                // blocks no UI. Channel teardown stays spawned.
                let cap = Duration::from_secs(3);
                killed = timeout(cap, stdout_within(&session.handle, &kill, cap))
                    .await
                    .is_ok_and(|out| out.is_ok_and(|o| o.contains("VOLTIUS_KILLED")));
                tokio::spawn(teardown(session, post_command, last_on_link));
            } else {
                teardown(session, post_command, last_on_link).await;
            }
        }
        Ok(killed)
    }
}

/// The connection a session runs on, for another session to open a channel on.
fn link_of(s: &ConnectedSession) -> Link {
    Link {
        handle: Arc::clone(&s.handle),
        jump_handles: s.jump_handles.clone(),
        remote_routes: Arc::clone(&s.remote_routes),
        platform: s.platform,
    }
}

/// Stops the session's channel, and drops the SSH connection once no other session runs on it.
async fn teardown(session: ConnectedSession, post_command: Option<String>, last_on_link: bool) {
    if let Some(cmd) = post_command {
        let data = format!("{}\n", cmd).into_bytes();
        let _ = session.input_tx.send(SessionInput::Data(data)).await;
        tokio::time::sleep(Duration::from_millis(200)).await;
    }
    let _ = session.shutdown_tx.send(()).await;
    if last_on_link {
        let _ = session
            .handle
            .disconnect(russh::Disconnect::ByApplication, "User disconnected", "en")
            .await;
    }
}

/// `platform` (from the SSH banner) wins: Windows and RouterOS have no `/etc/os-release` to read.
pub async fn detect_distro(machine: &Machine, platform: Option<&str>) -> Result<String, String> {
    if let Some(platform) = platform {
        return Ok(platform.to_string());
    }
    let text = machine
        .stdout("{ cat /etc/os-release 2>/dev/null || echo 'ID=linux'; }; test -d /etc/pve && echo 'PROXMOX_VE=1'; test -d /etc/proxmox-backup && echo 'PBS_DETECTED=1'; true", Duration::from_secs(5))
        .await?;
    Ok(parse_distro(&text))
}

fn parse_distro(text: &str) -> String {
    let mut id_value = String::new();
    let mut is_proxmox = false;
    let mut is_pbs = false;
    for line in text.lines() {
        if let Some(rest) = line.strip_prefix("ID=") {
            id_value = rest.trim().trim_matches('"').to_lowercase();
        } else if line.trim() == "PROXMOX_VE=1" {
            is_proxmox = true;
        } else if line.trim() == "PBS_DETECTED=1" {
            is_pbs = true;
        }
    }
    if is_proxmox {
        "proxmox".to_string()
    } else if is_pbs {
        "pbs".to_string()
    } else {
        normalize_distro(&id_value)
    }
}

fn normalize_distro(id: &str) -> String {
    match id {
        "ubuntu" => "ubuntu",
        "debian" => "debian",
        "fedora" => "fedora",
        "centos" => "centos",
        "rhel" | "redhatenterprise" | "redhat" => "rhel",
        "arch" | "archlinux" => "arch",
        "opensuse" | "opensuse-leap" | "opensuse-tumbleweed" | "sles" => "opensuse",
        "alpine" => "alpine",
        "kali" => "kali",
        "manjaro" => "manjaro",
        "raspbian" => "raspbian",
        "pop" => "pop",
        "mint" | "linuxmint" => "mint",
        "elementary" => "elementary",
        "zorin" => "zorin",
        "nixos" => "nixos",
        "void" => "void",
        "gentoo" => "gentoo",
        "proxmox" | "pve" => "proxmox",
        "pbs" => "pbs",
        _ => "linux",
    }
    .to_string()
}

#[cfg(test)]
mod tests {
    use super::{parse_distro, SessionManager};
    // The connection tests below run against a process server that only builds on unix.
    #[cfg(unix)]
    use {
        super::{ChannelIo, Link},
        crate::ssh::client::SshClient,
        crate::ssh::exec::pct_exec,
        crate::ssh::test_proc_server::{proc_server_pinned, ProcOptions},
        std::sync::Arc,
        tokio::time::{timeout, Duration},
    };

    #[test]
    fn parse_distro_reads_os_release_and_proxmox_markers() {
        assert_eq!(parse_distro("NAME=\"Debian\"\nID=debian\n"), "debian");
        assert_eq!(parse_distro("ID=\"ubuntu\"\n"), "ubuntu");
        assert_eq!(parse_distro("ID=debian\nPROXMOX_VE=1\n"), "proxmox");
        assert_eq!(parse_distro("ID=debian\nPBS_DETECTED=1\n"), "pbs");
        assert_eq!(parse_distro(""), "linux");
    }

    #[tokio::test]
    async fn ping_unknown_session_returns_none() {
        let mgr = SessionManager::new();
        assert_eq!(mgr.ping("no-such-session").await, None);
    }

    #[cfg(unix)]
    fn idle_io() -> ChannelIo {
        ChannelIo {
            input_tx: tokio::sync::mpsc::channel(1).0,
            shutdown_tx: tokio::sync::mpsc::channel(1).0,
        }
    }

    #[cfg(unix)]
    fn link_to(handle: &Arc<russh::client::Handle<SshClient>>) -> Link {
        Link {
            handle: Arc::clone(handle),
            jump_handles: vec![],
            remote_routes: Arc::default(),
            platform: None,
        }
    }

    #[cfg(unix)]
    fn tab_on(
        handle: &Arc<russh::client::Handle<SshClient>>,
        key: Option<&str>,
    ) -> super::ConnectedSession {
        let mut tab = link_to(handle).session(idle_io(), None);
        tab.share_key = key.map(Into::into);
        tab
    }

    #[cfg(unix)]
    async fn wait_closed(handle: &russh::client::Handle<SshClient>) {
        timeout(Duration::from_secs(5), async {
            while !handle.is_closed() {
                tokio::time::sleep(Duration::from_millis(10)).await;
            }
        })
        .await
        .expect("the connection closes");
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn a_new_tab_finds_only_a_live_connection_with_its_key() {
        let handle = proc_server_pinned(Default::default()).await;
        let mgr = SessionManager::new();
        mgr.add("unshared".into(), tab_on(&handle, None)).await;
        mgr.add("shared".into(), tab_on(&handle, Some("k1"))).await;

        assert!(mgr.shared_link("k2").await.is_none());
        let found = mgr
            .shared_link("k1")
            .await
            .expect("the tab with k1 is live");
        assert!(Arc::ptr_eq(&found.handle, &handle));

        handle
            .disconnect(russh::Disconnect::ByApplication, "", "en")
            .await
            .unwrap();
        wait_closed(&handle).await;
        assert!(
            mgr.shared_link("k1").await.is_none(),
            "a closed connection is never shared"
        );
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn a_full_shared_connection_makes_the_next_tab_dial() {
        let handle = proc_server_pinned(Default::default()).await;
        let mgr = SessionManager::new();
        for i in 0..super::SHARED_TABS_MAX {
            mgr.add(format!("t{i}"), tab_on(&handle, Some("k"))).await;
        }
        assert!(
            mgr.shared_link("k").await.is_none(),
            "the connection is full"
        );

        mgr.disconnect("t0", None, false, false).await.unwrap();
        assert!(
            mgr.shared_link("k").await.is_some(),
            "a tab closed, so there is room again"
        );
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn a_shared_connection_that_stopped_answering_is_not_joined() {
        let handle = proc_server_pinned(ProcOptions {
            blackhole_after_bytes: Some(200_000),
            ..Default::default()
        })
        .await;
        let mgr = SessionManager::new();
        mgr.add("first".into(), tab_on(&handle, Some("k"))).await;
        let flood = handle.channel_open_session().await.unwrap();
        flood.exec(false, "head -c 400000 /dev/zero").await.unwrap();
        tokio::time::sleep(Duration::from_secs(1)).await;

        let started = std::time::Instant::now();
        assert!(
            mgr.shared_link("k").await.is_none(),
            "a half-open connection is never joined: the tab dials its own"
        );
        assert!(started.elapsed() < super::JOIN_PROBE + Duration::from_secs(2));
        assert!(
            !handle.is_closed(),
            "only the probe can tell this link is dead"
        );
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn the_connection_lives_until_its_last_session_closes() {
        let handle = proc_server_pinned(Default::default()).await;
        let mgr = SessionManager::new();
        mgr.add("pve".into(), link_to(&handle).session(idle_io(), None))
            .await;
        let beside = mgr.link("pve").await.unwrap();
        mgr.add("lxc".into(), beside.session(idle_io(), Some(pct_exec(101))))
            .await;

        mgr.disconnect("pve", None, false, false).await.unwrap();
        assert!(handle.channel_open_session().await.is_ok());
        assert_eq!(
            mgr.get_machine("lxc").await.unwrap().inside.as_deref(),
            Some("pct exec 101 --")
        );

        mgr.disconnect("lxc", None, false, false).await.unwrap();
        wait_closed(&handle).await;
    }
}
