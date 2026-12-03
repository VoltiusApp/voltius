//! The SSH link an SFTP session rides: how to reopen it, whether it is dead,
//! and waiting (bounded, cancellable) for a reconnect to swap in a live one.

use super::real::SftpOpener;
use crate::error::{AppError, ErrorCode};
use crate::ssh::client::SshClient;
use crate::ssh::live_cells::{read_cell, Cell};
use async_trait::async_trait;
use russh::client::{Handle, Handler};
use russh_sftp::client::error::Error as SftpError;
use russh_sftp::client::{Config as SftpConfig, SftpSession};
use std::future::Future;
use std::sync::Arc;
use std::time::Duration;
use tokio::io::{AsyncRead, AsyncWrite};
use tokio::sync::Mutex;
use tokio::time::{timeout, Instant};
use tokio_util::sync::CancellationToken;

pub const LINK_POLL: Duration = Duration::from_secs(1);
pub const LINK_PROBE: Duration = Duration::from_secs(5);

pub struct SftpLink<H: Handler = SshClient> {
    pub handle: Cell<Arc<Handle<H>>>,
    pub opener: SftpOpener,
    pub closed: CancellationToken,
}

/// True when the transport under the session is gone (closed writer, unanswered request),
/// as opposed to the server refusing one operation: the fix is a new channel.
pub(crate) fn is_transport_dead(e: &SftpError) -> bool {
    match e {
        SftpError::Status(_) | SftpError::Limited(_) => false,
        SftpError::IO(_) | SftpError::Timeout | SftpError::UnexpectedPacket => true,
        SftpError::UnexpectedBehavior(msg) => {
            // russh-sftp 4 reports a request cut off by the closing session as "sender dropped".
            msg.contains("session closed")
                || msg.contains("sender dropped")
                || msg.contains("SendError")
                || msg.contains("RecvError")
                || msg.contains("EOF")
        }
    }
}

/// Open a fresh SFTP session on `handle` the same way the original was opened.
pub async fn open_sftp<H: Handler>(
    handle: &Handle<H>,
    opener: &SftpOpener,
) -> Result<SftpSession, String> {
    let channel = handle
        .channel_open_session()
        .await
        .map_err(|e| format!("Channel error: {e}"))?;
    match opener {
        SftpOpener::Subsystem => channel
            .request_subsystem(true, "sftp")
            .await
            .map_err(|e| format!("SFTP subsystem error: {e}"))?,
        SftpOpener::Exec { inside, server } => channel
            .exec(true, format!("exec {inside} {server}"))
            .await
            .map_err(|e| format!("Exec error: {e}"))?,
    }
    start_session(channel.into_stream())
        .await
        .map_err(|e| format!("SFTP session error: {e}"))
}

/// Requests kept in flight per open file. Waiting for each reply before sending the
/// next caps a transfer at one request per round trip, about 10 MB/s on a LAN (#1026).
/// Writes are 32 KiB, so 64 of them match OpenSSH's `sftp -R 64`. Reads take what the
/// server grants (up to 256 KiB), so fewer of them already fill a fast link while
/// keeping the buffered replies per file bounded.
const READS_IN_FLIGHT: usize = 32;
const WRITES_IN_FLIGHT: usize = 64;

/// Starts the SFTP protocol on `stream` with pipelined reads and writes.
pub(crate) async fn start_session<S>(stream: S) -> Result<SftpSession, SftpError>
where
    S: AsyncRead + AsyncWrite + Unpin + Send + 'static,
{
    let config = SftpConfig {
        max_concurrent_reads: READS_IN_FLIGHT,
        max_concurrent_writes: WRITES_IN_FLIGHT,
        ..SftpConfig::default()
    };
    SftpSession::new_with_config(stream, config).await
}

/// The lock and the round trip both count against the caller's timeout.
async fn answers(session: &Mutex<SftpSession>) -> Result<(), SftpError> {
    session.lock().await.canonicalize(".").await.map(|_| ())
}

#[async_trait]
pub trait SftpReopen: Send + Sync {
    async fn open(&self) -> Result<SftpSession, AppError>;

    fn closed_now(&self) -> bool;

    fn closed(&self) -> &CancellationToken;

    async fn dead(&self, session: &Mutex<SftpSession>) -> bool {
        if self.closed_now() {
            return true;
        }
        match timeout(LINK_PROBE, answers(session)).await {
            Ok(Ok(())) => false,
            Ok(Err(e)) => is_transport_dead(&e),
            Err(_) => true,
        }
    }

    fn open_timed_out(&self) -> AppError {
        AppError::from("Timed out reopening the SFTP channel")
    }

    async fn open_bounded(&self) -> Result<SftpSession, AppError> {
        timeout(LINK_PROBE, self.open())
            .await
            .map_err(|_| self.open_timed_out())?
    }

