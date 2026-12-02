use crate::session::Gate;
use crate::{BoxedStream, DbError, DbErrorKind, Transport};
use std::future::Future;
use std::net::{Ipv4Addr, SocketAddr};
use std::time::Duration;
use tokio::io::copy_bidirectional;
use tokio::net::{TcpListener, TcpStream};

pub(crate) async fn with_timeout<T>(
    limit: Duration,
    work: impl Future<Output = Result<T, DbError>>,
) -> Result<T, DbError> {
    match tokio::time::timeout(limit, work).await {
        Ok(result) => result,
        Err(_) => Err(DbError::new(DbErrorKind::Timeout, "timed out")),
    }
}

pub(crate) async fn dial(
    host: &str,
    port: u16,
    transport: Transport,
) -> Result<BoxedStream, DbError> {
    match transport {
        Transport::Stream(stream) => Ok(stream),
        Transport::Tcp => {
            let tcp = TcpStream::connect((host, port)).await?;
            tcp.set_nodelay(true)?;
            Ok(Box::new(tcp))
        }
    }
}

// For drivers that only dial TCP themselves: accepts exactly one local connection.
pub(crate) async fn loopback_bridge(
    mut remote: BoxedStream,
    gate: &Gate,
    wait: Duration,
) -> Result<SocketAddr, DbError> {
    let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).await?;
    let addr = listener.local_addr()?;
    gate.spawn_until(async move {
        let accepted = tokio::time::timeout(wait, listener.accept()).await;
        if let Ok(Ok((mut local, _))) = accepted {
            drop(listener);
            let _ = copy_bidirectional(&mut local, &mut remote).await;
        }
    });
    Ok(addr)
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};

    #[tokio::test]
    async fn bridge_pipes_one_connection_both_ways() {
        let (ours, theirs) = tokio::io::duplex(64);
        let gate = Gate::default();
        let bridged = loopback_bridge(Box::new(theirs), &gate, Duration::from_secs(5));
        let addr = bridged.await.unwrap();
        let mut local = TcpStream::connect(addr).await.unwrap();
        let (mut far_read, mut far_write) = tokio::io::split(ours);
        local.write_all(b"ping").await.unwrap();
        let mut buf = [0u8; 4];
        far_read.read_exact(&mut buf).await.unwrap();
        assert_eq!(&buf, b"ping");
        far_write.write_all(b"pong").await.unwrap();
        local.read_exact(&mut buf).await.unwrap();
        assert_eq!(&buf, b"pong");
        assert!(TcpStream::connect(addr).await.is_err());
        gate.close();
    }

    #[tokio::test]
    async fn dial_passes_streams_through() {
        let (ours, _theirs) = tokio::io::duplex(8);
        let stream = dial("ignored", 1, Transport::Stream(Box::new(ours))).await;
        assert!(stream.is_ok());
    }
}
