use std::sync::Arc;
use std::time::Duration;

use futures_util::future::BoxFuture;
use tokio::net::TcpStream;
use tokio::sync::mpsc::{self, UnboundedReceiver, UnboundedSender};
use tokio::task::JoinHandle;
use tokio_rustls::rustls::pki_types::CertificateDer;
use voltius_desktop::rdp::{Login, Rdp};
use voltius_desktop::vnc::{Auth, Vnc};
use voltius_desktop::{
    Command, ConnectInfo, DesktopError, FrameSink, Framebuffer, Prompt, Protocol, Screen, Security,
    ServerEvent,
};

use super::pinned::PinnedTls;
use super::{DesktopProtocol, Refusal, HANDSHAKE_TIMEOUT};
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

#[tokio::test]
#[ignore = "needs an RDP server: set VOLTIUS_RDP_TEST_ADDR, VOLTIUS_RDP_TEST_USER, VOLTIUS_RDP_TEST_PASSWORD and VOLTIUS_RDP_TEST_SECURITY (tls or nla); VOLTIUS_RDP_TEST_DOMAIN is optional and VOLTIUS_RDP_TEST_CLIPBOARD=1 expects a server that answers a copied \"ping\" with \"pong\""]
async fn live_rdp_server() {
    let addr = live_env("VOLTIUS_RDP_TEST_ADDR");
    let (host, port) = split(&addr);
    let store = KnownHostsStore::new();
    let refusal = Refusal::default();
    let tls = hook(DesktopProtocol::Rdp, &addr, &store, &refusal);
    let login = Login {
        username: Some(live_env("VOLTIUS_RDP_TEST_USER")),
        password: Some(live_env("VOLTIUS_RDP_TEST_PASSWORD")),
        domain: std::env::var("VOLTIUS_RDP_TEST_DOMAIN").ok(),
        prompt: &Unasked,
        tls: &tls,
        kerberos: None,
    };
    let tcp = TcpStream::connect(&addr).await.unwrap();
    let (rdp, image, info) =
        Rdp::connect(Box::new(tcp), host, login, (1024, 768), HANDSHAKE_TIMEOUT)
            .await
            .map_err(|e| refusal.or(e))
            .unwrap();
    let security = match live_env("VOLTIUS_RDP_TEST_SECURITY").as_str() {
        "nla" => Security::RdpNla,
        _ => Security::RdpTls,
    };
    assert_eq!(info.security, security);
    assert_eq!((info.width, info.height), (1024, 768));
    let pins = store.fingerprints_for(host, port).await;
    assert_eq!(pins.len(), 1, "the certificate is pinned on first use");

    let mut running = Running::start(rdp, image);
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
