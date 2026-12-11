use std::io;
use std::io::Write as _;
use std::pin::Pin;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;
use std::task::{Context, Poll};
use std::time::{Duration, Instant};

use futures_util::future::BoxFuture;
use tokio::io::{AsyncRead, AsyncWrite, ReadBuf};
use tokio::net::TcpStream;
use tokio::sync::mpsc::{self, UnboundedReceiver, UnboundedSender};
use tokio::task::JoinHandle;
use tokio_rustls::rustls::pki_types::CertificateDer;
use voltius_desktop::rdp::{Login, Rdp};
use voltius_desktop::vnc::{Auth, Vnc};
use voltius_desktop::{
    Command, ConnectInfo, DesktopError, FrameSink, Framebuffer, Input, Prompt, Protocol, Screen,
    Security, ServerEvent, Surface,
};

use super::pinned::PinnedTls;
use super::{DesktopProtocol, Refusal, HANDSHAKE_TIMEOUT};
use crate::commands::sftp::paste::encode_png;
use crate::error::AppError;
use crate::known_hosts::KnownHostsStore;
use crate::tls::tls_fingerprint;

const SESSION_START: Duration = Duration::from_secs(60);

struct Unasked;

impl Prompt for Unasked {
    fn password(&self) -> BoxFuture<'_, Result<String, DesktopError>> {
        Box::pin(async { Err(DesktopError::Cancelled) })
    }
}

struct Recorder {
    frames: UnboundedSender<Vec<u8>>,
    events: UnboundedSender<ServerEvent>,
}

impl FrameSink for Recorder {
    fn frame(&self, bytes: Vec<u8>) {
        let _ = self.frames.send(bytes);
    }

    fn event(&self, event: ServerEvent) {
        let _ = self.events.send(event);
    }
}

struct Running<S: voltius_desktop::Surface> {
    screen: Screen<S>,
    commands: mpsc::Sender<Command>,
    frames: UnboundedReceiver<Vec<u8>>,
    events: UnboundedReceiver<ServerEvent>,
    task: JoinHandle<Result<(), DesktopError>>,
}

impl<S: voltius_desktop::Surface> Running<S> {
    fn start<P: Protocol<Surface = S>>(protocol: P, surface: S) -> Self {
        let (frames, frames_rx) = mpsc::unbounded_channel();
        let (events, events_rx) = mpsc::unbounded_channel();
        let screen = Screen::new(surface, Arc::new(Recorder { frames, events }));
        let (commands, received) = mpsc::channel(8);
        let task = tokio::spawn(protocol.run(screen.clone(), received));
        Self {
            screen,
            commands,
            frames: frames_rx,
            events: events_rx,
            task,
        }
    }

    async fn first_frame(&mut self) {
        let frame = tokio::time::timeout(SESSION_START, self.frames.recv())
            .await
            .expect("a first frame in time")
            .expect("the session is running");
        assert!(!frame.is_empty());
        self.screen.ack();
    }

    async fn event(&mut self, limit: Duration, wanted: impl Fn(&ServerEvent) -> bool) -> bool {
        let wait = async {
            loop {
                tokio::select! {
                    Some(_) = self.frames.recv() => self.screen.ack(),
                    event = self.events.recv() => match event {
                        Some(event) if wanted(&event) => return true,
                        Some(_) => {}
                        None => return false,
                    },
                }
            }
        };
        tokio::time::timeout(limit, wait).await.unwrap_or(false)
    }

    async fn send(&self, command: Command) {
        self.commands.send(command).await.unwrap();
    }

    async fn measure(&mut self, phase: &'static str, wire: &AtomicU64, length: Duration) -> Sample {
        let (cpu, bytes, start) = (cpu_ms(), wire.load(Ordering::Relaxed), Instant::now());
        let (mut frames, mut frame_bytes) = (0, 0);
        let deadline = tokio::time::sleep(length);
        tokio::pin!(deadline);
        loop {
            tokio::select! {
                _ = &mut deadline => break,
                Some(frame) = self.frames.recv() => {
                    frames += 1;
                    frame_bytes += frame.len() as u64;
                    self.screen.ack();
                }
                Some(_) = self.events.recv() => {}
            }
        }
        Sample {
            phase,
            secs: start.elapsed().as_secs_f64(),
            frames,
            frame_bytes,
            wire: wire.load(Ordering::Relaxed) - bytes,
            cpu_ms: cpu_ms() - cpu,
        }
    }

