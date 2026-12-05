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
use std::io;
use std::ops::{Deref, DerefMut};
use std::pin::Pin;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;
use std::task::{Context, Poll};
use std::time::Duration;
use tokio::io::{AsyncRead, AsyncWrite, ReadBuf};
use tokio::sync::Mutex;
use tokio::time::{sleep_until, timeout, Instant};
use tokio_util::sync::CancellationToken;

pub const LINK_POLL: Duration = Duration::from_secs(1);
pub const LINK_PROBE: Duration = Duration::from_secs(5);
/// How long the server may stay silent during a browsing call (listing, stat, rename, open)
/// before the link counts as dead. Transfers have the stall watchdog in `unless_lost` instead.
pub const BROWSE_TIMEOUT: Duration = Duration::from_secs(10);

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
) -> Result<Sftp, String> {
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

/// Requests in flight per open file: about 2 MiB each way (reads up to 256 KiB, writes
/// 32 KiB), like OpenSSH's `sftp -R 64 -B 32768`.
const READS_IN_FLIGHT: usize = 8;
const WRITES_IN_FLIGHT: usize = 64;
/// russh-sftp starts a request's timer once it is written, so a reply queued behind 2 MiB
/// of others needs this long on a slow link (60 s is ~35 KB/s). Browsing uses `bounded`.
const REQUEST_TIMEOUT_SECS: u64 = 60;

/// An SFTP session that also knows when its server last sent anything.
pub struct Sftp {
    session: SftpSession,
    heard: Arc<Heard>,
}

impl Deref for Sftp {
    type Target = SftpSession;

    fn deref(&self) -> &SftpSession {
        &self.session
    }
}

impl DerefMut for Sftp {
    fn deref_mut(&mut self) -> &mut SftpSession {
        &mut self.session
    }
}

/// When bytes last arrived, as milliseconds after `born`.
struct Heard {
    born: Instant,
    last_ms: AtomicU64,
}

impl Heard {
    fn new() -> Self {
        Self {
            born: Instant::now(),
            last_ms: AtomicU64::new(0),
        }
    }

    fn now(&self) {
        let ms = u64::try_from(self.born.elapsed().as_millis()).unwrap_or(u64::MAX);
        self.last_ms.fetch_max(ms, Ordering::Relaxed);
    }

    fn last(&self) -> Instant {
        self.born + Duration::from_millis(self.last_ms.load(Ordering::Relaxed))
    }
}

/// Passes `inner` through and notes in `heard` whenever a read returns bytes.
struct Listened<S> {
    inner: S,
    heard: Arc<Heard>,
}

impl<S: AsyncRead + Unpin> AsyncRead for Listened<S> {
    fn poll_read(
        mut self: Pin<&mut Self>,
        cx: &mut Context<'_>,
        buf: &mut ReadBuf<'_>,
    ) -> Poll<io::Result<()>> {
        let before = buf.filled().len();
        let polled = Pin::new(&mut self.inner).poll_read(cx, buf);
        if matches!(polled, Poll::Ready(Ok(()))) && buf.filled().len() > before {
            self.heard.now();
        }
        polled
    }
}

impl<S: AsyncWrite + Unpin> AsyncWrite for Listened<S> {
    fn poll_write(
        mut self: Pin<&mut Self>,
        cx: &mut Context<'_>,
        buf: &[u8],
    ) -> Poll<io::Result<usize>> {
        Pin::new(&mut self.inner).poll_write(cx, buf)
    }

    fn poll_flush(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<io::Result<()>> {
        Pin::new(&mut self.inner).poll_flush(cx)
    }

    fn poll_shutdown(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<io::Result<()>> {
        Pin::new(&mut self.inner).poll_shutdown(cx)
    }
}

/// Starts the SFTP protocol on `stream` with pipelined reads and writes.
pub(crate) async fn start_session<S>(stream: S) -> Result<Sftp, SftpError>
where
    S: AsyncRead + AsyncWrite + Unpin + Send + 'static,
{
    let config = SftpConfig {
        max_concurrent_reads: READS_IN_FLIGHT,
        max_concurrent_writes: WRITES_IN_FLIGHT,
        request_timeout_secs: REQUEST_TIMEOUT_SECS,
        ..SftpConfig::default()
    };
    let heard = Arc::new(Heard::new());
    let stream = Listened {
        inner: stream,
        heard: Arc::clone(&heard),
    };
    let session = SftpSession::new_with_config(stream, config).await?;
    Ok(Sftp { session, heard })
}

/// `call` on `sftp`, failing as `Timeout` (a dead transport) once the server has sent
/// nothing for `BROWSE_TIMEOUT`. Each READDIR round of a long listing gets its own window.
/// Replies to other users of the session (a transfer) count too, so behind a busy transfer
/// a stuck call falls back to the request timeout.
pub(crate) async fn bounded<T>(
    sftp: &Sftp,
    call: impl Future<Output = Result<T, SftpError>>,
) -> Result<T, SftpError> {
    let started = Instant::now();
    let quiet_since = || sftp.heard.last().max(started);
    tokio::pin!(call);
    loop {
        let since = quiet_since();
        tokio::select! {
            biased;
            done = &mut call => return done,
            () = sleep_until(since + BROWSE_TIMEOUT) => {
                if quiet_since() == since {
                    return Err(SftpError::Timeout);
                }
            }
        }
    }
}

/// The lock and the round trip both count against the caller's timeout.
async fn answers(session: &Mutex<Sftp>) -> Result<(), SftpError> {
    session.lock().await.canonicalize(".").await.map(|_| ())
}

#[async_trait]
pub trait SftpReopen: Send + Sync {
    async fn open(&self) -> Result<Sftp, AppError>;

    fn closed_now(&self) -> bool;

    fn closed(&self) -> &CancellationToken;

    async fn dead(&self, session: &Mutex<Sftp>) -> bool {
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

    async fn open_bounded(&self) -> Result<Sftp, AppError> {
        timeout(LINK_PROBE, self.open())
            .await
            .map_err(|_| self.open_timed_out())?
    }

    /// Open a fresh channel and swap it into the shared session in place, so every
    /// holder of the same `Arc` heals. The open and the lock are each bounded.
    async fn reopen(&self, session: &Mutex<Sftp>) -> Result<(), String> {
        let fresh = self.open_bounded().await?;
        let mut sftp = timeout(LINK_PROBE, session.lock())
            .await
            .map_err(|_| "Timed out waiting for the SFTP session".to_string())?;
        *sftp = fresh;
        Ok(())
    }

    async fn wait(
        &self,
        session: &Mutex<Sftp>,
        token: &CancellationToken,
        deadline: Instant,
    ) -> Result<(), AppError> {
        wait_for_link(|| revive(self, session), token, self.closed(), deadline).await
    }
}

async fn revive<L: SftpReopen + ?Sized>(link: &L, session: &Mutex<Sftp>) -> bool {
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
    async fn open(&self) -> Result<Sftp, AppError> {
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

    async fn linked(opts: ProcOptions) -> (Arc<SftpLink<TestClient>>, Mutex<Sftp>) {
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
    use super::{bounded, start_session, BROWSE_TIMEOUT};
    use crate::commands::sftp::dir::tests::{handle_path, read_at};
    use crate::commands::sftp::pump;
    use crate::device_files::server::ok;
    use russh_sftp::protocol::{
        Data, File, FileAttributes, Handle, Name, OpenFlags, SftpHandle, Status, StatusCode,
    };
    use std::collections::HashMap;
    use std::sync::{Arc, Mutex};
    use tokio::io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt, DuplexStream};
    use tokio::sync::mpsc;
    use tokio::time::{sleep_until, Duration, Instant};
    use tokio_util::sync::CancellationToken;

    /// One way; a request and its reply cost twice this.
    const DELAY: Duration = Duration::from_millis(10);
    const ROUND_TRIP: Duration = Duration::from_millis(20);
    /// The most one READ returns, like servers that cap reads below what the client asks.
    const READ_CAP: usize = 32 * 1024;
    const FILE_LEN: usize = 32 * READ_CAP;
    /// A slow link, bytes per second: 2 MiB in flight take ~21 s to drain, 8 MiB ~84 s.
    const SLOW: u64 = 100_000;
    /// Larger than 32 reads of 256 KiB, so too many reads in flight would show.
    const SLOW_FILE_LEN: usize = 12 << 20;
    /// Names per READDIR reply, as OpenSSH sends them.
    const NAMES_PER_READDIR: usize = 100;
    /// Long names, ~245 bytes per entry with its longname: about 20 s at `SLOW`, well past
    /// `BROWSE_TIMEOUT`.
    const LONG_LISTING: usize = 8000;

    type Files = Arc<Mutex<HashMap<String, Vec<u8>>>>;

    /// In-memory files in one flat directory; handles are the paths. A READ returns at most
    /// `read_cap`, `listed` is how far each open listing has got.
    struct MemServer {
        files: Files,
        read_cap: usize,
        listed: HashMap<String, usize>,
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
            let mut files = self.files.lock().unwrap();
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
            let files = self.files.lock().unwrap();
            let content = files.get(handle_path(&handle)).ok_or(StatusCode::Failure)?;
            read_at(id, content, offset, (len as usize).min(self.read_cap))
        }

        async fn write(
            &mut self,
            id: u32,
            handle: SftpHandle,
            offset: u64,
            data: Vec<u8>,
        ) -> Result<Status, StatusCode> {
            let mut files = self.files.lock().unwrap();
            let content = files
                .get_mut(handle_path(&handle))
                .ok_or(StatusCode::Failure)?;
            let end = offset as usize + data.len();
            if content.len() < end {
                content.resize(end, 0);
            }
            content[offset as usize..end].copy_from_slice(&data);
            Ok(ok(id))
        }

        async fn opendir(&mut self, id: u32, path: String) -> Result<Handle, StatusCode> {
            self.listed.insert(path.clone(), 0);
            Ok(Handle {
                id,
                handle: path.into(),
            })
        }

        async fn readdir(&mut self, id: u32, handle: SftpHandle) -> Result<Name, StatusCode> {
            let at = self
                .listed
                .get_mut(handle_path(&handle))
                .ok_or(StatusCode::Failure)?;
            let files: Vec<File> = self
                .files
                .lock()
                .unwrap()
                .keys()
                .skip(*at)
                .take(NAMES_PER_READDIR)
                .map(|path| File::new(path.trim_start_matches('/'), FileAttributes::empty()))
                .collect();
            if files.is_empty() {
                return Err(StatusCode::Eof);
            }
            *at += files.len();
            Ok(Name { id, files })
        }

        async fn close(&mut self, id: u32, _: SftpHandle) -> Result<Status, StatusCode> {
            Ok(ok(id))
        }
    }

    /// Copies `from` into `to`, each chunk arriving `DELAY` after it was sent. With a `rate`
    /// in bytes per second, a chunk is sent only once the ones before it have gone out.
    /// Chunks still overlap in flight, as on a real link.
    fn delay_one_way(
        mut from: impl AsyncRead + Unpin + Send + 'static,
        mut to: impl AsyncWrite + Unpin + Send + 'static,
        rate: Option<u64>,
    ) {
        let (tx, mut rx) = mpsc::unbounded_channel::<(Instant, Vec<u8>)>();
        tokio::spawn(async move {
            let mut buf = vec![0u8; 1 << 16];
            let mut free_at = Instant::now();
            while let Ok(n @ 1..) = from.read(&mut buf).await {
                let sent = match rate {
                    Some(rate) => {
                        free_at = free_at.max(Instant::now())
                            + Duration::from_secs_f64(n as f64 / rate as f64);
                        free_at
                    }
                    None => Instant::now(),
                };
                if tx.send((sent + DELAY, buf[..n].to_vec())).is_err() {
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

    /// A client stream reaching a `MemServer` over a link with `DELAY` and `rate` each way.
    fn link_to(files: Files, rate: Option<u64>, read_cap: usize) -> DuplexStream {
        let (client, near) = tokio::io::duplex(1 << 20);
        let (far, server) = tokio::io::duplex(1 << 20);
        let (near_read, near_write) = tokio::io::split(near);
        let (far_read, far_write) = tokio::io::split(far);
        delay_one_way(near_read, far_write, rate);
        delay_one_way(far_read, near_write, rate);
        tokio::spawn(russh_sftp::server::run(
            server,
            MemServer {
                files,
                read_cap,
                listed: HashMap::new(),
            },
        ));
        client
    }

    fn content(len: usize) -> Vec<u8> {
        (0..len).map(|i| (i % 251) as u8).collect()
    }

    /// Downloads a file of `len` bytes through `pump` and returns how long it took.
    async fn download(rate: Option<u64>, read_cap: usize, len: usize) -> Duration {
        let files = Files::default();
        files.lock().unwrap().insert("/f".into(), content(len));
        let session = start_session(link_to(files, rate, read_cap)).await.unwrap();

        let started = Instant::now();
        let mut remote = session.open("/f").await.unwrap();
        let mut local = Vec::new();
        pump(&mut remote, &mut local, &CancellationToken::new(), |_| {})
            .await
            .unwrap();
        let elapsed = started.elapsed();

        assert!(local == content(len), "downloaded bytes differ");
        elapsed
    }

    /// Uploads a file of `len` bytes through `pump` and returns how long it took.
    async fn upload(rate: Option<u64>, len: usize) -> Duration {
        let files = Files::default();
        let session = start_session(link_to(files.clone(), rate, usize::MAX))
            .await
            .unwrap();

        let started = Instant::now();
        let mut remote = session.create("/f").await.unwrap();
        let data = content(len);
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

        assert!(files.lock().unwrap()["/f"] == data, "uploaded bytes differ");
        elapsed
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
        assert_pipelined(download(None, READ_CAP, FILE_LEN).await);
    }

    #[tokio::test(start_paused = true)]
    async fn an_upload_keeps_writes_in_flight() {
        assert_pipelined(upload(None, FILE_LEN).await);
    }

    /// Replies queued behind the ones in flight must not run into the request timeout.
    #[tokio::test(start_paused = true)]
    async fn a_download_finishes_on_a_slow_link() {
        download(Some(SLOW), usize::MAX, SLOW_FILE_LEN).await;
    }

    #[tokio::test(start_paused = true)]
    async fn an_upload_finishes_on_a_slow_link() {
        upload(Some(SLOW), SLOW_FILE_LEN).await;
    }

    /// The browse timeout counts silence, not the whole listing, so a slow link that keeps
    /// answering READDIR rounds can list a folder that takes longer than it in total.
    #[tokio::test(start_paused = true)]
    async fn a_long_listing_finishes_on_a_slow_link() {
        let files = Files::default();
        files
            .lock()
            .unwrap()
            .extend((0..LONG_LISTING).map(|i| (format!("/{i:0>100}"), Vec::new())));
        let session = start_session(link_to(files, Some(SLOW), READ_CAP))
            .await
            .unwrap();

        let started = Instant::now();
        let listed = bounded(&session, session.read_dir("/")).await.unwrap();
        let elapsed = started.elapsed();

        assert_eq!(listed.count(), LONG_LISTING);
        assert!(
            elapsed > BROWSE_TIMEOUT,
            "took {elapsed:?}: too quick to tell a per-round timeout from a total one"
        );
    }
}
