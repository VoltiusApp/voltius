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
        handle.channel_open_direct_streamlocal(remote_host).await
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
        Err(_) => return,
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
    }
}
