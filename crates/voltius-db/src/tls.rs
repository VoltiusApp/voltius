use crate::{DbError, TlsMode, TlsOptions};
use rustls::client::danger::{HandshakeSignatureValid, ServerCertVerified, ServerCertVerifier};
use rustls::crypto::{ring, verify_tls12_signature, verify_tls13_signature, CryptoProvider};
use rustls::pki_types::pem::PemObject;
use rustls::pki_types::{CertificateDer, PrivateKeyDer, ServerName, UnixTime};
use rustls::{ClientConfig, DigitallySignedStruct, RootCertStore, SignatureScheme};
use std::sync::Arc;

// mysql_async builds its own ClientConfig from the process-wide default provider.
pub(crate) fn install_ring_provider() {
    let _ = ring_provider().install_default();
}

// rustls 0.23.48 deprecates its ring provider because ring has no post-quantum key
// exchange. Voltius stays on ring: aws-lc-rs hangs the TLS handshake on Android (see
// src-tauri/Cargo.toml). Move to the rustls-ring crate once rustls 0.24 is released.
#[allow(deprecated)]
fn ring_provider() -> CryptoProvider {
    ring::default_provider()
}

pub(crate) fn client_config(opts: &TlsOptions) -> Result<ClientConfig, DbError> {
    let provider = Arc::new(ring_provider());
    let builder = ClientConfig::builder_with_provider(provider.clone())
        .with_safe_default_protocol_versions()
        .map_err(DbError::tls)?;
    let builder = if opts.mode == TlsMode::NoVerify {
        let verifier = Arc::new(AnyServerCert(provider));
        let dangerous = builder.dangerous();
        dangerous.with_custom_certificate_verifier(verifier)
    } else {
        let mut roots = RootCertStore::empty();
        roots.extend(webpki_roots::TLS_SERVER_ROOTS.iter().cloned());
        if let (TlsMode::Verify, Some(ca)) = (opts.mode, &opts.ca_pem) {
            for cert in pem_certs(ca)? {
                roots.add(cert).map_err(DbError::tls)?;
            }
        }
        builder.with_root_certificates(roots)
    };
    match opts.client_identity()? {
        Some((cert, key)) => {
            let key = PrivateKeyDer::from_pem_slice(key.as_bytes());
            let key = key.map_err(DbError::tls)?;
            let config = builder.with_client_auth_cert(pem_certs(cert)?, key);
            config.map_err(DbError::tls)
        }
        None => Ok(builder.with_no_client_auth()),
    }
}

fn pem_certs(pem: &str) -> Result<Vec<CertificateDer<'static>>, DbError> {
    let certs: Result<Vec<_>, _> = CertificateDer::pem_slice_iter(pem.as_bytes()).collect();
    let certs = certs.map_err(DbError::tls)?;
    if certs.is_empty() {
        return Err(DbError::tls("no certificate in PEM"));
    }
    Ok(certs)
}

#[derive(Debug)]
struct AnyServerCert(Arc<CryptoProvider>);

