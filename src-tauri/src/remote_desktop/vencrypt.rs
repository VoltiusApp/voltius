use std::future::Future;

use futures_util::future::BoxFuture;
use voltius_desktop::vnc::{Auth, Vnc};
use voltius_desktop::{AsyncStream, ConnectInfo, DesktopError, Framebuffer, TlsUpgrade};

use super::{Refusal, HANDSHAKE_TIMEOUT};
use crate::error::AppError;
use crate::known_hosts::{ConflictPrompt, KnownHostsStore};
use crate::tls::{self, root_store, PinningVerifier, TLS_PIN_PREFIX, TLS_WEBPKI_MARKER};

pub(super) struct VencryptTls<'a> {
    pub host: &'a str,
    pub port: u16,
    pub known_hosts: &'a KnownHostsStore,
    pub prompt: Option<ConflictPrompt>,
    pub refusal: &'a Refusal,
}

impl TlsUpgrade for VencryptTls<'_> {
    fn upgrade(
        &self,
        stream: Box<dyn AsyncStream>,
    ) -> BoxFuture<'_, Result<Box<dyn AsyncStream>, DesktopError>> {
        Box::pin(async move { self.secure(stream).await.map_err(|e| self.refusal.keep(e)) })
    }
}

impl VencryptTls<'_> {
    async fn secure(&self, stream: Box<dyn AsyncStream>) -> Result<Box<dyn AsyncStream>, AppError> {
        let verifier = PinningVerifier::deferring(root_store()?)?;
        let secured = tls::handshake(&verifier, self.host, stream, HANDSHAKE_TIMEOUT)
            .await
            .map_err(|e| AppError::caused("TLS with the VNC server failed", &e))?;
        self.known_hosts
            .trust_certificate(self.host, self.port, &verifier, self.prompt.as_ref())
            .await?;
        Ok(Box::new(secured))
    }
}

pub(super) async fn pinned(known_hosts: &KnownHostsStore, host: &str, port: u16) -> bool {
    known_hosts
        .fingerprints_for(host, port)
        .await
        .iter()
        .any(|fp| fp.starts_with(TLS_PIN_PREFIX) || fp == TLS_WEBPKI_MARKER)
}

