use std::net::IpAddr;
use std::time::Duration;

use futures_util::future::BoxFuture;
use ironrdp_connector::credssp::KerberosConfig;
use ironrdp_connector::sspi::kerberos::client::principal::get_client_principal_realm;
use ironrdp_connector::sspi::{self, generator::NetworkRequest, NetworkProtocol};
use ironrdp_connector::{custom_err, general_err, ConnectorResult};
use tokio::io::{AsyncReadExt, AsyncWriteExt};

use super::{protocol, CLIENT_NAME};
use crate::{AsyncStream, DesktopError};

const KDC_PORT: u16 = 88;
const PROBE_TIMEOUT: Duration = Duration::from_secs(5);
const MAX_CANDIDATES: usize = 3;
const MAX_REPLY: u32 = 1 << 20;

/// Reaches the desktop again, or its KDC, the way the desktop was first reached.
pub trait Route: Send + Sync {
    fn kdc<'a>(
        &'a self,
        host: &'a str,
        port: u16,
    ) -> BoxFuture<'a, Result<Box<dyn AsyncStream>, DesktopError>>;
    fn again(&self) -> BoxFuture<'_, Result<Box<dyn AsyncStream>, DesktopError>>;
}

pub struct Kerberos<'a> {
    /// `host[:port]`; found from the realm when empty.
    pub kdc: Option<String>,
    pub route: &'a dyn Route,
}

pub(super) fn realm(username: &str, domain: Option<&str>) -> Option<String> {
    let domain = domain.map(str::trim).filter(|d| !d.is_empty());
    let (user, domain) = match (domain, username.split_once('\\')) {
        (None, Some((domain, user))) => (user, domain),
        _ => (username, domain.unwrap_or_default()),
    };
    Some(get_client_principal_realm(user, domain)).filter(|r| !r.is_empty() && r != ".")
}

pub(super) fn address(kdc: &str) -> Result<(String, u16), DesktopError> {
    let bad =
        || DesktopError::Unsupported(format!("The KDC \"{kdc}\" is not a host name or host:port"));
    let bare = kdc.trim();
    let bare = bare
        .strip_prefix("tcp://")
        .or_else(|| bare.strip_prefix("udp://"))
        .unwrap_or(bare)
        .trim_end_matches('/');
    if bare.contains("://") || bare.contains('/') {
        return Err(bad());
    }
    let (host, port) = if let Some(inner) = bare.strip_prefix('[').and_then(|b| b.strip_suffix(']'))
    {
        (inner, KDC_PORT)
    } else {
        match bare.rsplit_once(':') {
            Some((host, port)) if !host.contains(':') || host.starts_with('[') => (
                host.trim_matches(['[', ']']),
                port.parse().map_err(|_| bad())?,
            ),
            _ => (bare, KDC_PORT),
        }
    };
    if host.is_empty() {
        return Err(bad());
    }
    Ok((host.to_owned(), port))
}

fn url(host: &str, port: u16) -> String {
    match host.contains(':') {
        true => format!("tcp://[{host}]:{port}"),
        false => format!("tcp://{host}:{port}"),
    }
}

async fn discover(realm: String) -> Vec<(String, u16)> {
    let found = detect(realm.clone()).await;
    #[cfg(not(any(windows, target_os = "macos", target_os = "ios", target_os = "android")))]
    let found = match found.is_empty() {
        true => super::kdc_dns::find(&realm).await,
        false => found,
    };
    found.into_iter().take(MAX_CANDIDATES).collect()
}

/// What sspi finds: its environment variables, the system's Kerberos settings and, on Windows and
/// Apple, DNS.
async fn detect(realm: String) -> Vec<(String, u16)> {
    tokio::task::spawn_blocking(move || sspi::detect_kdc_urls(&realm))
        .await
        .unwrap_or_default()
        .into_iter()
        .filter(|u| matches!(u.scheme(), "tcp" | "udp"))
        .filter_map(|u| {
            let host = u.host_str()?.trim_matches(['[', ']']).to_owned();
            Some((host, u.port().unwrap_or(KDC_PORT)))
        })
        .collect()
}

