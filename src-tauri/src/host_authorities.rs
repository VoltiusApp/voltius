//! Certificate authorities trusted to vouch for host keys, like OpenSSH's
//! `@cert-authority` lines in known_hosts. Kept on this device only, as known
//! hosts are.

use crate::commands::openssh::wildcard;
use crate::error::{AppError, ErrorCode};
use crate::proxy;
use crate::ssh::client::verifiable_key_type;
use chrono::Utc;
use russh::keys::ssh_key::certificate::CertType;
use russh::keys::ssh_key::{Algorithm, Certificate, Fingerprint, HashAlg, PublicKey};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use uuid::Uuid;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct HostAuthority {
    pub id: String,
    /// OpenSSH host patterns, comma-separated, e.g. `*.example.com,!bastion.example.com`.
    pub patterns: String,
    /// The port the authority vouches for; 0 means every port.
    #[serde(default)]
    pub port: u16,
    /// The authority's public key in OpenSSH form, without its comment.
    pub public_key: String,
    /// SHA-256 fingerprint of `public_key`, as OpenSSH prints it.
    pub fingerprint: String,
    #[serde(default)]
    pub comment: String,
    pub created_at: String,
}

const MAX_PATTERNS_LEN: usize = 1024;

fn pattern_invalid(pattern: &str) -> AppError {
    AppError::coded(
        ErrorCode::HostPatternInvalid,
        format!("Host pattern \"{pattern}\" can't be used: it is empty or contains a space."),
    )
    .with_param("pattern", pattern)
}

/// The patterns normalized (trimmed, lowercased, empty items dropped), or why they can't be used.
pub fn check_patterns(patterns: &str) -> Result<String, AppError> {
    let items: Vec<String> = patterns
        .split(',')
        .map(|p| p.trim().to_ascii_lowercase())
        .filter(|p| !p.is_empty())
        .collect();
    if items.iter().all(|p| p.starts_with('!')) {
        return Err(AppError::coded(
            ErrorCode::HostPatternsMissing,
            "Enter at least one host pattern the authority vouches for, not only exclusions.",
        ));
    }
    if let Some(bad) = items.iter().find(|p| {
        p.trim_start_matches('!').is_empty()
            || p.chars().any(|c| c.is_whitespace() || c.is_control())
    }) {
        return Err(pattern_invalid(bad));
    }
    let joined = items.join(",");
    if joined.len() > MAX_PATTERNS_LEN {
        return Err(AppError::coded(
            ErrorCode::HostPatternsTooLong,
            "The host patterns are too long.",
        ));
    }
    Ok(joined)
}

/// Whether `host` matches `patterns`: any positive pattern matches and no `!` pattern does.
pub fn host_matches(patterns: &str, host: &str) -> bool {
    let host = host.to_ascii_lowercase();
    let mut hit = false;
    for p in patterns.split(',') {
        if let Some(excluded) = p.strip_prefix('!') {
            if wildcard(excluded, &host) {
                return false;
            }
        } else if wildcard(p, &host) {
            hit = true;
        }
    }
    hit
}

pub fn applies_to(authority: &HostAuthority, host: &str, port: u16) -> bool {
    (authority.port == 0 || authority.port == port) && host_matches(&authority.patterns, host)
}

/// A CA key from OpenSSH text: (key without comment, SHA-256 fingerprint, comment).
pub fn parse_authority_key(text: &str) -> Result<(String, String, String), AppError> {
    let key = PublicKey::from_openssh(text.trim()).map_err(|_| {
        AppError::coded(
            ErrorCode::AuthorityKeyInvalid,
            "This is not an SSH public key in OpenSSH format.",
        )
    })?;
    let algorithm = key.algorithm();
    if !verifiable_key_type(&algorithm) {
        let name = algorithm.as_str();
        return Err(AppError::coded(
            ErrorCode::AuthorityKeyUnsupported,
            format!("{name} keys can't be used as a host certificate authority."),
        )
        .with_param("algorithm", name));
    }
    let comment = key.comment().to_string();
    let fingerprint = key.fingerprint(HashAlg::Sha256).to_string();
    let bare = PublicKey::new(key.key_data().clone(), "");
    let openssh = bare
        .to_openssh()
        .map_err(|e| AppError::Msg(e.to_string()))?;
    Ok((openssh, fingerprint, comment))
}