pub(super) async fn negotiate(
    stream: Box<dyn AsyncStream>,
    auth: Auth<'_>,
    refusal: &Refusal,
    redial: impl Future<Output = Result<Box<dyn AsyncStream>, AppError>>,
) -> Result<(Vnc, Framebuffer, ConnectInfo), AppError> {
    let result = match Vnc::connect(stream, auth.clone(), HANDSHAKE_TIMEOUT).await {
        Err(DesktopError::VencryptUnusable { fallback: true, .. }) => match redial.await {
            Ok(stream) => Vnc::connect(stream, Auth { tls: None, ..auth }, HANDSHAKE_TIMEOUT).await,
            Err(e) => Err(refusal.keep(e)),
        },
        other => other,
    };
    result.map_err(|e| refusal.or(e))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::known_hosts::{answering, ConflictAction};
    use crate::tls::pin_tests::{self_signed, test_acceptor, Leaf};
    use crate::tls::tls_fingerprint;
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::sync::Arc;
    use tokio::io::{duplex, AsyncReadExt, AsyncWriteExt, DuplexStream};
    use tokio::net::TcpStream;
    use tokio::sync::mpsc;
    use tokio_rustls::rustls::pki_types::CertificateDer;
    use voltius_desktop::{FrameSink, Prompt, Protocol, Screen, Security, ServerEvent};

    const PORT: u16 = 5901;

    async fn upgrade(
        leaf: &Leaf,
        store: &KnownHostsStore,
        prompt: Option<ConflictPrompt>,
    ) -> Result<(), AppError> {
        let (client, server) = duplex(1 << 16);
        let acceptor = test_acceptor(leaf);
        let served = tokio::spawn(async move {
            let mut tls = acceptor.accept(server).await.ok()?;
            let mut byte = [0];
            tls.read_exact(&mut byte).await.ok()?;
            Some(byte[0])
        });
        let refusal = Refusal::default();
        let hook = VencryptTls {
            host: "127.0.0.1",
            port: PORT,
            known_hosts: store,
            prompt,
            refusal: &refusal,
        };
        match hook.upgrade(Box::new(client)).await {
            Ok(mut secured) => {
                secured.write_all(&[42]).await.unwrap();
                secured.flush().await.unwrap();
                assert_eq!(served.await.unwrap(), Some(42));
                Ok(())
            }
            Err(e) => Err(refusal.or(e)),
        }
    }

    #[tokio::test]
    async fn a_new_self_signed_server_is_pinned_and_secured() {
        let leaf = self_signed();
        let store = KnownHostsStore::new();
        upgrade(&leaf, &store, None).await.unwrap();
        let pins = store.fingerprints_for("127.0.0.1", PORT).await;
        assert_eq!(pins, [tls_fingerprint(&leaf.cert)]);
    }

    #[tokio::test]
    async fn a_changed_certificate_is_asked_about_and_an_abort_refuses() {
        let leaf = self_signed();
        let store = KnownHostsStore::pinned(&[("127.0.0.1", PORT, "tls-sha256:00")]);
        let seen = Arc::default();
        let prompt = answering(|| ConflictAction::Abort, Arc::clone(&seen));
        let err = upgrade(&leaf, &store, Some(prompt)).await.unwrap_err();
        assert!(err.to_string().contains("aborted"), "{err}");
        let asked = seen.lock().unwrap().clone();
        assert_eq!(asked.len(), 1);
        assert_eq!(asked[0].new_fingerprint, tls_fingerprint(&leaf.cert));
        let pins = store.fingerprints_for("127.0.0.1", PORT).await;
        assert_eq!(pins, ["tls-sha256:00"]);
    }

    struct Unasked;

    impl Prompt for Unasked {
        fn password(&self) -> BoxFuture<'_, Result<String, DesktopError>> {
            Box::pin(async { Err(DesktopError::Cancelled) })
        }
    }

    struct Frames(mpsc::UnboundedSender<Vec<u8>>);

    impl FrameSink for Frames {
        fn frame(&self, bytes: Vec<u8>) {
            let _ = self.0.send(bytes);
        }

        fn event(&self, _: ServerEvent) {}
    }

    fn live_env(name: &str) -> String {
        std::env::var(name).unwrap_or_else(|_| panic!("{name} is not set"))
    }

    async fn live_connect(
        addr: &str,
        pin: &str,
    ) -> Result<(Vnc, Framebuffer, ConnectInfo), AppError> {
        let (host, port) = addr.rsplit_once(':').unwrap();
        let port = port.parse().unwrap();
        let store = KnownHostsStore::pinned(&[(host, port, pin)]);
        let refusal = Refusal::default();
        let hook = VencryptTls {
            host,
            port,
            known_hosts: &store,
            prompt: None,
            refusal: &refusal,
        };
        let auth = Auth {
            username: None,
            password: Some(live_env("VOLTIUS_VNC_TEST_PASSWORD")),
            prompt: &Unasked,
            tls: Some(&hook),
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

        let err = live_connect(&addr, "tls-sha256:00").await.err().unwrap();
        assert!(err.to_string().contains("Host key changed"), "{err}");

        let (vnc, framebuffer, info) = live_connect(&addr, &tls_fingerprint(&cert)).await.unwrap();
        assert_eq!(info.security, Security::VencryptX509);
        let (frames, mut received) = mpsc::unbounded_channel();
        let screen = Screen::new(framebuffer, Arc::new(Frames(frames)));
        let (commands, rx) = mpsc::channel(8);
        let task = tokio::spawn(vnc.run(screen, rx));
        let frame = tokio::time::timeout(HANDSHAKE_TIMEOUT, received.recv())
            .await
            .unwrap()
            .unwrap();
        assert!(!frame.is_empty());
        drop(commands);
        tokio::time::timeout(HANDSHAKE_TIMEOUT, task)
            .await
            .unwrap()
            .unwrap()
            .unwrap();
    }

    #[derive(Default)]
    struct Counted(AtomicUsize);

    impl Prompt for Counted {
        fn password(&self) -> BoxFuture<'_, Result<String, DesktopError>> {
            self.0.fetch_add(1, Ordering::SeqCst);
            Box::pin(async { Ok("pw".to_owned()) })
        }
    }

    struct NoTls;

    impl TlsUpgrade for NoTls {
        fn upgrade(
            &self,
            _: Box<dyn AsyncStream>,
        ) -> BoxFuture<'_, Result<Box<dyn AsyncStream>, DesktopError>> {
            Box::pin(async { Err(DesktopError::Cancelled) })
        }
    }

    async fn hears(server: &mut DuplexStream, len: usize) -> Vec<u8> {
        let mut bytes = vec![0; len];
        server.read_exact(&mut bytes).await.unwrap();
        bytes
    }

    async fn offers(server: &mut DuplexStream, types: &[u8]) {
        server.write_all(b"RFB 003.008\n").await.unwrap();
        hears(server, 12).await;
        server
            .write_all(&[&[types.len() as u8][..], types].concat())
            .await
            .unwrap();
    }

    async fn only_anonymous_vencrypt(server: &mut DuplexStream, types: &[u8]) {
        offers(server, types).await;
        assert_eq!(hears(server, 1).await, [19]);
        server.write_all(&[0, 2]).await.unwrap();
        hears(server, 2).await;
        server.write_all(&[0, 1, 0, 0, 1, 2]).await.unwrap();
    }

    fn tls_auth<'a>(prompt: &'a Counted) -> Auth<'a> {
        Auth {
            username: None,
            password: None,
            prompt,
            tls: Some(&NoTls),
            require_tls: false,
        }
    }

    #[tokio::test]
    async fn anonymous_only_vencrypt_redials_without_it_and_asks_the_password_once() {
        let (first, mut first_server) = duplex(1 << 16);
        let (second, mut second_server) = duplex(1 << 16);
        let prompt = Counted::default();
        let refusal = Refusal::default();
        let redial = async { Ok::<_, AppError>(Box::new(second) as Box<dyn AsyncStream>) };
        let serve = async {
            only_anonymous_vencrypt(&mut first_server, &[19, 2]).await;
            offers(&mut second_server, &[2]).await;
            assert_eq!(hears(&mut second_server, 1).await, [2]);
            second_server.write_all(&[7; 16]).await.unwrap();
            hears(&mut second_server, 16).await;
            second_server.write_all(&[0, 0, 0, 0]).await.unwrap();
            assert_eq!(hears(&mut second_server, 1).await, [1]);
            let mut init = vec![0, 8, 0, 6];
            init.extend_from_slice(&[32, 24, 0, 1, 0, 255, 0, 255, 0, 255, 16, 8, 0, 0, 0, 0]);
            init.extend_from_slice(&[0, 0, 0, 4]);
            init.extend_from_slice(b"desk");
            second_server.write_all(&init).await.unwrap();
        };
        let negotiated = negotiate(Box::new(first), tls_auth(&prompt), &refusal, redial);
        let (result, ()) = tokio::join!(negotiated, serve);
        let (_, _, info) = result.unwrap();
        assert_eq!(info.security, Security::VncPassword);
        assert_eq!(prompt.0.load(Ordering::SeqCst), 1);
    }

    #[tokio::test]
    async fn anonymous_only_vencrypt_without_another_type_is_refused_without_redialing() {
        let (first, mut first_server) = duplex(1 << 16);
        let prompt = Counted::default();
        let refusal = Refusal::default();
        let redial = async { Err::<Box<dyn AsyncStream>, _>(AppError::from("redialed")) };
        let serve = only_anonymous_vencrypt(&mut first_server, &[19]);
        let negotiated = negotiate(Box::new(first), tls_auth(&prompt), &refusal, redial);
        let (result, ()) = tokio::join!(negotiated, serve);
        let err = result.err().unwrap();
        assert!(err.to_string().contains("anonymous TLS"), "{err}");
        assert_eq!(prompt.0.load(Ordering::SeqCst), 0);
    }
}
