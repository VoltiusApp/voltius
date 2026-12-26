use std::future::Future;

use voltius_desktop::vnc::{Auth, Vnc};
use voltius_desktop::{AsyncStream, ConnectInfo, DesktopError, Framebuffer};

use super::{Refusal, HANDSHAKE_TIMEOUT};
use crate::error::AppError;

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
    use futures_util::future::BoxFuture;
    use std::sync::atomic::{AtomicUsize, Ordering};
    use tokio::io::{duplex, AsyncReadExt, AsyncWriteExt, DuplexStream};
    use voltius_desktop::{Prompt, Secured, Security, TlsUpgrade};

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
        fn upgrade(&self, _: Box<dyn AsyncStream>) -> BoxFuture<'_, Result<Secured, DesktopError>> {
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
