use crate::docker::discover::{container_address, ContainerRef};
use crate::known_hosts::KnownHostsStore;
use crate::port_forward::tunnel::{is_unix_socket, open_target};
use crate::proxy::ProxySpec;
use crate::ssh::client::{connect_jumps, HopRoute, JumpHostConnect};
use crate::ssh::session::SessionManager;
use russh::client;
use std::sync::Arc;
use std::time::Duration;

#[derive(Debug, serde::Serialize)]
#[serde(rename_all = "snake_case")]
pub enum PingOutcome {
    Up(u32),
    Down,
    KnockClosed,
}

impl PingOutcome {
    fn from_latency(ms: Option<u32>) -> Self {
        ms.map_or(Self::Down, Self::Up)
    }
}

#[tauri::command]
pub async fn ping_host(
    host: String,
    port: u16,
    proxy: Option<ProxySpec>,
    knock_window_secs: Option<u64>,
) -> PingOutcome {
    if crate::knock::closed(&host, port, knock_window_secs) {
        return PingOutcome::KnockClosed;
    }
    PingOutcome::from_latency(probe(&host, port, proxy.as_ref()).await)
}

async fn probe(host: &str, port: u16, proxy: Option<&ProxySpec>) -> Option<u32> {
    // A reachability dot must never start a host's proxy command in the background.
    if ProxySpec::runs_command(proxy) {
        return None;
    }
    let limit = if matches!(proxy, None | Some(&ProxySpec::Direct)) {
        1500
    } else {
        5000
    };
    let start = std::time::Instant::now();
    tokio::time::timeout(
        Duration::from_millis(limit),
        crate::proxy::dial(proxy, host, port),
    )
    .await
    .ok()
    .and_then(|r| r.ok())
    .map(|_| start.elapsed().as_millis() as u32)
}

#[tauri::command]
pub async fn ping_host_via_jumps(
    host: String,
    port: u16,
    jump_hosts: Vec<JumpHostConnect>,
    known_hosts: tauri::State<'_, Arc<KnownHostsStore>>,
    proxy: Option<ProxySpec>,
    knock_window_secs: Option<u64>,
    container: Option<ContainerRef>,
    engine: Option<voltius_db::Engine>,
) -> Result<PingOutcome, ()> {
    let gate = jump_hosts
        .first()
        .map_or((host.as_str(), port), |j| (j.host.as_str(), j.port));
    if crate::knock::closed(gate.0, gate.1, knock_window_secs) {
        return Ok(PingOutcome::KnockClosed);
    }
    let kh = Arc::clone(&*known_hosts);
    let start = std::time::Instant::now();
    let reachable = tokio::time::timeout(
        Duration::from_secs(8),
        ping_via_chain(host, port, jump_hosts, kh, proxy, container, engine),
    )
    .await
    .unwrap_or(false);
    Ok(PingOutcome::from_latency(
        reachable.then(|| start.elapsed().as_millis() as u32),
    ))
}

async fn ping_via_chain(
    host: String,
    port: u16,
    jump_hosts: Vec<JumpHostConnect>,
    known_hosts: Arc<KnownHostsStore>,
    proxy: Option<ProxySpec>,
    container: Option<ContainerRef>,
    engine: Option<voltius_db::Engine>,
) -> bool {
    if ProxySpec::runs_command(proxy.as_ref()) {
        return false;
    }
    let config = Arc::new(client::Config::default());

    // No jumps — plain TCP (or proxied)
    if jump_hosts.is_empty() {
        // A container's name or a socket path means nothing outside the host it runs on.
        if container.is_some() || is_unix_socket(&host) {
            return false;
        }
        return crate::proxy::dial(proxy.as_ref(), &host, port)
            .await
            .is_ok();
    }

    let Ok((current, _passed)) = connect_jumps(
        &jump_hosts,
        &config,
        &HopRoute { proxy, knock: None },
        &known_hosts,
        1,
        None,
        None,
        |_| {},
    )
    .await
    else {
        return false;
    };

    // A container is reached on its current address, looked up on the last
    // jump host, as opening the database does.
    let current = Arc::new(current);
    let (host, port) = match &container {
        Some(container) => match container_address(Arc::clone(&current), container).await {
            Ok(at) => (at.ip, container.port),
            Err(_) => return false,
        },
        // A socket is probed at the file the database connects to (a libpq directory names its socket inside).
        None => match engine {
            Some(engine) if is_unix_socket(&host) => {
                (crate::database::socket_file(engine, &host, port), port)
            }
            _ => (host, port),
        },
    };

    // Opening a channel to the target (direct-tcpip, or streamlocal for a socket) proves it is up.
    open_target(&current, &host, port, 0).await.is_ok()
}

