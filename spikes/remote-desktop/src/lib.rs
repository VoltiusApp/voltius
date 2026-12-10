use std::fmt::{Debug, Display};
use std::io;
use std::pin::Pin;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;
use std::task::{Context, Poll};
use std::time::{Duration, Instant};

use tokio::io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt, ReadBuf};

pub fn env(key: &str, default: &str) -> String {
    std::env::var(key).unwrap_or_else(|_| default.to_owned())
}

pub fn run_duration() -> Duration {
    Duration::from_secs(env("DURATION", "20").parse().unwrap_or(20))
}

pub fn dbg_err<E: Debug>(e: E) -> anyhow::Error {
    anyhow::anyhow!("{e:?}")
}

pub async fn tls_fetch(host: &str, rx: Arc<AtomicU64>) -> anyhow::Result<()> {
    let mut roots = rustls::RootCertStore::empty();
    roots.add_parsable_certificates(rustls_native_certs::load_native_certs().certs);
    let config = rustls::ClientConfig::builder()
        .with_root_certificates(roots)
        .with_no_client_auth();
    let tcp = tokio::net::TcpStream::connect((host, 443)).await?;
    let mut tls = tokio_rustls::TlsConnector::from(Arc::new(config))
        .connect(rustls::pki_types::ServerName::try_from(host.to_owned())?, Counted::new(tcp, rx))
        .await?;
    tls.write_all(format!("HEAD / HTTP/1.1\r\nHost: {host}\r\nConnection: close\r\n\r\n").as_bytes())
        .await?;
    let mut buf = Vec::new();
    let _ = tls.read_to_end(&mut buf).await;
    anyhow::ensure!(buf.starts_with(b"HTTP/"), "no HTTP response");
    Ok(())
}

// Env-gated so every probe links the same TLS stack as baseline.
pub async fn shared_tls_path() {
    if let Ok(host) = std::env::var("SHARED_TLS_HOST") {
        let _ = tls_fetch(&host, Arc::default()).await;
    }
}

pub struct Counted<S> {
    inner: S,
    rx: Arc<AtomicU64>,
}

impl<S> Counted<S> {
    pub fn new(inner: S, rx: Arc<AtomicU64>) -> Self {
        Self { inner, rx }
    }
}

impl<S: AsyncRead + Unpin> AsyncRead for Counted<S> {
    fn poll_read(mut self: Pin<&mut Self>, cx: &mut Context<'_>, buf: &mut ReadBuf<'_>) -> Poll<io::Result<()>> {
        let before = buf.filled().len();
        let res = Pin::new(&mut self.inner).poll_read(cx, buf);
        self.rx.fetch_add((buf.filled().len() - before) as u64, Ordering::Relaxed);
        res
    }
}

impl<S: AsyncWrite + Unpin> AsyncWrite for Counted<S> {
    fn poll_write(mut self: Pin<&mut Self>, cx: &mut Context<'_>, buf: &[u8]) -> Poll<io::Result<usize>> {
        Pin::new(&mut self.inner).poll_write(cx, buf)
    }