    fn snapshot(&self, name: &str) {
        let Ok(dir) = std::env::var("VOLTIUS_BENCH_SHOTS") else {
            return;
        };
        let (width, height, rgba) = self.screen.with(|s| {
            let (w, h) = s.size();
            let rows: Vec<u8> = (0..h).flat_map(|y| s.rgba_row(y, 0, w).to_vec()).collect();
            (w, h, rows)
        });
        let png = encode_png(&rgba, width.into(), height.into()).unwrap();
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(format!("{dir}/{name}.png"), png).unwrap();
    }

    async fn close(self) {
        drop(self.commands);
        tokio::time::timeout(HANDSHAKE_TIMEOUT, self.task)
            .await
            .unwrap()
            .unwrap()
            .unwrap();
    }
}

fn live_env(name: &str) -> String {
    std::env::var(name).unwrap_or_else(|_| panic!("{name} is not set"))
}

fn split(addr: &str) -> (&str, u16) {
    let (host, port) = addr.rsplit_once(':').unwrap();
    (host, port.parse().unwrap())
}

fn hook<'a>(
    protocol: DesktopProtocol,
    addr: &'a str,
    known_hosts: &'a KnownHostsStore,
    refusal: &'a Refusal,
) -> PinnedTls<'a> {
    let (host, port) = split(addr);
    PinnedTls {
        server: protocol.server(),
        host,
        port,
        known_hosts,
        prompt: None,
        refusal,
    }
}

struct Counted<S> {
    inner: S,
    read: Arc<AtomicU64>,
}

impl<S: AsyncRead + Unpin> AsyncRead for Counted<S> {
    fn poll_read(
        mut self: Pin<&mut Self>,
        cx: &mut Context<'_>,
        buf: &mut ReadBuf<'_>,
    ) -> Poll<io::Result<()>> {
        let before = buf.filled().len();
        let polled = Pin::new(&mut self.inner).poll_read(cx, buf);
        let read = (buf.filled().len() - before) as u64;
        self.read.fetch_add(read, Ordering::Relaxed);
        polled
    }
}

