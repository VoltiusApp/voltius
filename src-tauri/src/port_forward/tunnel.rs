use crate::port_forward::ForwardError;
use crate::ssh::live_cells::read_cell;
use crate::ssh::session::SessionHandle;
use std::sync::atomic::AtomicU64;
use std::sync::Arc;
use tokio::net::TcpStream;
use tokio_util::sync::CancellationToken;

/// A local tunnel whose target is a Unix socket on the server (`/var/run/docker.sock`)
/// names its absolute path as the remote host; the remote port is unused. Older
/// versions dial `path:0` over TCP for such a rule and fail without harm.
pub fn is_unix_socket(remote_host: &str) -> bool {
    remote_host.starts_with('/')
}

/// A socket target has no port: every place that stores or shows one keeps 0,
/// so a port given anyway (an agent, an import) never reads as a TCP target
/// (auto-detect, "open in browser").
pub fn target_port(remote_host: &str, remote_port: u16) -> u16 {
    if is_unix_socket(remote_host) {
        0
    } else {
        remote_port
    }
}

/// What a Unix socket path must be: absolute, one visible line, within the
/// 108-byte `sun_path` of `sockaddr_un` (107 plus the NUL).
pub fn check_unix_socket(path: &str) -> Result<(), ForwardError> {
    if is_unix_socket(path) && path.len() <= 107 && !path.chars().any(char::is_control) {
        Ok(())
    } else {
        Err(ForwardError::Io(std::io::Error::new(
            std::io::ErrorKind::InvalidInput,
            format!("{path:?} is not a Unix socket path"),
        )))
    }
}

/// Bind a local TCP listener and spawn an accept loop.
/// Returns `(bound_local_port, bytes_transferred_counter)`.
/// The counter is shared across all connections to this tunnel.
pub async fn create_tunnel(
    handle: SessionHandle,
    bind_host: &str,
    local_port: u16,
    remote_port: u16,
    remote_host: &str,
    cancel: CancellationToken,
) -> Result<(u16, Arc<AtomicU64>), ForwardError> {
    if is_unix_socket(remote_host) {
        check_unix_socket(remote_host)?;
    }
    let (listener, bound_port) = super::pipe::bind_with_fallback(bind_host, local_port).await?;
    let remote_host = remote_host.to_string();
    let cancel2 = cancel.clone();
    let bytes = Arc::new(AtomicU64::new(0));
    let bytes_accept = Arc::clone(&bytes);

    tokio::spawn(async move {
        loop {
            tokio::select! {
                _ = cancel2.cancelled() => break,
                result = listener.accept() => {
                    let Ok((tcp_stream, _)) = result else { break };
                    tokio::spawn(bridge(
                        Arc::clone(&handle),
                        tcp_stream,
                        remote_host.clone(),
                        remote_port,
                        bound_port,
                        cancel2.clone(),
                        Arc::clone(&bytes_accept),
                    ));
                }
            }
        }
    });

    Ok((bound_port, bytes))
}

