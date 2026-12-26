use super::*;
use crate::Secured;
use futures_util::future::BoxFuture;
use std::sync::atomic::{AtomicUsize, Ordering};
use tokio::io::{duplex, AsyncReadExt, AsyncWriteExt, DuplexStream};

const LIMIT: Duration = Duration::from_secs(5);
const SSL: u32 = 1;
const HYBRID: u32 = 2;

#[derive(Default)]
struct Counted(AtomicUsize);

impl Counted {
    fn count(&self) -> usize {
        self.0.load(Ordering::SeqCst)
    }
}

impl Prompt for Counted {
    fn password(&self) -> BoxFuture<'_, Result<String, DesktopError>> {
        self.0.fetch_add(1, Ordering::SeqCst);
        Box::pin(async { Err(DesktopError::Cancelled) })
    }
}

impl TlsUpgrade for Counted {
    fn upgrade(
        &self,
        stream: Box<dyn AsyncStream>,
    ) -> BoxFuture<'_, Result<Secured, DesktopError>> {
        self.0.fetch_add(1, Ordering::SeqCst);
        Box::pin(async move {
            Ok(Secured {
                stream,
                certificate: Vec::new(),
            })
        })
    }
}

async fn request(server: &mut DuplexStream) {
    let mut header = [0; 4];
    server.read_exact(&mut header).await.unwrap();
    assert_eq!(header[0], 3, "a TPKT header");
    let mut rest = vec![0; usize::from(u16::from_be_bytes([header[2], header[3]])) - 4];
    server.read_exact(&mut rest).await.unwrap();
}

fn confirm(kind: u8, value: u32) -> Vec<u8> {
    let mut pdu = vec![3, 0, 0, 19, 14, 0xd0, 0, 0, 0x12, 0x34, 0, kind, 0, 8, 0];
    pdu.extend_from_slice(&value.to_le_bytes());
    pdu
}

struct Attempt {
    result: Result<(Rdp, Image, ConnectInfo), DesktopError>,
    prompts: usize,
    upgrades: usize,
}

async fn attempt(answer: Vec<u8>, username: Option<&str>, password: Option<&str>) -> Attempt {
    let (client, mut server) = duplex(1 << 16);
    let (prompt, tls) = (Counted::default(), Counted::default());
    let login = Login {
        username: username.map(str::to_owned),
        password: password.map(str::to_owned),
        domain: None,
        prompt: &prompt,
        tls: &tls,
        kerberos: None,
    };
    let serve = async {
        request(&mut server).await;
        server.write_all(&answer).await.unwrap();
    };
    let connect = Rdp::connect(Box::new(client), "desk", login, (1024, 768), LIMIT);
    let (result, ()) = tokio::join!(connect, serve);
    Attempt {
        result,
        prompts: prompt.count(),
        upgrades: tls.count(),
    }
}

fn error(attempt: Attempt) -> DesktopError {
    attempt.result.err().expect("the connection fails")
}

#[tokio::test]
async fn a_server_with_only_standard_rdp_security_is_refused_before_tls() {
    let attempt = attempt(confirm(3, 2), Some("u"), Some("pw")).await;
    assert_eq!(attempt.upgrades, 0);
    let err = error(attempt);
    assert!(
        matches!(&err, DesktopError::Unsupported(m) if m.contains("Standard RDP Security")),
        "{err}"
    );
}

#[tokio::test]
async fn nla_without_a_username_stops_before_asking_for_the_password() {
    let attempt = attempt(confirm(2, HYBRID), None, None).await;
    assert_eq!((attempt.upgrades, attempt.prompts), (1, 0));
    let err = error(attempt);
    assert!(
        matches!(&err, DesktopError::Unsupported(m) if m.contains("username")),
        "{err}"
    );
}

#[tokio::test]
async fn nla_asks_for_a_missing_password_after_tls() {
    let attempt = attempt(confirm(2, HYBRID), Some("u"), None).await;
    assert_eq!((attempt.upgrades, attempt.prompts), (1, 1));
    assert!(matches!(error(attempt), DesktopError::Cancelled));
}