    /// Open a fresh channel and swap it into the shared session in place, so every
    /// holder of the same `Arc` heals. The open and the lock are each bounded.
    async fn reopen(&self, session: &Mutex<SftpSession>) -> Result<(), String> {
        let fresh = self.open_bounded().await?;
        let mut sftp = timeout(LINK_PROBE, session.lock())
            .await
            .map_err(|_| "Timed out waiting for the SFTP session".to_string())?;
        *sftp = fresh;
        Ok(())
    }

    async fn wait(
        &self,
        session: &Mutex<SftpSession>,
        token: &CancellationToken,
        deadline: Instant,
    ) -> Result<(), AppError> {
        wait_for_link(|| revive(self, session), token, self.closed(), deadline).await
    }
}

async fn revive<L: SftpReopen + ?Sized>(link: &L, session: &Mutex<SftpSession>) -> bool {
    if link.closed_now() {
        return false;
    }
    if matches!(timeout(LINK_PROBE, answers(session)).await, Ok(Ok(()))) {
        return true;
    }
    link.reopen(session).await.is_ok()
}

#[async_trait]
impl<H: Handler> SftpReopen for SftpLink<H> {
    async fn open(&self) -> Result<SftpSession, AppError> {
        let handle = read_cell(&self.handle);
        open_sftp(&handle, &self.opener)
            .await
            .map_err(AppError::from)
    }

    fn closed_now(&self) -> bool {
        read_cell(&self.handle).is_closed()
    }

    fn closed(&self) -> &CancellationToken {
        &self.closed
    }
}

/// Whether `handle` still opens channels, within `LINK_PROBE`.
pub(crate) async fn ssh_answers<H: Handler>(handle: &Handle<H>) -> bool {
    if handle.is_closed() {
        return false;
    }
    match timeout(LINK_PROBE, handle.channel_open_session()).await {
        Ok(Ok(ch)) => {
            let _ = ch.close().await;
            true
        }
        _ => false,
    }
}