pub fn new_authority(patterns: &str, port: u16, key_text: &str) -> Result<HostAuthority, AppError> {
    let patterns = check_patterns(patterns)?;
    let (public_key, fingerprint, comment) = parse_authority_key(key_text)?;
    Ok(HostAuthority {
        id: Uuid::new_v4().to_string(),
        patterns,
        port,
        public_key,
        fingerprint,
        comment,
        created_at: Utc::now().to_rfc3339(),
    })
}

pub fn signer_of(cert: &Certificate) -> Fingerprint {
    cert.signature_key().fingerprint(HashAlg::Sha256)
}

/// Why a certificate from a trusted authority was refused.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CertProblem {
    UserCertificate,
    Sha1Signature,
    NotYetValid,
    Expired,
    BadSignature,
    CriticalOptions,
    NoPrincipals,
    WrongHost,
}

impl CertProblem {
    fn reason(self, host: &str) -> String {
        match self {
            Self::UserCertificate => "is a user certificate, not a host certificate".into(),
            Self::Sha1Signature => {
                "is signed with ssh-rsa (SHA-1), which is no longer accepted".into()
            }
            Self::NotYetValid => "is not valid yet".into(),
            Self::Expired => "has expired".into(),
            Self::BadSignature => "has an invalid signature".into(),
            Self::CriticalOptions => {
                "carries critical options this client does not understand".into()
            }
            Self::NoPrincipals => "names no host".into(),
            Self::WrongHost => format!("is not valid for {host}"),
        }
    }

    pub fn refusal(self, host: &str, port: u16, authority: &Fingerprint) -> AppError {
        let code = match self {
            Self::NotYetValid | Self::Expired => ErrorCode::SshHostCertificateExpired,
            Self::NoPrincipals | Self::WrongHost => ErrorCode::SshHostCertificateWrongHost,
            _ => ErrorCode::SshHostCertificateInvalid,
        };
        AppError::coded(
            code,
            format!(
                "The host certificate of {} {}. It was signed by the trusted \
                 authority {authority}, so the connection was refused.",
                proxy::authority(host, port),
                self.reason(host)
            ),
        )
        .with_param("host", proxy::bracketed(host))
        .with_param("port", port)
        .with_param("authority", authority)
    }
}

/// An authority vouches for host:port, the server showed no certificate from it, its key isn't
/// pinned, and nobody can be asked: trusting it on first use would let anyone take its place.
pub fn certificate_required(host: &str, port: u16) -> AppError {
    AppError::coded(
        ErrorCode::SshHostCertificateRequired,
        format!(
            "A trusted certificate authority vouches for {}, but the server did not \
             present a host certificate it signed, so the connection was refused.",
            proxy::authority(host, port)
        ),
    )
    .with_param("host", proxy::bracketed(host))
    .with_param("port", port)
}

/// Ok when `cert` is a host certificate for `host`, valid at `now`, signed by `authority`,
/// as OpenSSH's `check_host_cert` requires.
pub fn verify_host_certificate(
    cert: &Certificate,
    host: &str,
    now: u64,
    authority: &Fingerprint,
) -> Result<(), CertProblem> {
    if cert.cert_type() != CertType::Host {
        return Err(CertProblem::UserCertificate);
    }
    if !signature_accepted(&cert.signature().algorithm()) {
        return Err(CertProblem::Sha1Signature);
    }
    if now < cert.valid_after() {
        return Err(CertProblem::NotYetValid);
    }
    if now >= cert.valid_before() {
        return Err(CertProblem::Expired);
    }
    cert.validate_at(now, [authority])
        .map_err(|_| CertProblem::BadSignature)?;
    if !cert.critical_options().is_empty() {
        return Err(CertProblem::CriticalOptions);
    }
    let principals = cert.valid_principals();
    if principals.is_empty() {
        return Err(CertProblem::NoPrincipals);
    }
    if !principals.iter().any(|p| p.eq_ignore_ascii_case(host)) {
        return Err(CertProblem::WrongHost);
    }
    Ok(())
}

/// CA signatures this client accepts: everything but ssh-rsa, whose hash is SHA-1.
pub(crate) fn signature_accepted(algorithm: &Algorithm) -> bool {
    !matches!(algorithm, Algorithm::Rsa { hash: None })
}

pub fn now_unix() -> u64 {
    Utc::now().timestamp().max(0) as u64
}