impl ServerCertVerifier for AnyServerCert {
    fn verify_server_cert(
        &self,
        _end_entity: &CertificateDer<'_>,
        _intermediates: &[CertificateDer<'_>],
        _server_name: &ServerName<'_>,
        _ocsp_response: &[u8],
        _now: UnixTime,
    ) -> Result<ServerCertVerified, rustls::Error> {
        Ok(ServerCertVerified::assertion())
    }

    fn verify_tls12_signature(
        &self,
        message: &[u8],
        cert: &CertificateDer<'_>,
        dss: &DigitallySignedStruct,
    ) -> Result<HandshakeSignatureValid, rustls::Error> {
        let algorithms = &self.0.signature_verification_algorithms;
        verify_tls12_signature(message, cert, dss, algorithms)
    }

    fn verify_tls13_signature(
        &self,
        message: &[u8],
        cert: &CertificateDer<'_>,
        dss: &DigitallySignedStruct,
    ) -> Result<HandshakeSignatureValid, rustls::Error> {
        let algorithms = &self.0.signature_verification_algorithms;
        verify_tls13_signature(message, cert, dss, algorithms)
    }

    fn supported_verify_schemes(&self) -> Vec<SignatureScheme> {
        self.0.signature_verification_algorithms.supported_schemes()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::DbErrorKind;
    use rustls::pki_types::PrivatePkcs8KeyDer;
    use rustls::ServerConfig;
    use tokio_rustls::{TlsAcceptor, TlsConnector};

    struct Pki {
        ca_pem: String,
        leaf: CertificateDer<'static>,
        key: Vec<u8>,
    }

    fn pki() -> Pki {
        let ca_key = rcgen::KeyPair::generate().unwrap();
        let mut ca_params = rcgen::CertificateParams::new(Vec::<String>::new()).unwrap();
        ca_params.is_ca = rcgen::IsCa::Ca(rcgen::BasicConstraints::Unconstrained);
        let ca = ca_params.self_signed(&ca_key).unwrap();
        let key = rcgen::KeyPair::generate().unwrap();
        let names = vec!["db.test".to_string()];
        let params = rcgen::CertificateParams::new(names).unwrap();
        let leaf = params.signed_by(&key, &ca, &ca_key).unwrap();
        Pki {
            ca_pem: ca.pem(),
            leaf: leaf.der().clone(),
            key: key.serialize_der(),
        }
    }

    fn options(mode: TlsMode, ca_pem: Option<String>) -> TlsOptions {
        TlsOptions {
            mode,
            ca_pem,
            ..TlsOptions::default()
        }
    }

    async fn handshake(pki: &Pki, opts: &TlsOptions) -> bool {
        let key = PrivatePkcs8KeyDer::from(pki.key.clone()).into();
        let server = ServerConfig::builder_with_provider(Arc::new(ring_provider()))
            .with_safe_default_protocol_versions()
            .unwrap()
            .with_no_client_auth()
            .with_single_cert(vec![pki.leaf.clone()], key)
            .unwrap();
        let client = TlsConnector::from(Arc::new(client_config(opts).unwrap()));
        let acceptor = TlsAcceptor::from(Arc::new(server));
        let (near, far) = tokio::io::duplex(16 * 1024);
        let name = ServerName::try_from("db.test").unwrap();
        let (client, _) = tokio::join!(client.connect(name, near), acceptor.accept(far));
        client.is_ok()
    }

    #[tokio::test]
    async fn verify_needs_the_ca_and_no_verify_does_not() {
        let pki = pki();
        let trusted = options(TlsMode::Verify, Some(pki.ca_pem.clone()));
        assert!(!handshake(&pki, &options(TlsMode::Verify, None)).await);
        assert!(handshake(&pki, &trusted).await);
        assert!(handshake(&pki, &options(TlsMode::NoVerify, None)).await);
    }

    #[test]
    fn rejects_bad_pem_and_half_identities() {
        let garbage = options(TlsMode::Verify, Some("not a cert".into()));
        assert_eq!(client_config(&garbage).unwrap_err().kind, DbErrorKind::Tls);
        let half = TlsOptions {
            client_cert_pem: Some(pki().ca_pem),
            ..TlsOptions::default()
        };
        assert_eq!(client_config(&half).unwrap_err().kind, DbErrorKind::Tls);
    }

    #[test]
    fn debug_never_prints_the_client_key() {
        let opts = TlsOptions {
            client_key_pem: Some("-----BEGIN PRIVATE KEY-----SECRET".into()),
            ..TlsOptions::default()
        };
        let shown = format!("{opts:?}");
        assert!(!shown.contains("SECRET"));
        assert!(shown.contains("<redacted>"));
    }

    #[test]
    fn accepts_a_client_identity() {
        let names = vec!["client".to_string()];
        let ck = rcgen::generate_simple_self_signed(names).unwrap();
        let full = TlsOptions {
            client_cert_pem: Some(ck.cert.pem()),
            client_key_pem: Some(ck.key_pair.serialize_pem()),
            ..TlsOptions::default()
        };
        assert!(client_config(&full).is_ok());
    }
}
