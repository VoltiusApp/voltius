use std::sync::{Arc, Mutex};

use serde::Deserialize;
use tokio_rustls::rustls::pki_types::CertificateDer;
use voltius_desktop::rdp::{self, Gateway, TrustCertificate};
use voltius_desktop::AsyncStream;

use crate::error::AppError;
use crate::known_hosts::{ConflictPrompt, FirstSight, KnownHostsStore};
use crate::tls::tls_fingerprint;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GatewayOptions {
    pub endpoint: String,
    /// None: the gateway takes the host's own credentials.
    #[serde(default)]
    pub username: Option<String>,
    #[serde(default)]
    pub password: Option<String>,
}

pub(super) struct Dial<'a> {
    gateway: Gateway,
    host: String,
    port: u16,
    known_hosts: &'a KnownHostsStore,
    prompt: Option<&'a ConflictPrompt>,
}

impl<'a> Dial<'a> {
    pub(super) fn new(
        gateway: Gateway,
        known_hosts: &'a KnownHostsStore,
        prompt: Option<&'a ConflictPrompt>,
    ) -> Self {
        let (host, port) = address(&gateway.endpoint);
        Self {
            gateway,
            host,
            port,
            known_hosts,
            prompt,
        }
    }

    pub(super) fn endpoint(&self) -> &str {
        &self.gateway.endpoint
    }

    /// Platform roots first; a certificate they refuse is shown to the user and pinned.
    pub(super) async fn open(
        &self,
        server: &str,
        port: u16,
    ) -> Result<Box<dyn AsyncStream>, AppError> {
        let pins = self
            .known_hosts
            .fingerprints_for(&self.host, self.port)
            .await;
        let refused = Arc::new(Mutex::new(None));
        let first = rdp::tunnel(&self.gateway, server, port, trusting(pins, &refused)).await;
        let error = match first {
            Ok(stream) => return Ok(stream),
            Err(e) => e,
        };
        let Some(fingerprint) = refused.lock().unwrap_or_else(|e| e.into_inner()).take() else {
            return Err(error.into());
        };
        self.known_hosts
            .verify_or_prompt(
                &self.host,
                self.port,
                fingerprint.clone(),
                self.prompt,
                FirstSight::Ask,
            )
            .await?;
        let pinned = trusting(vec![fingerprint], &Arc::default());
        Ok(rdp::tunnel(&self.gateway, server, port, pinned).await?)
    }
}

/// The host's own credentials, written `DOMAIN\user` as the gateway expects, unless the
/// gateway has its own.
pub(super) fn credentials(
    options: GatewayOptions,
    username: Option<&str>,
    password: Option<&str>,
    domain: Option<&str>,
) -> Gateway {
    let own = options.username.filter(|u| !u.is_empty());
    let username = match (&own, username, domain) {
        (Some(user), _, _) => user.clone(),
        (None, Some(user), Some(domain))
            if !domain.is_empty() && !user.contains('\\') && !user.contains('@') =>
        {
            format!("{domain}\\{user}")
        }
        (None, user, _) => user.unwrap_or_default().to_owned(),
    };
    let password = match own {
        Some(_) => options.password,
        None => password.map(str::to_owned),
    };
    Gateway {
        endpoint: options.endpoint.trim().to_owned(),
        username,
        password: password.unwrap_or_default(),
    }
}

fn trusting(pins: Vec<String>, refused: &Arc<Mutex<Option<String>>>) -> TrustCertificate {
    let refused = Arc::clone(refused);
    Arc::new(move |der| {
        let fingerprint = tls_fingerprint(&CertificateDer::from(der));
        let trusted = pins.contains(&fingerprint);
        if !trusted {
            *refused.lock().unwrap_or_else(|e| e.into_inner()) = Some(fingerprint);
        }
        trusted
    })
}

fn address(endpoint: &str) -> (String, u16) {
    let endpoint = endpoint.trim();
    let (host, port) = match endpoint.strip_prefix('[').and_then(|v6| v6.split_once(']')) {
        Some((host, rest)) => (host, rest.strip_prefix(':')),
        None => match endpoint.rsplit_once(':') {
            Some((host, port)) if !host.contains(':') => (host, Some(port)),
            _ => (endpoint, None),
        },
    };
    let port = port.and_then(|p| p.parse().ok()).unwrap_or(443);
    (host.to_owned(), port)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn options(username: Option<&str>, password: Option<&str>) -> GatewayOptions {
        GatewayOptions {
            endpoint: " gw.corp ".into(),
            username: username.map(Into::into),
            password: password.map(Into::into),
        }
    }

    #[test]
    fn the_address_defaults_to_443_and_keeps_ipv6_brackets_out() {
        assert_eq!(address("gw.corp"), ("gw.corp".into(), 443));
        assert_eq!(address("gw.corp:8443"), ("gw.corp".into(), 8443));
        assert_eq!(address("[fd00::1]:4443"), ("fd00::1".into(), 4443));
        assert_eq!(address("[fd00::1]"), ("fd00::1".into(), 443));
        assert_eq!(address("fd00::1"), ("fd00::1".into(), 443));
    }

    #[test]
    fn the_host_credentials_carry_the_domain_unless_the_gateway_has_its_own() {
        let host = credentials(options(None, None), Some("alice"), Some("pw"), Some("CORP"));
        assert_eq!(host.endpoint, "gw.corp");
        assert_eq!(
            (host.username.as_str(), host.password.as_str()),
            ("CORP\\alice", "pw")
        );

        let upn = credentials(
            options(None, None),
            Some("alice@corp"),
            Some("pw"),
            Some("CORP"),
        );
        assert_eq!(upn.username, "alice@corp");

        let own = credentials(
            options(Some("gwuser"), Some("gwpw")),
            Some("alice"),
            Some("pw"),
            None,
        );
        assert_eq!(
            (own.username.as_str(), own.password.as_str()),
            ("gwuser", "gwpw")
        );
    }

    #[test]
    fn only_a_pinned_certificate_passes_and_a_refused_one_is_kept() {
        let pinned = tls_fingerprint(&CertificateDer::from(&b"pinned"[..]));
        let refused = Arc::new(Mutex::new(None));
        let trust = trusting(vec![pinned], &refused);
        assert!(trust(b"pinned"));
        assert!(refused.lock().unwrap().is_none());
        assert!(!trust(b"other"));
        let kept = refused.lock().unwrap().clone();
        assert_eq!(
            kept,
            Some(tls_fingerprint(&CertificateDer::from(&b"other"[..])))
        );
    }
}