/// The `@cert-authority` lines of an OpenSSH known_hosts file, one authority per
/// port they name (`[pattern]:port`; a bare pattern means port 22, as in OpenSSH).
/// Hashed patterns (`|1|…`) can't be matched against a host name, and an
/// authority the same file revokes (`@revoked`) must not be trusted: both are skipped.
pub fn from_known_hosts(text: &str) -> (Vec<HostAuthority>, usize) {
    let revoked: Vec<(&str, &str)> = text
        .lines()
        .filter_map(|line| {
            let mut parts = line.split_whitespace();
            (parts.next() == Some("@revoked")).then_some(())?;
            let _hosts = parts.next()?;
            Some((parts.next()?, parts.next()?))
        })
        .collect();
    let mut found = Vec::new();
    let mut skipped = 0;
    for line in text.lines() {
        let mut parts = line.split_whitespace();
        if parts.next() != Some("@cert-authority") {
            continue;
        }
        let (Some(hosts), Some(algo), Some(blob)) = (parts.next(), parts.next(), parts.next())
        else {
            skipped += 1;
            continue;
        };
        if revoked.iter().any(|&(_, b)| b == blob) {
            skipped += 1;
            continue;
        }
        let comment = parts.collect::<Vec<_>>().join(" ");
        let key_text = format!("{algo} {blob} {comment}");
        let mut by_port: BTreeMap<u16, Vec<String>> = BTreeMap::new();
        let mut exclusions = Vec::new();
        let mut usable = true;
        for item in hosts.split(',') {
            let (negated, item) = match item.strip_prefix('!') {
                Some(rest) => (true, rest),
                None => (false, item),
            };
            if item.starts_with('|') {
                usable = false;
                break;
            }
            let (pattern, port) = match item.strip_prefix('[').and_then(|r| r.split_once("]:")) {
                // Port 0 stores as "every port", but `[h]:0` matches nothing in OpenSSH.
                Some((p, port)) => match port.parse::<u16>() {
                    Ok(port) if port != 0 => (p.to_string(), port),
                    _ => {
                        usable = false;
                        break;
                    }
                },
                None => (item.to_string(), 22),
            };
            if negated {
                exclusions.push(format!("!{pattern}"));
            } else {
                by_port.entry(port).or_default().push(pattern);
            }
        }
        if !usable || by_port.is_empty() {
            skipped += 1;
            continue;
        }
        for (port, mut patterns) in by_port {
            patterns.extend(exclusions.iter().cloned());
            match new_authority(&patterns.join(","), port, &key_text) {
                Ok(a) => found.push(a),
                Err(_) => skipped += 1,
            }
        }
    }
    (found, skipped)
}

#[cfg(test)]
mod tests {
    use super::*;
    use russh::keys::ssh_key::certificate::Builder;
    use russh::keys::ssh_key::private::Ed25519Keypair;
    use russh::keys::ssh_key::PrivateKey;
    use std::sync::atomic::{AtomicU8, Ordering};

    fn key() -> PrivateKey {
        static SEED: AtomicU8 = AtomicU8::new(1);
        Ed25519Keypair::from_seed(&[SEED.fetch_add(1, Ordering::Relaxed); 32]).into()
    }

    fn cert(
        subject: &PrivateKey,
        ca: &PrivateKey,
        kind: CertType,
        principals: &[&str],
        valid: (u64, u64),
    ) -> Certificate {
        let mut b = Builder::new(
            [0u8; 16],
            subject.public_key().key_data().clone(),
            valid.0,
            valid.1,
        )
        .unwrap();
        b.cert_type(kind).unwrap();
        b.key_id("test").unwrap();
        if principals.is_empty() {
            b.all_principals_valid().unwrap();
        }
        for p in principals {
            b.valid_principal(*p).unwrap();
        }
        b.sign(ca).unwrap()
    }

    fn fp(k: &PrivateKey) -> Fingerprint {
        k.public_key().fingerprint(HashAlg::Sha256)
    }

    const NOW: u64 = 1_800_000_000;
    const VALID: (u64, u64) = (NOW - 60, NOW + 3600);

    #[test]
    fn a_valid_host_certificate_passes() {
        let (host, ca) = (key(), key());
        let c = cert(&host, &ca, CertType::Host, &["db.example.com"], VALID);
        assert_eq!(
            verify_host_certificate(&c, "DB.example.com", NOW, &fp(&ca)),
            Ok(())
        );
    }