#[tokio::test]
async fn tls_asks_for_a_missing_password_when_the_username_is_set() {
    let attempt = attempt(confirm(2, SSL), Some("u"), None).await;
    assert_eq!((attempt.upgrades, attempt.prompts), (1, 1));
    assert!(matches!(error(attempt), DesktopError::Cancelled));
}

#[tokio::test]
async fn tls_without_a_username_leaves_sign_in_to_the_server_and_needs_its_certificate() {
    let attempt = attempt(confirm(2, SSL), None, None).await;
    assert_eq!((attempt.upgrades, attempt.prompts), (1, 0));
    let err = error(attempt);
    assert!(
        matches!(&err, DesktopError::Protocol(m) if m.contains("certificate")),
        "{err}"
    );
}

#[test]
fn the_credssp_key_is_the_certificates_subject_public_key() {
    let cert = rcgen::generate_simple_self_signed(vec!["desk".to_owned()]).unwrap();
    assert_eq!(
        server_public_key(cert.cert.der()).unwrap(),
        cert.signing_key.public_key_raw()
    );
    assert!(server_public_key(b"not a certificate").is_err());
}

#[test]
fn config_offers_tls_and_nla_but_never_standard_security() {
    let prompt = Counted::default();
    let login = Login {
        username: Some("u".to_owned()),
        password: None,
        domain: Some(String::new()),
        prompt: &prompt,
        tls: &prompt,
        kerberos: None,
    };
    let plain = config(&login, (800, 600)).unwrap();
    assert!(plain.enable_tls && plain.enable_credssp);
    assert!(!plain.enable_standard_rdp_security);
    assert!(!plain.autologon);
    assert_eq!(plain.domain, None);
    assert!(plain.enable_server_pointer && !plain.pointer_software_rendering);
    let with_password = Login {
        password: Some("pw".to_owned()),
        domain: Some("CORP".to_owned()),
        ..login
    };
    let signed_in = config(&with_password, (800, 600)).unwrap();
    assert!(signed_in.autologon);
    assert_eq!(signed_in.domain.as_deref(), Some("CORP"));
}

#[test]
fn credssp_failures_read_as_sign_in_errors() {
    let denied = sspi::Error::new(sspi::ErrorKind::LogonDenied, "denied");
    let err = refused(ConnectorError::new(
        "CredSSP",
        ConnectorErrorKind::Credssp(denied),
    ));
    assert!(
        matches!(&err, DesktopError::AuthFailed(m) if m.contains("password")),
        "{err}"
    );
    let err = refused(ConnectorError::new(
        "CredSSP",
        ConnectorErrorKind::AccessDenied,
    ));
    assert!(matches!(err, DesktopError::AuthFailed(_)));
}

#[test]
fn inclusive_regions_become_rects() {
    let region = InclusiveRectangle {
        left: 2,
        top: 3,
        right: 11,
        bottom: 3,
    };
    assert_eq!(rect(&region), Rect::new(2, 3, 10, 1));
}

#[test]
fn image_rows_are_rgba_slices_of_the_decoded_image() {
    let image = Image::new(4, 2);
    assert_eq!(image.size(), (4, 2));
    assert_eq!(image.rgba_row(1, 1, 3).len(), 8);
}

#[test]
fn only_kerberos_environment_failures_retry_with_ntlm() {
    let credssp = |kind, text: &str| {
        ConnectorError::new(
            "CredSSP",
            ConnectorErrorKind::Credssp(sspi::Error::new(kind, text)),
        )
    };
    for kind in [
        sspi::ErrorKind::TimeSkew,
        sspi::ErrorKind::UnknownCredentials,
    ] {
        assert!(kerberos_unusable(&credssp(kind, "kerberos")), "{kind:?}");
    }
    let wrong = credssp(sspi::ErrorKind::KdcInvalidRequest, KDC_WRONG_PASSWORD);
    assert!(!kerberos_unusable(&wrong));
    assert!(matches!(refused(wrong), DesktopError::AuthFailed(m) if m.contains("incorrect")));
    assert!(!kerberos_unusable(&credssp(
        sspi::ErrorKind::LogonDenied,
        "denied"
    )));
    let denied = ConnectorError::new("access", ConnectorErrorKind::AccessDenied);
    assert!(!kerberos_unusable(&denied));
}