/// Polls `revive` until it brings the link back, the transfer is cancelled,
/// the session is `closed`, or `deadline` passes.
pub(crate) async fn wait_for_link<F, Fut>(
    revive: F,
    token: &CancellationToken,
    closed: &CancellationToken,
    deadline: Instant,
) -> Result<(), AppError>
where
    F: Fn() -> Fut,
    Fut: Future<Output = bool>,
{
    loop {
        let step = async {
            if revive().await {
                return true;
            }
            tokio::time::sleep(LINK_POLL).await;
            false
        };
        tokio::select! {
            biased;
            _ = token.cancelled() => return Err(crate::sftp::TRANSFER_CANCELLED.into()),
            _ = closed.cancelled() => return Err("SFTP session closed".into()),
            _ = tokio::time::sleep_until(deadline) => {
                return Err(AppError::coded(
                    ErrorCode::ConnectionLost,
                    "Connection lost; the partial copy is kept for Retry",
                ))
            }
            alive = step => if alive {
                return Ok(());
            },
        }
    }
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use crate::port_forward::test_ssh::TestClient;
    use crate::ssh::live_cells::own_cell;
    use crate::ssh::test_proc_server::{proc_server, ProcOptions};
    use std::time::Duration;
    use tokio::time::Instant;

    async fn linked(opts: ProcOptions) -> (Arc<SftpLink<TestClient>>, Mutex<SftpSession>) {
        let (handle, _) = proc_server(opts).await;
        let link = Arc::new(SftpLink {
            handle: own_cell(handle),
            opener: SftpOpener::Subsystem,
            closed: CancellationToken::new(),
        });
        let session = Mutex::new(link.open().await.unwrap());
        (link, session)
    }

    async fn kill(link: &SftpLink<TestClient>) {
        let h = read_cell(&link.handle);
        let _ = h
            .disconnect(russh::Disconnect::ByApplication, "", "en")
            .await;
        while !h.is_closed() {
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    }

    #[tokio::test]
    async fn a_live_link_is_not_dead_and_a_dropped_one_is() {
        let (link, session) = linked(ProcOptions::default()).await;
        assert!(!link.dead(&session).await);
        kill(&link).await;
        assert!(link.dead(&session).await);
    }

    #[tokio::test]
    async fn reopening_swaps_a_live_channel_into_the_shared_session() {
        let (link, session) = linked(ProcOptions::default()).await;
        session.lock().await.close().await.unwrap();
        assert!(session.lock().await.canonicalize(".").await.is_err());
        link.reopen(&session).await.unwrap();
        assert!(session.lock().await.canonicalize(".").await.is_ok());

        kill(&link).await;
        assert!(link.reopen(&session).await.is_err());
    }

    #[tokio::test]
    async fn waiting_returns_once_a_live_handle_is_swapped_in() {
        let (link, session) = linked(ProcOptions::default()).await;
        kill(&link).await;
        let swap = {
            let link = Arc::clone(&link);
            tokio::spawn(async move {
                tokio::time::sleep(Duration::from_millis(300)).await;
                let (fresh, _) = proc_server(ProcOptions::default()).await;
                *link.handle.write().unwrap() = fresh;
            })
        };
        let deadline = Instant::now() + Duration::from_secs(10);
        link.wait(&session, &CancellationToken::new(), deadline)
            .await
            .unwrap();
        swap.await.unwrap();
        assert!(session.lock().await.canonicalize(".").await.is_ok());
    }

    #[tokio::test]
    async fn waiting_ends_on_cancel_close_or_deadline() {
        let (link, session) = linked(ProcOptions::default()).await;
        kill(&link).await;
        let token = CancellationToken::new();
        token.cancel();
        let far = Instant::now() + Duration::from_secs(60);
        let e = link.wait(&session, &token, far).await.unwrap_err();
        assert!(e.to_string().contains("cancelled"));

        let soon = Instant::now() + Duration::from_millis(200);
        let e = link
            .wait(&session, &CancellationToken::new(), soon)
            .await
            .unwrap_err();
        assert_eq!(e.code(), Some(ErrorCode::ConnectionLost));

        link.closed.cancel();
        let e = link
            .wait(&session, &CancellationToken::new(), far)
            .await
            .unwrap_err();
        assert!(e.to_string().contains("closed"));
    }
}
#[cfg(test)]
mod transport_tests {
    use super::{is_transport_dead, SftpError};
    use russh_sftp::protocol::{Status, StatusCode};

    fn status(code: StatusCode) -> SftpError {
        SftpError::Status(Status {
            id: 1,
            status_code: code,
            error_message: String::new(),
            language_tag: String::new(),
        })
    }

    #[test]
    fn a_refused_operation_is_not_a_dead_transport() {
        assert!(!is_transport_dead(&status(StatusCode::NoSuchFile)));
        assert!(!is_transport_dead(&status(StatusCode::PermissionDenied)));
        assert!(!is_transport_dead(&SftpError::Limited("too big".into())));
    }

    #[test]
    fn a_closed_or_unanswered_session_is_a_dead_transport() {
        assert!(is_transport_dead(&SftpError::UnexpectedBehavior(
            "session closed".into()
        )));
        assert!(is_transport_dead(&SftpError::UnexpectedBehavior(
            "sender dropped".into()
        )));
        assert!(is_transport_dead(&SftpError::Timeout));
        assert!(is_transport_dead(&SftpError::IO("broken pipe".into())));
        assert!(is_transport_dead(&SftpError::UnexpectedBehavior(
            "SendError: channel closed".into()
        )));
    }
}

#[cfg(test)]
mod pipelining_tests {
    use super::start_session;
    use crate::commands::sftp::pump;
    use russh_sftp::protocol::{
        Data, FileAttributes, Handle, OpenFlags, SftpHandle, Status, StatusCode,
    };
    use std::collections::HashMap;
    use std::sync::{Arc, Mutex};
    use tokio::io::{AsyncReadExt, AsyncWrite, AsyncWriteExt, DuplexStream};
    use tokio::sync::mpsc;
    use tokio::time::{sleep_until, Duration, Instant};
    use tokio_util::sync::CancellationToken;

    /// One way; a request and its reply cost twice this.
    const DELAY: Duration = Duration::from_millis(10);
    const ROUND_TRIP: Duration = Duration::from_millis(20);
    /// The most one READ returns, like servers that cap reads below what the client asks.
    const READ_CAP: usize = 32 * 1024;
    const FILE_LEN: usize = 32 * READ_CAP;

    type Files = Arc<Mutex<HashMap<String, Vec<u8>>>>;

    /// In-memory files; handles are the file names.
    struct MemServer(Files);

    fn ok(id: u32) -> Status {
        Status {
            id,
            status_code: StatusCode::Ok,
            error_message: "Ok".into(),
            language_tag: "en-US".into(),
        }
    }

    fn name_of(handle: &SftpHandle) -> String {
        String::from_utf8(handle.as_bytes().to_vec()).unwrap()
    }

    impl russh_sftp::server::Handler for MemServer {
        type Error = StatusCode;

        fn unimplemented(&self) -> StatusCode {
            StatusCode::OpUnsupported
        }

        async fn open(
            &mut self,
            id: u32,
            filename: String,
            flags: OpenFlags,
            _: FileAttributes,
        ) -> Result<Handle, StatusCode> {
            let mut files = self.0.lock().unwrap();
            if flags.contains(OpenFlags::CREATE) {
                files.insert(filename.clone(), Vec::new());
            }
            files.get(&filename).ok_or(StatusCode::NoSuchFile)?;
            Ok(Handle {
                id,
                handle: filename.into(),
            })
        }

        async fn read(
            &mut self,
            id: u32,
            handle: SftpHandle,
            offset: u64,
            len: u32,
        ) -> Result<Data, StatusCode> {
            let files = self.0.lock().unwrap();
            let content = files.get(&name_of(&handle)).ok_or(StatusCode::Failure)?;
            let start = offset as usize;
            if start >= content.len() {
                return Err(StatusCode::Eof);
            }
            let end = content.len().min(start + (len as usize).min(READ_CAP));
            Ok(Data {
                id,
                data: content[start..end].to_vec(),
            })
        }

        async fn write(
            &mut self,
            id: u32,
            handle: SftpHandle,
            offset: u64,
            data: Vec<u8>,
        ) -> Result<Status, StatusCode> {
            let mut files = self.0.lock().unwrap();
            let content = files
                .get_mut(&name_of(&handle))
                .ok_or(StatusCode::Failure)?;
            let end = offset as usize + data.len();
            if content.len() < end {
                content.resize(end, 0);
            }
            content[offset as usize..end].copy_from_slice(&data);
            Ok(ok(id))
        }

        async fn close(&mut self, id: u32, _: SftpHandle) -> Result<Status, StatusCode> {
            Ok(ok(id))
        }
    }

    /// Copies `from` into `to`, each chunk arriving `DELAY` after it was sent. Chunks
    /// still overlap in flight, as on a real link, so only waiting for replies costs time.
    fn delay_one_way(
        mut from: impl tokio::io::AsyncRead + Unpin + Send + 'static,
        mut to: impl AsyncWrite + Unpin + Send + 'static,
    ) {
        let (tx, mut rx) = mpsc::unbounded_channel::<(Instant, Vec<u8>)>();
        tokio::spawn(async move {
            let mut buf = vec![0u8; 1 << 16];
            while let Ok(n @ 1..) = from.read(&mut buf).await {
                if tx
                    .send((Instant::now() + DELAY, buf[..n].to_vec()))
                    .is_err()
                {
                    return;
                }
            }
        });
        tokio::spawn(async move {
            while let Some((due, chunk)) = rx.recv().await {
                sleep_until(due).await;
                if to.write_all(&chunk).await.is_err() {
                    return;
                }
            }
        });
    }

    /// A client stream reaching a `MemServer` over a link with `DELAY` each way.
    fn slow_link(files: Files) -> DuplexStream {
        let (client, near) = tokio::io::duplex(1 << 20);
        let (far, server) = tokio::io::duplex(1 << 20);
        let (near_read, near_write) = tokio::io::split(near);
        let (far_read, far_write) = tokio::io::split(far);
        delay_one_way(near_read, far_write);
        delay_one_way(far_read, near_write);
        tokio::spawn(russh_sftp::server::run(server, MemServer(files)));
        client
    }

    fn content() -> Vec<u8> {
        (0..FILE_LEN).map(|i| (i % 251) as u8).collect()
    }

    /// One request per round trip would take `FILE_LEN / READ_CAP` = 32 of them.
    fn assert_pipelined(elapsed: Duration) {
        assert!(
            elapsed < ROUND_TRIP * 8,
            "took {elapsed:?}, about {} round trips: requests are not pipelined",
            elapsed.as_millis() / ROUND_TRIP.as_millis()
        );
    }

    #[tokio::test(start_paused = true)]
    async fn a_download_keeps_reads_in_flight() {
        let files = Files::default();
        files.lock().unwrap().insert("/f".into(), content());
        let session = start_session(slow_link(files)).await.unwrap();

        let started = Instant::now();
        let mut remote = session.open("/f").await.unwrap();
        let mut local = Vec::new();
        pump(&mut remote, &mut local, &CancellationToken::new(), |_| {})
            .await
            .unwrap();
        let elapsed = started.elapsed();

        assert!(local == content(), "downloaded bytes differ");
        assert_pipelined(elapsed);
    }

    #[tokio::test(start_paused = true)]
    async fn an_upload_keeps_writes_in_flight() {
        let files = Files::default();
        let session = start_session(slow_link(files.clone())).await.unwrap();

        let started = Instant::now();
        let mut remote = session.create("/f").await.unwrap();
        let data = content();
        pump(
            &mut &data[..],
            &mut remote,
            &CancellationToken::new(),
            |_| {},
        )
        .await
        .unwrap();
        remote.shutdown().await.unwrap();
        let elapsed = started.elapsed();

        assert!(
            files.lock().unwrap()["/f"] == content(),
            "uploaded bytes differ"
        );
        assert_pipelined(elapsed);
    }
}