    #[test]
    fn a_certificate_for_another_host_is_refused() {
        let (host, ca) = (key(), key());
        let c = cert(&host, &ca, CertType::Host, &["db.example.com"], VALID);
        assert_eq!(
            verify_host_certificate(&c, "web.example.com", NOW, &fp(&ca)),
            Err(CertProblem::WrongHost)
        );
    }

    #[test]
    fn a_certificate_without_principals_is_refused() {
        let (host, ca) = (key(), key());
        let c = cert(&host, &ca, CertType::Host, &[], VALID);
        assert_eq!(
            verify_host_certificate(&c, "db.example.com", NOW, &fp(&ca)),
            Err(CertProblem::NoPrincipals)
        );
    }

    #[test]
    fn a_user_certificate_is_refused() {
        let (host, ca) = (key(), key());
        let c = cert(&host, &ca, CertType::User, &["db.example.com"], VALID);
        assert_eq!(
            verify_host_certificate(&c, "db.example.com", NOW, &fp(&ca)),
            Err(CertProblem::UserCertificate)
        );
    }

    #[test]
    fn an_expired_or_future_certificate_is_refused() {
        let (host, ca) = (key(), key());
        let c = cert(&host, &ca, CertType::Host, &["db"], (NOW - 100, NOW - 10));
        assert_eq!(
            verify_host_certificate(&c, "db", NOW, &fp(&ca)),
            Err(CertProblem::Expired)
        );
        let c = cert(&host, &ca, CertType::Host, &["db"], (NOW + 10, NOW + 100));
        assert_eq!(
            verify_host_certificate(&c, "db", NOW, &fp(&ca)),
            Err(CertProblem::NotYetValid)
        );
    }

    #[test]
    fn a_certificate_signed_by_another_authority_is_refused() {
        let (host, ca, other) = (key(), key(), key());
        let c = cert(&host, &other, CertType::Host, &["db"], VALID);
        assert_eq!(
            verify_host_certificate(&c, "db", NOW, &fp(&ca)),
            Err(CertProblem::BadSignature)
        );
    }

    #[test]
    fn a_certificate_with_critical_options_is_refused() {
        let (host, ca) = (key(), key());
        let mut b = Builder::new(
            [0u8; 16],
            host.public_key().key_data().clone(),
            VALID.0,
            VALID.1,
        )
        .unwrap();
        b.cert_type(CertType::Host).unwrap();
        b.key_id("test").unwrap();
        b.valid_principal("db").unwrap();
        b.critical_option("force-command", "true").unwrap();
        let c = b.sign(&ca).unwrap();
        assert_eq!(
            verify_host_certificate(&c, "db", NOW, &fp(&ca)),
            Err(CertProblem::CriticalOptions)
        );
    }

    #[test]
    fn an_ssh_rsa_sha1_signature_is_not_accepted() {
        assert!(!signature_accepted(&Algorithm::Rsa { hash: None }));
        assert!(signature_accepted(&Algorithm::Rsa {
            hash: Some(HashAlg::Sha512)
        }));
        assert!(signature_accepted(&Algorithm::Ed25519));
    }

    #[test]
    fn patterns_match_like_openssh() {
        let p = check_patterns(" *.Example.com , !bastion.example.com,").unwrap();
        assert_eq!(p, "*.example.com,!bastion.example.com");
        assert!(host_matches(&p, "db.example.com"));
        assert!(!host_matches(&p, "bastion.example.com"));
        assert!(!host_matches(&p, "example.org"));
        assert!(host_matches("db?.lan", "db1.lan"));
        let code = |p: &str| check_patterns(p).unwrap_err().code();
        assert_eq!(code("!a.example.com"), Some(ErrorCode::HostPatternsMissing));
        assert_eq!(code(" , "), Some(ErrorCode::HostPatternsMissing));
        assert_eq!(code("a b"), Some(ErrorCode::HostPatternInvalid));
        assert_eq!(code("a,!"), Some(ErrorCode::HostPatternInvalid));
        assert_eq!(
            code(&"a".repeat(2000)),
            Some(ErrorCode::HostPatternsTooLong)
        );
    }