    fn poll_flush(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<io::Result<()>> {
        Pin::new(&mut self.inner).poll_flush(cx)
    }

    fn poll_shutdown(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<io::Result<()>> {
        Pin::new(&mut self.inner).poll_shutdown(cx)
    }
}

#[derive(Clone, Copy, Default)]
struct Usage {
    rss_kb: Option<u64>,
    peak_rss_kb: Option<u64>,
    cpu_s: Option<f64>,
}

#[cfg(unix)]
fn usage() -> Usage {
    let status = std::fs::read_to_string("/proc/self/status").unwrap_or_default();
    let field = |name: &str| {
        status.lines().find_map(|l| {
            l.strip_prefix(name)
                .and_then(|v| v.trim().trim_end_matches("kB").trim().parse().ok())
        })
    };
    let mut ru: libc::rusage = unsafe { std::mem::zeroed() };
    unsafe { libc::getrusage(libc::RUSAGE_SELF, &mut ru) };
    let secs = |t: libc::timeval| t.tv_sec as f64 + t.tv_usec as f64 / 1e6;
    Usage {
        rss_kb: field("VmRSS:"),
        peak_rss_kb: field("VmHWM:").or(Some(ru.ru_maxrss as u64)),
        cpu_s: Some(secs(ru.ru_utime) + secs(ru.ru_stime)),
    }
}

#[cfg(not(unix))]
fn usage() -> Usage {
    Usage::default()
}

pub struct Stats {
    pub rx: Arc<AtomicU64>,
    start: Instant,
    connected_at: Option<Instant>,
    at_connect: Usage,
    first_frame: Option<Duration>,
    width: u64,
    height: u64,
    updates: u64,
    rects: u64,
    changed_px: u64,
    bbox_px: u64,
}

impl Default for Stats {
    fn default() -> Self {
        Self {
            rx: Arc::default(),
            start: Instant::now(),
            connected_at: None,
            at_connect: Usage::default(),
            first_frame: None,
            width: 0,
            height: 0,
            updates: 0,
            rects: 0,
            changed_px: 0,
            bbox_px: 0,
        }
    }
}

fn ms(d: Duration) -> String {
    format!("{:.1}", d.as_secs_f64() * 1000.0)
}

fn opt<T: Display>(v: Option<T>) -> String {
    v.map_or_else(|| "null".to_owned(), |v| v.to_string())
}

fn quote(s: &str) -> String {
    let mut out = String::from("\"");
    for c in s.chars() {
        match c {
            '"' => out.push_str("\\\""),
            '\\' => out.push_str("\\\\"),
            c if c.is_control() => out.push(' '),
            c => out.push(c),
        }
    }
    out.push('"');
    out
}

impl Stats {
    pub fn connected(&mut self) {
        self.connected_at = Some(Instant::now());
        self.at_connect = usage();
    }

    pub fn set_size(&mut self, width: u16, height: u16) {
        self.width = width.into();
        self.height = height.into();
    }

    pub fn rect(&mut self, width: u64, height: u64) {
        self.rects += 1;
        self.changed_px += width * height;
        if self.first_frame.is_none() {
            self.first_frame = Some(self.start.elapsed());
        }
    }

    pub fn update(&mut self, bbox_px: u64) {
        self.updates += 1;
        self.bbox_px += bbox_px;
    }

    pub fn finish(&self, protocol: &str, extra: &[(&str, String)], result: anyhow::Result<()>) -> i32 {
        let end = usage();
        let frame_px = self.width * self.height;
        let ratio = (self.updates > 0 && frame_px > 0)
            .then(|| format!("{:.4}", self.changed_px as f64 / (self.updates * frame_px) as f64));
        let frames = (frame_px > 0).then(|| format!("{:.1}", self.changed_px as f64 / frame_px as f64));
        let session_cpu = end.cpu_s.zip(self.at_connect.cpu_s).map(|(e, c)| format!("{:.3}", e - c));
        let mut fields: Vec<(&str, String)> = vec![
            ("protocol", quote(protocol)),
            ("ok", result.is_ok().to_string()),
            ("error", result.as_ref().err().map_or_else(|| "null".to_owned(), |e| quote(&format!("{e:#}")))),
            ("connect_ms", opt(self.connected_at.map(|t| ms(t - self.start)))),
            ("first_frame_ms", opt(self.first_frame.map(ms))),
            ("session_s", opt(self.connected_at.map(|t| format!("{:.1}", t.elapsed().as_secs_f64())))),
            ("width", self.width.to_string()),
            ("height", self.height.to_string()),
            ("updates", self.updates.to_string()),
            ("rects", self.rects.to_string()),
            ("changed_px", self.changed_px.to_string()),
            ("bbox_px", self.bbox_px.to_string()),
            ("frame_px", frame_px.to_string()),
            ("changed_ratio", opt(ratio)),
            ("full_frame_equivalents", opt(frames)),
            ("bytes_rx", self.rx.load(Ordering::Relaxed).to_string()),
            ("rss_after_connect_kb", opt(self.at_connect.rss_kb)),
            ("peak_rss_kb", opt(end.peak_rss_kb)),
            ("cpu_total_s", opt(end.cpu_s.map(|c| format!("{c:.3}")))),
            ("cpu_session_s", opt(session_cpu)),
        ];
        fields.push(("scenario", quote(&env("SCENARIO", "active"))));
        fields.extend(extra.iter().map(|(k, v)| (*k, quote(v))));
        let body: Vec<String> = fields.iter().map(|(k, v)| format!("\"{k}\":{v}")).collect();
        println!("{{{}}}", body.join(","));
        i32::from(result.is_err())
    }
}