async fn bridge(
    handle: SessionHandle,
    tcp: TcpStream,
    remote_host: String,
    remote_port: u16,
    local_port: u16,
    cancel: CancellationToken,
    bytes: Arc<AtomicU64>,
) {
    // Read the handle per connection, not once at tunnel creation: the session
    // may have reconnected since, and the old handle is dead.
    let handle = read_cell(&handle);
    let opened = if is_unix_socket(&remote_host) {
        // OpenSSH's direct-streamlocal: `ssh -L 8080:/var/run/docker.sock`.
        handle
            .channel_open_direct_streamlocal(remote_host.as_str())
            .await
    } else {
        handle
            .channel_open_direct_tcpip(
                &remote_host,
                remote_port as u32,
                "127.0.0.1",
                local_port as u32,
            )
            .await
    };
    let ch = match opened {
        Ok(c) => c,
        Err(e) => {
            // The usual reason for a socket: the server forbids it
            // (AllowStreamLocalForwarding no) or the user may not open it.
            log::warn!("port forward to {remote_host}: the server refused the channel: {e}");
            return;
        }
    };

    super::pipe::pump(ch, tcp, cancel, bytes).await;
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_path_names_a_unix_socket_and_must_fit_sockaddr_un() {
        assert!(is_unix_socket("/var/run/docker.sock"));
        assert!(!is_unix_socket("127.0.0.1"));
        assert!(!is_unix_socket("db.internal"));
        assert!(check_unix_socket("/run/user/1000/podman/podman.sock").is_ok());
        assert!(check_unix_socket(&format!("/{}", "a".repeat(107))).is_err());
        assert!(check_unix_socket(
            "/tmp/a
b"
        )
        .is_err());
        assert!(check_unix_socket("relative.sock").is_err());
        assert_eq!(target_port("/var/run/docker.sock", 8080), 0);
        assert_eq!(target_port("db", 5432), 5432);
    }

    /// Answers every channel with `OK` after noting what it was asked for.
    struct Recorder(Arc<std::sync::Mutex<Vec<String>>>);

    async fn answer(channel: russh::Channel<russh::server::Msg>) {
        use tokio::io::AsyncWriteExt;
        let (_read, write) = channel.split();
        let mut writer = write.make_writer();
        let _ = writer.write_all(b"OK").await;
        let _ = write.eof().await;
        let _ = write.close().await;
    }

    impl russh::server::Handler for Recorder {
        type Error = russh::Error;

        async fn auth_none(&mut self, _user: &str) -> Result<russh::server::Auth, Self::Error> {
            Ok(russh::server::Auth::Accept)
        }

        async fn channel_open_direct_streamlocal(
            &mut self,
            channel: russh::Channel<russh::server::Msg>,
            socket_path: &str,
            reply: russh::server::ChannelOpenHandle,
            _session: &mut russh::server::Session,
        ) -> Result<(), Self::Error> {
            self.0
                .lock()
                .unwrap()
                .push(format!("streamlocal {socket_path}"));
            reply.accept().await;
            tokio::spawn(answer(channel));
            Ok(())
        }

        async fn channel_open_direct_tcpip(
            &mut self,
            channel: russh::Channel<russh::server::Msg>,
            host: &str,
            port: u32,
            _originator_address: &str,
            _originator_port: u32,
            reply: russh::server::ChannelOpenHandle,
            _session: &mut russh::server::Session,
        ) -> Result<(), Self::Error> {
            self.0.lock().unwrap().push(format!("tcpip {host}:{port}"));
            reply.accept().await;
            tokio::spawn(answer(channel));
            Ok(())
        }
    }

    async fn through(cell: &SessionHandle, remote_host: &str, remote_port: u16) -> Vec<u8> {
        use tokio::io::AsyncReadExt;
        let cancel = CancellationToken::new();
        // A free port: the tunnel reports the port it was asked for.
        let free = std::net::TcpListener::bind("127.0.0.1:0")
            .unwrap()
            .local_addr()
            .unwrap()
            .port();
        let (port, _) = create_tunnel(
            Arc::clone(cell),
            "127.0.0.1",
            free,
            remote_port,
            remote_host,
            cancel.clone(),
        )
        .await
        .unwrap();
        let mut stream = TcpStream::connect(("127.0.0.1", port)).await.unwrap();
        let mut got = Vec::new();
        let _ = tokio::time::timeout(
            std::time::Duration::from_secs(5),
            stream.read_to_end(&mut got),
        )
        .await;
        cancel.cancel();
        got
    }

    #[tokio::test]
    async fn a_path_opens_a_streamlocal_channel_and_a_host_a_tcpip_one() {
        use crate::known_hosts::KnownHostsStore;
        use crate::port_forward::test_ssh::{host_key, serve_one};
        use crate::ssh::client::SshClient;
        use russh::keys::ssh_key::HashAlg;
        let seen = Arc::new(std::sync::Mutex::new(Vec::new()));
        let port = serve_one(Default::default(), Recorder(Arc::clone(&seen))).await;
        let fp = host_key()
            .public_key()
            .fingerprint(HashAlg::Sha256)
            .to_string();
        let known = KnownHostsStore::pinned(&[("127.0.0.1", port, fp.as_str())]);
        let client = SshClient::new("127.0.0.1".into(), port, Arc::new(known));
        let mut handle =
            russh::client::connect(Arc::new(Default::default()), ("127.0.0.1", port), client)
                .await
                .unwrap();
        assert!(handle.authenticate_none("t").await.unwrap().success());
        let cell: SessionHandle = crate::ssh::live_cells::LiveCells::new()
            .set("s", Arc::new(handle))
            .await;

        assert_eq!(through(&cell, "/var/run/docker.sock", 0).await, b"OK");
        assert_eq!(through(&cell, "db", 5432).await, b"OK");
        assert_eq!(
            *seen.lock().unwrap(),
            ["streamlocal /var/run/docker.sock", "tcpip db:5432"]
        );
    }
}