    #[test]
    fn the_port_limits_an_authority() {
        let ca = key();
        let text = ca.public_key().to_openssh().unwrap();
        let mut a = new_authority("*.example.com", 22, &text).unwrap();
        assert!(applies_to(&a, "db.example.com", 22));
        assert!(!applies_to(&a, "db.example.com", 2222));
        a.port = 0;
        assert!(applies_to(&a, "db.example.com", 2222));
    }

    #[test]
    fn authority_keys_are_stored_without_comment() {
        let ca = key();
        let mut public = ca.public_key().clone();
        public.set_comment("ops-ca");
        let (openssh, fingerprint, comment) =
            parse_authority_key(&public.to_openssh().unwrap()).unwrap();
        assert_eq!(comment, "ops-ca");
        assert_eq!(fingerprint, fp(&ca).to_string());
        assert!(!openssh.contains("ops-ca"));
        assert_eq!(
            parse_authority_key("not a key").unwrap_err().code(),
            Some(ErrorCode::AuthorityKeyInvalid)
        );
    }

    #[test]
    fn known_hosts_lines_become_one_authority_per_port() {
        let ca = key();
        let k = ca.public_key().to_openssh().unwrap();
        let text = format!(
            "db.example.com ssh-ed25519 AAAA\n\
             @cert-authority *.example.com,[*.example.com]:2222,!bastion.example.com {k} ops\n\
             @cert-authority |1|abc=|def= {k}\n\
             @cert-authority [*.lan]:0 {k}\n\
             @revoked * ssh-ed25519 AAAAunrelated\n"
        );
        let (found, skipped) = from_known_hosts(&text);
        assert_eq!(skipped, 2);
        let got: Vec<(u16, &str)> = found
            .iter()
            .map(|a| (a.port, a.patterns.as_str()))
            .collect();
        assert_eq!(
            got,
            vec![
                (22, "*.example.com,!bastion.example.com"),
                (2222, "*.example.com,!bastion.example.com"),
            ]
        );
        assert_eq!(found[0].comment, "ops");
    }

    #[test]
    fn an_authority_the_file_revokes_is_not_imported() {
        let ca = key();
        let k = ca.public_key().to_openssh().unwrap();
        let text = format!("@cert-authority *.example.com {k}\n@revoked * {k}\n");
        assert_eq!(from_known_hosts(&text), (Vec::new(), 1));
    }
}

#[cfg(test)]
pub(crate) mod handshake_tests {
    use super::*;
    use crate::error::Classify;
    use crate::known_hosts::KnownHostsStore;
    pub(crate) use crate::port_forward::test_ssh::served_key;
    use crate::port_forward::test_ssh::{host_key, serve_one};
    use crate::ssh::client::{client_config, connect_first_hop_plain, hop_config, HopError};
    use russh::keys::ssh_key::certificate::Builder;
    use russh::keys::ssh_key::private::Ed25519Keypair;
    use russh::keys::ssh_key::PrivateKey;
    use std::sync::Arc;

    pub(crate) struct NoAuth;
    impl russh::server::Handler for NoAuth {
        type Error = russh::Error;
    }

    pub(crate) fn ca(seed: u8) -> PrivateKey {
        Ed25519Keypair::from_seed(&[seed; 32]).into()
    }

    pub(crate) fn host_cert(ca: &PrivateKey, principal: &str) -> Certificate {
        let mut b = Builder::new(
            [0u8; 16],
            host_key().public_key().key_data().clone(),
            0,
            u64::MAX,
        )
        .unwrap();
        b.cert_type(CertType::Host).unwrap();
        b.key_id("host").unwrap();
        b.valid_principal(principal).unwrap();
        b.sign(ca).unwrap()
    }

    pub(crate) fn trusting(ca: &PrivateKey) -> Arc<KnownHostsStore> {
        let key = ca.public_key().to_openssh().unwrap();
        Arc::new(KnownHostsStore::with_authorities(vec![new_authority(
            "127.0.0.1",
            0,
            &key,
        )
        .unwrap()]))
    }

    /// Serves one connection presenting `certs` (none: only the plain key), and returns its port.
    pub(crate) async fn certified_server(certs: Vec<Certificate>) -> u16 {
        let server = russh::server::Config {
            certificates: certs,
            ..Default::default()
        };
        serve_one(server, NoAuth).await
    }