impl<S: AsyncWrite + Unpin> AsyncWrite for Counted<S> {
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

async fn counted(addr: &str) -> (Counted<TcpStream>, Arc<AtomicU64>) {
    let inner = TcpStream::connect(addr).await.unwrap();
    inner.set_nodelay(true).unwrap();
    let read = Arc::new(AtomicU64::new(0));
    (
        Counted {
            inner,
            read: read.clone(),
        },
        read,
    )
}

#[cfg(unix)]
fn cpu_ms() -> u64 {
    let mut usage: libc::rusage = unsafe { std::mem::zeroed() };
    unsafe { libc::getrusage(libc::RUSAGE_SELF, &mut usage) };
    let ms = |t: libc::timeval| t.tv_sec as u64 * 1000 + t.tv_usec as u64 / 1000;
    ms(usage.ru_utime) + ms(usage.ru_stime)
}

#[cfg(windows)]
fn cpu_ms() -> u64 {
    use windows_sys::Win32::Foundation::FILETIME;
    use windows_sys::Win32::System::Threading::{GetCurrentProcess, GetProcessTimes};
    let zero = FILETIME {
        dwLowDateTime: 0,
        dwHighDateTime: 0,
    };
    let [mut created, mut exited, mut kernel, mut user] = [zero; 4];
    unsafe {
        GetProcessTimes(
            GetCurrentProcess(),
            &mut created,
            &mut exited,
            &mut kernel,
            &mut user,
        )
    };
    let ms =
        |t: FILETIME| ((u64::from(t.dwHighDateTime) << 32) | u64::from(t.dwLowDateTime)) / 10_000;
    ms(kernel) + ms(user)
}

struct Sample {
    phase: &'static str,
    secs: f64,
    frames: u64,
    frame_bytes: u64,
    wire: u64,
    cpu_ms: u64,
}

fn report(server: &str, samples: &[Sample]) {
    let mut table = format!(
        "\n### {server}\n\n| Phase | Frames/s | Network KB/s | Pixels to the UI MB/s | Client CPU ms/s |\n| --- | --- | --- | --- | --- |\n"
    );
    for s in samples {
        table += &format!(
            "| {} | {:.1} | {:.0} | {:.1} | {:.0} |\n",
            s.phase,
            s.frames as f64 / s.secs,
            s.wire as f64 / 1024.0 / s.secs,
            s.frame_bytes as f64 / 1_048_576.0 / s.secs,
            s.cpu_ms as f64 / s.secs,
        );
    }
    println!("{table}");
    if let Ok(path) = std::env::var("GITHUB_STEP_SUMMARY") {
        let mut file = std::fs::OpenOptions::new().append(true).open(path).unwrap();
        file.write_all(table.as_bytes()).unwrap();
    }
}

fn key(code: &str, key: &str, down: bool) -> Input {
    Input::Key {
        code: code.to_owned(),
        key: key.to_owned(),
        down,
    }
}

fn press(code: &str, name: &str) -> Vec<Input> {
    vec![key(code, name, true), key(code, name, false)]
}

fn typed(text: &str) -> Vec<Input> {
    text.chars()
        .flat_map(|c| {
            let code = match c {
                'a'..='z' => format!("Key{}", c.to_ascii_uppercase()),
                '0'..='9' => format!("Digit{c}"),
                ' ' => "Space".to_owned(),
                '/' => "Slash".to_owned(),
                '\\' => "Backslash".to_owned(),
                _ => panic!("no key for {c:?}"),
            };
            press(&code, &c.to_string())
        })
        .collect()
}

async fn start_workload(running: &Running<impl Surface>, server: &str) {
    let opening = match server {
        "windows" => {
            let run = vec![
                key("MetaLeft", "Meta", true),
                key("KeyR", "r", true),
                key("KeyR", "r", false),
                key("MetaLeft", "Meta", false),
            ];
            running.send(Command::Input(run)).await;
            tokio::time::sleep(Duration::from_secs(3)).await;
            typed("cmd /k dir /s \\windows")
        }
        _ => vec![Input::Pointer {
            x: 800,
            y: 200,
            buttons: 0,
        }],
    };
    running.send(Command::Input(opening)).await;
    running.send(Command::Input(press("Enter", "Enter"))).await;
}

async fn bench<S: Surface>(mut running: Running<S>, server: &str, label: &str, wire: &AtomicU64) {
    running.first_frame().await;
    let settle = running
        .measure("sign-in", wire, Duration::from_secs(20))
        .await;
    running.snapshot(&format!("{label}-steady"));
    let steady = running
        .measure("steady", wire, Duration::from_secs(10))
        .await;
    start_workload(&running, server).await;
    let busy = running
        .measure("scrolling text", wire, Duration::from_secs(15))
        .await;
    running.snapshot(&format!("{label}-scrolling"));
    running
        .send(Command::Resize {
            width: 1600,
            height: 900,
            scale: 200,
        })
        .await;
    running
        .measure("scaled", wire, Duration::from_secs(5))
        .await;
    running.snapshot(&format!("{label}-scaled-200"));
    report(label, &[settle, steady, busy]);
    running.close().await;
}

async fn x509_vnc(addr: &str, pin: &str) -> Result<(Vnc, Framebuffer, ConnectInfo), AppError> {
    let (host, port) = split(addr);
    let store = KnownHostsStore::pinned(&[(host, port, pin)]);
    let refusal = Refusal::default();
    let tls = hook(DesktopProtocol::Vnc, addr, &store, &refusal);
    let auth = Auth {
        username: None,
        password: Some(live_env("VOLTIUS_VNC_TEST_PASSWORD")),
        prompt: &Unasked,
        tls: Some(&tls),
        require_tls: false,
    };
    let tcp = TcpStream::connect(addr).await.unwrap();
    Vnc::connect(Box::new(tcp), auth, HANDSHAKE_TIMEOUT)
        .await
        .map_err(|e| refusal.or(e))
}

#[tokio::test]
#[ignore = "needs TigerVNC with X509Vnc: set VOLTIUS_VNC_TLS_ADDR, VOLTIUS_VNC_TLS_CERT (DER) and VOLTIUS_VNC_TEST_PASSWORD"]
async fn live_x509_vnc_server() {
    let addr = live_env("VOLTIUS_VNC_TLS_ADDR");
    let cert = CertificateDer::from(std::fs::read(live_env("VOLTIUS_VNC_TLS_CERT")).unwrap());

    let err = x509_vnc(&addr, "tls-sha256:00").await.err().unwrap();
    assert!(err.to_string().contains("Host key changed"), "{err}");

    let (vnc, framebuffer, info) = x509_vnc(&addr, &tls_fingerprint(&cert)).await.unwrap();
    assert_eq!(info.security, Security::VencryptX509);
    let mut running = Running::start(vnc, framebuffer);
    running.first_frame().await;
    running.close().await;
}

async fn rdp_session(
    addr: &str,
    store: &KnownHostsStore,
) -> (
    Running<<Rdp as Protocol>::Surface>,
    ConnectInfo,
    Arc<AtomicU64>,
) {
    let refusal = Refusal::default();
    let tls = hook(DesktopProtocol::Rdp, addr, store, &refusal);
    let login = Login {
        username: Some(live_env("VOLTIUS_RDP_TEST_USER")),
        password: Some(live_env("VOLTIUS_RDP_TEST_PASSWORD")),
        domain: std::env::var("VOLTIUS_RDP_TEST_DOMAIN").ok(),
        prompt: &Unasked,
        tls: &tls,
        kerberos: None,
    };
    let (tcp, wire) = counted(addr).await;
    let (rdp, image, info) = Rdp::connect(
        Box::new(tcp),
        split(addr).0,
        login,
        (1024, 768),
        HANDSHAKE_TIMEOUT,
    )
    .await
    .map_err(|e| refusal.or(e))
    .unwrap();
    (Running::start(rdp, image), info, wire)
}

#[tokio::test]
#[ignore = "needs the RDP server of live_rdp_server; VOLTIUS_BENCH_SERVER=windows types a command into the Run dialog, otherwise the pointer goes to an xterm waiting for Enter"]
async fn bench_rdp_server() {
    let addr = live_env("VOLTIUS_RDP_TEST_ADDR");
    let server = live_env("VOLTIUS_BENCH_SERVER");
    let (running, _, wire) = rdp_session(&addr, &KnownHostsStore::new()).await;
    bench(running, &server, &format!("{server} over RDP"), &wire).await;
}

#[tokio::test]
#[ignore = "needs a VNC server with an xterm waiting for Enter: set VOLTIUS_VNC_TEST_ADDR and VOLTIUS_VNC_TEST_PASSWORD"]
async fn bench_vnc_server() {
    let auth = Auth {
        username: None,
        password: Some(live_env("VOLTIUS_VNC_TEST_PASSWORD")),
        prompt: &Unasked,
        tls: None,
        require_tls: false,
    };
    let (tcp, wire) = counted(&live_env("VOLTIUS_VNC_TEST_ADDR")).await;
    let (vnc, framebuffer, _) = Vnc::connect(Box::new(tcp), auth, HANDSHAKE_TIMEOUT)
        .await
        .unwrap();
    bench(
        Running::start(vnc, framebuffer),
        "xterm",
        "xterm over VNC",
        &wire,
    )
    .await;
}

#[tokio::test]
#[ignore = "needs an RDP server: set VOLTIUS_RDP_TEST_ADDR, VOLTIUS_RDP_TEST_USER, VOLTIUS_RDP_TEST_PASSWORD and VOLTIUS_RDP_TEST_SECURITY (tls or nla); VOLTIUS_RDP_TEST_DOMAIN is optional and VOLTIUS_RDP_TEST_CLIPBOARD=1 expects a server that answers a copied \"ping\" with \"pong\""]
async fn live_rdp_server() {
    let addr = live_env("VOLTIUS_RDP_TEST_ADDR");
    let (host, port) = split(&addr);
    let store = KnownHostsStore::new();
    let (mut running, info, _) = rdp_session(&addr, &store).await;
    let security = match live_env("VOLTIUS_RDP_TEST_SECURITY").as_str() {
        "nla" => Security::RdpNla,
        _ => Security::RdpTls,
    };
    assert_eq!(info.security, security);
    assert_eq!((info.width, info.height), (1024, 768));
    let pins = store.fingerprints_for(host, port).await;
    assert_eq!(pins.len(), 1, "the certificate is pinned on first use");

    running.first_frame().await;

    if std::env::var("VOLTIUS_RDP_TEST_CLIPBOARD").is_ok_and(|v| v == "1") {
        running.send(Command::Clipboard("ping 42".to_owned())).await;
        let echoed = running
            .event(SESSION_START, |e| {
                *e == ServerEvent::Clipboard("pong 42".to_owned())
            })
            .await;
        assert!(echoed, "the server's clipboard echo came back");
    }

    let resizable = running
        .event(Duration::from_secs(15), |e| {
            *e == ServerEvent::ResizeSupported
        })
        .await;
    if resizable {
        running
            .send(Command::Resize {
                width: 1280,
                height: 720,
                scale: 150,
            })
            .await;
        let resized = running
            .event(SESSION_START, |e| {
                *e == ServerEvent::Resized {
                    width: 1280,
                    height: 720,
                }
            })
            .await;
        assert!(resized, "the server resized the desktop");
    } else {
        println!("the server offered no display control channel, resize not tested");
    }
    running.close().await;
}