#[tauri::command]
pub async fn ping_session(
    session_id: String,
    sessions: tauri::State<'_, SessionManager>,
) -> Result<Option<u32>, ()> {
    Ok(sessions.ping(&session_id).await)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::knock::KnockSpec;
    use tokio::net::TcpListener;

    #[tokio::test]
    async fn gated_host_outside_its_window_is_not_dialed() {
        let l = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = l.local_addr().unwrap().port();
        let out = ping_host("localhost".into(), port, None, Some(60)).await;
        assert!(matches!(out, PingOutcome::KnockClosed));
        assert!(tokio::time::timeout(Duration::from_millis(100), l.accept())
            .await
            .is_err());
    }

    #[tokio::test]
    async fn gated_host_inside_its_window_is_probed() {
        let l = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = l.local_addr().unwrap().port();
        let spec = KnockSpec {
            steps: vec![],
            delay_ms: 0,
            settle_ms: 0,
        };
        crate::knock::knock(&spec, None, "127.0.0.1", port)
            .await
            .unwrap();
        let out = ping_host("127.0.0.1".into(), port, None, Some(60)).await;
        assert!(matches!(out, PingOutcome::Up(_)));
    }

    #[tokio::test]
    async fn ungated_host_probes_as_before() {
        let l = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = l.local_addr().unwrap().port();
        assert!(matches!(
            ping_host("127.0.0.1".into(), port, None, None).await,
            PingOutcome::Up(_)
        ));
    }

    #[tokio::test]
    async fn a_container_without_a_jump_host_is_not_dialed() {
        let l = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = l.local_addr().unwrap().port();
        let container = ContainerRef {
            name: "127.0.0.1".into(),
            runtime: crate::docker::engine::Engine::Docker,
            port,
        };
        let kh = Arc::new(KnownHostsStore::new());
        let reachable = ping_via_chain(
            "127.0.0.1".into(),
            port,
            vec![],
            kh,
            None,
            Some(container),
            None,
        )
        .await;
        assert!(!reachable);
        assert!(tokio::time::timeout(Duration::from_millis(100), l.accept())
            .await
            .is_err());
    }

    /// Probes `socket` through one recording jump host; returns the result and what it opened.
    async fn probe_socket(
        socket: &str,
        port: u16,
        engine: voltius_db::Engine,
    ) -> (bool, Vec<String>) {
        use crate::port_forward::test_ssh::{serve_one, served_key, Recorder};
        let seen = Arc::new(std::sync::Mutex::new(Vec::new()));
        let jump_port = serve_one(Default::default(), Recorder(Arc::clone(&seen))).await;
        let jump = JumpHostConnect {
            host: "127.0.0.1".into(),
            port: jump_port,
            username: "u".into(),
            password: Some("p".into()),
            private_key: None,
            passphrase: None,
        };
        let key = served_key();
        let kh = Arc::new(KnownHostsStore::pinned(&[("127.0.0.1", jump_port, &key)]));
        let up = ping_via_chain(
            socket.into(),
            port,
            vec![jump],
            kh,
            None,
            None,
            Some(engine),
        )
        .await;
        let seen = seen.lock().unwrap().clone();
        (up, seen)
    }

    #[tokio::test]
    async fn a_socket_is_probed_with_streamlocal_on_the_last_jump_host() {
        let socket = "/run/mysqld/mysqld.sock";
        let (up, seen) = probe_socket(socket, 3306, voltius_db::Engine::Mariadb).await;
        assert!(up);
        assert_eq!(seen, [format!("streamlocal {socket}")]);
    }

    #[tokio::test]
    async fn a_postgres_socket_directory_is_probed_at_its_socket_file() {
        let (up, seen) =
            probe_socket("/var/run/postgresql", 5433, voltius_db::Engine::Postgres).await;
        assert!(up);
        assert_eq!(seen, ["streamlocal /var/run/postgresql/.s.PGSQL.5433"]);
    }

    #[tokio::test]
    async fn a_socket_without_a_jump_host_is_not_probed() {
        let kh = Arc::new(KnownHostsStore::new());
        let socket = "/run/mysqld/mysqld.sock";
        assert!(!ping_via_chain(socket.into(), 3306, vec![], kh, None, None, None).await);
    }

    #[test]
    fn outcome_wire_shape() {
        assert_eq!(
            serde_json::to_string(&PingOutcome::Up(12)).unwrap(),
            r#"{"up":12}"#
        );
        assert_eq!(
            serde_json::to_string(&PingOutcome::KnockClosed).unwrap(),
            r#""knock_closed""#
        );
    }
}
