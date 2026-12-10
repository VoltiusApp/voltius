use futures_util::future::BoxFuture;
use voltius_desktop::{AsyncStream, DesktopError, Secured, TlsUpgrade};

use super::{Refusal, HANDSHAKE_TIMEOUT};
use crate::error::AppError;
use crate::known_hosts::{ConflictPrompt, KnownHostsStore};
use crate::tls::{self, root_store, PinningVerifier, TLS_PIN_PREFIX, TLS_WEBPKI_MARKER};

pub(super) struct PinnedTls<'a> {
    pub server: &'static str,
    pub host: &'a str,
    pub port: u16,
    pub known_hosts: &'a KnownHostsStore,
    pub prompt: Option<ConflictPrompt>,
    pub refusal: &'a Refusal,
}

impl TlsUpgrade for PinnedTls<'_> {
    fn upgrade(
        &self,
        stream: Box<dyn AsyncStream>,
    ) -> BoxFuture<'_, Result<Secured, DesktopError>> {
        Box::pin(async move { self.secure(stream).await.map_err(|e| self.refusal.keep(e)) })
    }
}

impl PinnedTls<'_> {
    async fn secure(&self, stream: Box<dyn AsyncStream>) -> Result<Secured, AppError> {
        let verifier = PinningVerifier::deferring(root_store()?)?;
        let secured = tls::handshake(&verifier, self.host, stream, HANDSHAKE_TIMEOUT)
            .await
            .map_err(|e| AppError::caused(format!("TLS with the {} failed", self.server), &e))?;
        self.known_hosts
            .trust_certificate(self.host, self.port, &verifier, self.prompt.as_ref())
            .await?;
        let certificate = secured
            .get_ref()
            .1
            .peer_certificates()
            .and_then(|chain| chain.first())
            .map(|leaf| leaf.to_vec())
            .unwrap_or_default();
        Ok(Secured {
            stream: Box::new(secured),
            certificate,
        })
    }
}

pub(super) async fn pinned(known_hosts: &KnownHostsStore, host: &str, port: u16) -> bool {
    known_hosts
        .fingerprints_for(host, port)
        .await
        .iter()
        .any(|fp| fp.starts_with(TLS_PIN_PREFIX) || fp == TLS_WEBPKI_MARKER)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::known_hosts::{answering, ConflictAction};
    use crate::tls::pin_tests::{self_signed, test_acceptor, Leaf};
    use crate::tls::tls_fingerprint;
    use std::sync::Arc;
    use tokio::io::{duplex, AsyncReadExt, AsyncWriteExt};

    const PORT: u16 = 5901;

    async fn upgrade(
        leaf: &Leaf,
        store: &KnownHostsStore,
        prompt: Option<ConflictPrompt>,
    ) -> Result<Vec<u8>, AppError> {
        let (client, server) = duplex(1 << 16);
        let acceptor = test_acceptor(leaf);
        let served = tokio::spawn(async move {
            let mut tls = acceptor.accept(server).await.ok()?;
            let mut byte = [0];
            tls.read_exact(&mut byte).await.ok()?;
            Some(byte[0])
        });
        let refusal = Refusal::default();
        let hook = PinnedTls {
            server: "VNC server",
            host: "127.0.0.1",
            port: PORT,
            known_hosts: store,
            prompt,
            refusal: &refusal,
        };
        match hook.upgrade(Box::new(client)).await {
            Ok(mut secured) => {
                secured.stream.write_all(&[42]).await.unwrap();
                secured.stream.flush().await.unwrap();
                assert_eq!(served.await.unwrap(), Some(42));
                Ok(secured.certificate)
            }
            Err(e) => Err(refusal.or(e)),
        }
    }

    #[tokio::test]
    async fn a_new_self_signed_server_is_pinned_and_secured_and_its_certificate_returned() {
        let leaf = self_signed();
        let store = KnownHostsStore::new();
        let certificate = upgrade(&leaf, &store, None).await.unwrap();
        assert_eq!(certificate, leaf.cert.to_vec());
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
}
