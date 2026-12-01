//! Importing SSH keys and credentials from password managers through their own
//! CLIs, on the desktop. Nothing here keeps a connection open: entries are read
//! when the user imports or checks for changes.

pub mod bitwarden;
pub mod links;
pub mod onepassword;
pub mod protonpass;
pub mod runner;

use serde::Serialize;

#[derive(Debug, Clone, Copy, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum PmKind {
    SshKey,
    Login,
    Server,
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum PmState {
    Unlocked,
    Locked,
    SignedOut,
    Missing,
}

/// What a list shows: no secrets.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PmItem {
    pub id: String,
    pub title: String,
    pub kind: PmKind,
    pub vault: Option<String>,
    pub updated: Option<String>,
    pub host: Option<String>,
    pub port: Option<u16>,
    pub username: Option<String>,
}

/// One entry's importable content, read only when importing or checking.
#[derive(Debug, Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PmSecret {
    pub username: Option<String>,
    pub password: Option<String>,
    pub private_key: Option<String>,
    pub public_key: Option<String>,
    /// A Base32 secret or an `otpauth://` link, as the manager stores it.
    pub totp: Option<String>,
    pub host: Option<String>,
    pub port: Option<u16>,
}

/// Host, port and user of an address a manager stores for a server: `ssh://user@host:port`,
/// or (only with `allow_bare`, for entries that are servers) `host:port` or a bare host.
/// Web addresses are not hosts, with or without a scheme.
pub fn ssh_address_of(
    raw: &str,
    allow_bare: bool,
) -> Option<(String, Option<u16>, Option<String>)> {
    let raw = raw.trim();
    let rest = match raw.split_once("://") {
        Some((scheme, rest)) if scheme.eq_ignore_ascii_case("ssh") => rest,
        Some(_) => return None,
        None if allow_bare => raw,
        None => return None,
    };
    let rest = rest.split(['/', '?', '#']).next().unwrap_or_default();
    let (user, hostport) = match rest.rsplit_once('@') {
        Some((u, h)) => (Some(u.to_string()).filter(|u| !u.is_empty()), h),
        None => (None, rest),
    };
    let (host, port) = match hostport.rsplit_once(':') {
        Some((h, p)) if !h.contains(':') || h.starts_with('[') => (h, p.parse::<u16>().ok()),
        _ => (hostport, None),
    };
    let host = host.trim_start_matches('[').trim_end_matches(']');
    if host.is_empty() || host.contains(char::is_whitespace) {
        return None;
    }
    Some((host.to_string(), port, user))
}

#[cfg(test)]
mod tests {
    use super::ssh_address_of;

    fn ssh_address(raw: &str) -> Option<(String, Option<u16>, Option<String>)> {
        ssh_address_of(raw, true)
    }

    #[test]
    fn a_bare_address_is_a_host_only_where_allowed() {
        assert_eq!(ssh_address_of("github.com", false), None);
        assert_eq!(ssh_address_of("localhost:3000", false), None);
        assert_eq!(
            ssh_address_of("ssh://git@github.com", false),
            Some(("github.com".into(), None, Some("git".into())))
        );
        assert_eq!(
            ssh_address_of("nas.local", true),
            Some(("nas.local".into(), None, None))
        );
    }

    #[test]
    fn ssh_addresses_and_bare_hosts_are_hosts_web_addresses_are_not() {
        assert_eq!(
            ssh_address("ssh://admin@db.example.com:2222/x"),
            Some(("db.example.com".into(), Some(2222), Some("admin".into())))
        );
        assert_eq!(
            ssh_address("nas.local"),
            Some(("nas.local".into(), None, None))
        );
        assert_eq!(
            ssh_address("10.0.0.5:22"),
            Some(("10.0.0.5".into(), Some(22), None))
        );
        assert_eq!(ssh_address("https://shop.example.com"), None);
        assert_eq!(ssh_address(""), None);
    }
}