    async fn handshake(
        certs: Vec<Certificate>,
        store: &Arc<KnownHostsStore>,
        pinned: bool,
    ) -> Result<(), HopError> {
        let port = certified_server(certs).await;
        if pinned {
            store
                .add_new("127.0.0.1", port, served_key(), "personal")
                .await;
        }
        let config = Arc::new(client_config(0, 3, false));
        connect_first_hop_plain(
            &config,
            &Default::default(),
            store,
            "127.0.0.1",
            port,
            "u",
            1,
        )
        .await
        .map(|_| ())
    }

    async fn pinned_keys(store: &KnownHostsStore) -> Vec<String> {
        store
            .list()
            .await
            .into_iter()
            .map(|e| e.fingerprint)
            .collect()
    }

    #[tokio::test]
    async fn a_certificate_from_a_trusted_authority_is_accepted_without_pinning() {
        let ca = ca(7);
        let store = trusting(&ca);
        handshake(vec![host_cert(&ca, "127.0.0.1")], &store, false)
            .await
            .unwrap();
        assert!(
            pinned_keys(&store).await.is_empty(),
            "nothing is learned by TOFU"
        );
    }

    #[test]
    fn a_refusal_keeps_an_ipv6_address_and_its_port_apart() {
        let AppError::Coded {
            message, params, ..
        } = certificate_required("2001:db8::1", 22)
        else {
            panic!("a refusal carries its code");
        };
        assert!(message.contains("[2001:db8::1]:22"), "{message}");
        assert_eq!(params["host"], "[2001:db8::1]");
    }

    #[tokio::test]
    async fn a_certificate_for_another_host_is_refused() {
        let ca = ca(7);
        let store = trusting(&ca);
        let err = handshake(vec![host_cert(&ca, "db.example.com")], &store, false)
            .await
            .unwrap_err();
        assert_eq!(
            err.error_code(),
            Some(ErrorCode::SshHostCertificateWrongHost)
        );
        assert!(
            format!("{err:?}").contains("is not valid for 127.0.0.1"),
            "{err:?}"
        );
        assert!(pinned_keys(&store).await.is_empty());
    }

    #[tokio::test]
    async fn without_a_prompt_an_unknown_key_behind_an_untrusted_authority_is_refused() {
        let store = trusting(&ca(7));
        let err = handshake(vec![host_cert(&ca(8), "127.0.0.1")], &store, false)
            .await
            .unwrap_err();
        assert_eq!(
            err.error_code(),
            Some(ErrorCode::SshHostCertificateRequired)
        );
        assert!(pinned_keys(&store).await.is_empty());
    }

    #[tokio::test]
    async fn a_pinned_key_behind_an_untrusted_authority_is_still_accepted() {
        let store = trusting(&ca(7));
        handshake(vec![host_cert(&ca(8), "127.0.0.1")], &store, true)
            .await
            .unwrap();
        assert_eq!(pinned_keys(&store).await, [served_key()]);
    }

    #[tokio::test]
    async fn without_a_prompt_a_plain_key_on_a_covered_host_is_refused_unless_pinned() {
        let store = trusting(&ca(7));
        let err = handshake(Vec::new(), &store, false).await.unwrap_err();
        assert_eq!(
            err.error_code(),
            Some(ErrorCode::SshHostCertificateRequired)
        );
        assert!(pinned_keys(&store).await.is_empty());

        handshake(Vec::new(), &store, true).await.unwrap();
    }

    #[tokio::test]
    async fn certificates_are_asked_for_only_where_an_authority_applies() {
        let config = Arc::new(client_config(0, 3, false));
        let store = trusting(&ca(7));
        let plain = hop_config(&config, &store, "10.0.0.1", 22).await;
        assert!(Arc::ptr_eq(&plain, &config));
        let certified = hop_config(&config, &store, "127.0.0.1", 22).await;
        let names: Vec<String> = certified
            .preferred
            .host_key_certificates
            .iter()
            .map(|a| a.to_certificate_type())
            .collect();
        assert!(
            names.contains(&"ssh-ed25519-cert-v01@openssh.com".to_string()),
            "{names:?}"
        );
        assert!(
            names
                .iter()
                .any(|n| n == "rsa-sha2-256-cert-v01@openssh.com"),
            "{names:?}"
        );
        assert!(!names.iter().any(|n| n == "ssh-rsa-cert-v01@openssh.com"));
    }
}