/// `None` means NTLM: no KDC was given and none found answers.
pub(super) async fn locate(
    kerberos: &Kerberos<'_>,
    server: &str,
    realm: Option<String>,
) -> Result<Option<KerberosConfig>, DesktopError> {
    // Windows itself signs in to an IP address with NTLM: no service ticket names one.
    if server.trim_matches(['[', ']']).parse::<IpAddr>().is_ok() {
        return Ok(None);
    }
    let given = kerberos
        .kdc
        .as_deref()
        .map(str::trim)
        .filter(|k| !k.is_empty());
    let candidates = match (given, realm) {
        (Some(kdc), _) => vec![address(kdc)?],
        (None, Some(realm)) => discover(realm).await,
        (None, None) => return Ok(None),
    };
    for (host, port) in candidates {
        let probe = tokio::time::timeout(PROBE_TIMEOUT, kerberos.route.kdc(&host, port)).await;
        if matches!(probe, Ok(Ok(_))) {
            return KerberosConfig::new_with_kdc_url(
                Some(url(&host, port)),
                CLIENT_NAME.to_owned(),
            )
            .map(Some)
            .map_err(|e| protocol(e.report()));
        }
    }
    match given {
        Some(kdc) => Err(DesktopError::Unsupported(format!(
            "The KDC {kdc} was not reached"
        ))),
        None => Ok(None),
    }
}

pub(super) struct Client<'a>(pub(super) Option<&'a dyn Route>);

impl ironrdp_tokio::NetworkClient for Client<'_> {
    async fn send(&mut self, request: &NetworkRequest) -> ConnectorResult<Vec<u8>> {
        let Some(route) = self.0 else {
            return Err(general_err!("Kerberos is not set up for this host"));
        };
        // UDP requests (from a referral's SRV records) go over TCP, which needs the length prefix.
        let framed;
        let data = match request.protocol {
            NetworkProtocol::Tcp => &request.data,
            NetworkProtocol::Udp => {
                let len =
                    u32::try_from(request.data.len()).map_err(|e| custom_err!("KDC request", e))?;
                framed = [&len.to_be_bytes()[..], &request.data].concat();
                &framed
            }
            _ => return Err(general_err!("KDC proxies are not supported")),
        };
        let host = request
            .url
            .host_str()
            .unwrap_or_default()
            .trim_matches(['[', ']']);
        let port = request.url.port().unwrap_or(KDC_PORT);
        exchange(route, host, port, data)
            .await
            .map_err(|e| custom_err!("KDC request", e))
    }
}

/// `request` carries its own length prefix; the reply keeps the KDC's, as sspi expects.
pub(super) async fn exchange(
    route: &dyn Route,
    host: &str,
    port: u16,
    request: &[u8],
) -> Result<Vec<u8>, DesktopError> {
    let mut stream = route.kdc(host, port).await?;
    stream.write_all(request).await?;
    stream.flush().await?;
    let len = stream.read_u32().await?;
    if len > MAX_REPLY {
        return Err(protocol("the KDC reply is too large"));
    }
    let mut reply = len.to_be_bytes().to_vec();
    reply.resize(4 + len as usize, 0);
    stream.read_exact(&mut reply[4..]).await?;
    Ok(reply)
}

#[cfg(test)]
mod tests {
    use super::*;
    use ironrdp_connector::credssp::KdcResolution;
    use std::sync::Mutex;
    use tokio::io::{duplex, DuplexStream};

    struct Fake {
        up: &'static [&'static str],
        kdc: Mutex<Option<DuplexStream>>,
    }

    fn fake(up: &'static [&'static str]) -> Fake {
        Fake {
            up,
            kdc: Mutex::new(None),
        }
    }

    impl Route for Fake {
        fn again(&self) -> BoxFuture<'_, Result<Box<dyn AsyncStream>, DesktopError>> {
            Box::pin(async { Err(DesktopError::Cancelled) })
        }

        fn kdc<'a>(
            &'a self,
            host: &'a str,
            _: u16,
        ) -> BoxFuture<'a, Result<Box<dyn AsyncStream>, DesktopError>> {
            Box::pin(async move {
                if !self.up.contains(&host) {
                    return Err(DesktopError::TimedOut);
                }
                let stream = self.kdc.lock().unwrap().take();
                Ok(Box::new(stream.unwrap_or_else(|| duplex(64).0)) as Box<dyn AsyncStream>)
            })
        }
    }

    fn serving() -> (Fake, DuplexStream) {
        let (client, kdc) = duplex(1024);
        let route = fake(&["dc1"]);
        *route.kdc.lock().unwrap() = Some(client);
        (route, kdc)
    }

    fn kerberos<'a>(kdc: Option<&str>, route: &'a Fake) -> Kerberos<'a> {
        Kerberos {
            kdc: kdc.map(str::to_owned),
            route,
        }
    }

    fn kdc_of(config: Option<KerberosConfig>) -> (String, Option<u16>) {
        match config.expect("Kerberos").kdc_resolution {
            KdcResolution::KdcUrl(Some(url)) => (url.host_str().unwrap().to_owned(), url.port()),
            other => panic!("{other:?}"),
        }
    }

    #[test]
    fn the_realm_comes_from_the_domain_then_the_username() {
        assert_eq!(
            realm("alice", Some("corp.example.com")).as_deref(),
            Some("CORP.EXAMPLE.COM")
        );
        assert_eq!(realm("CORP\\alice", Some(" ")).as_deref(), Some("CORP"));
        assert_eq!(
            realm("alice@corp.example.com", None).as_deref(),
            Some("CORP.EXAMPLE.COM")
        );
        assert_eq!(realm("alice", None), None);
        assert_eq!(realm(".\\alice", None), None);
    }

    #[test]
    fn a_kdc_is_a_host_with_an_optional_port() {
        let at = |kdc| address(kdc).unwrap();
        assert_eq!(at("dc1.corp"), ("dc1.corp".to_owned(), 88));
        assert_eq!(at(" dc1.corp:8888 "), ("dc1.corp".to_owned(), 8888));
        assert_eq!(at("tcp://dc1.corp:88/"), ("dc1.corp".to_owned(), 88));
        assert_eq!(at("fe80::1"), ("fe80::1".to_owned(), 88));
        assert_eq!(at("[fe80::1]"), ("fe80::1".to_owned(), 88));
        assert_eq!(at("[fe80::1]:89"), ("fe80::1".to_owned(), 89));
        assert_eq!(url("fe80::1", 88), "tcp://[fe80::1]:88");
        for bad in ["https://kdc/KdcProxy", "dc1:http", ":88", ""] {
            assert!(address(bad).is_err(), "{bad}");
        }
    }

    #[tokio::test]
    async fn a_given_kdc_is_used_when_it_answers_and_refused_otherwise() {
        let route = fake(&["dc1.corp"]);
        let found = locate(&kerberos(Some("dc1.corp:8888"), &route), "desk.corp", None).await;
        assert_eq!(kdc_of(found.unwrap()), ("dc1.corp".to_owned(), Some(8888)));
        let missing = locate(&kerberos(Some("dc2.corp"), &route), "desk.corp", None).await;
        assert!(missing.unwrap_err().to_string().contains("dc2.corp"));
    }

    #[tokio::test]
    async fn a_found_kdc_is_used_only_when_it_answers() {
        std::env::set_var("SSPI_KDC_URL_KERBEROS-TEST.INVALID", "tcp://dc1.corp:88");
        let realm = || Some("KERBEROS-TEST.INVALID".to_owned());
        let up = fake(&["dc1.corp"]);
        let found = locate(&kerberos(None, &up), "desk.corp", realm()).await;
        assert_eq!(kdc_of(found.unwrap()), ("dc1.corp".to_owned(), Some(88)));
        let down = fake(&[]);
        assert!(locate(&kerberos(None, &down), "desk.corp", realm())
            .await
            .unwrap()
            .is_none());
    }

    #[tokio::test]
    async fn ip_servers_and_hosts_without_a_realm_use_ntlm() {
        let route = fake(&["dc1.corp"]);
        for server in ["10.0.0.5", "[::1]"] {
            let config = locate(&kerberos(Some("dc1.corp"), &route), server, None).await;
            assert!(config.unwrap().is_none(), "{server}");
        }
        assert!(locate(&kerberos(None, &route), "desk.corp", None)
            .await
            .unwrap()
            .is_none());
    }

    #[tokio::test]
    async fn kdc_requests_go_over_tcp_with_one_length_prefix_and_keep_the_reply_frame() {
        let requests = [
            (
                NetworkProtocol::Tcp,
                "tcp://dc1:88",
                vec![0, 0, 0, 3, 1, 2, 3],
            ),
            (NetworkProtocol::Udp, "udp://dc1:88", vec![1, 2, 3]),
        ];
        for (protocol, url, data) in requests {
            let (route, mut kdc) = serving();
            let serve = async {
                let mut request = [0; 7];
                kdc.read_exact(&mut request).await.unwrap();
                assert_eq!(request, [0, 0, 0, 3, 1, 2, 3]);
                kdc.write_all(&[0, 0, 0, 2, 9, 8]).await.unwrap();
            };
            let request = NetworkRequest {
                protocol,
                url: url.parse().unwrap(),
                data,
            };
            let mut client = Client(Some(&route));
            let sent = ironrdp_tokio::NetworkClient::send(&mut client, &request);
            let (reply, ()) = tokio::join!(sent, serve);
            assert_eq!(reply.unwrap(), [0, 0, 0, 2, 9, 8], "{protocol:?}");
        }
    }

    #[tokio::test]
    async fn an_oversized_kdc_reply_is_refused() {
        let (route, mut kdc) = serving();
        kdc.write_all(&[0x7f, 0xff, 0xff, 0xff]).await.unwrap();
        let reply = exchange(&route, "dc1", 88, &[0, 0, 0, 0]).await;
        assert!(reply.unwrap_err().to_string().contains("too large"));
    }
}
