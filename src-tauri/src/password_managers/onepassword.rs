//! 1Password through `op` (CLI 2). Sign-in stays with `op`: Voltius only asks
//! whether it is signed in, lists items and reads the one being imported.

use super::runner::{run, MISSING};
use super::{ssh_address_of, PmItem, PmKind, PmSecret, PmState};
use serde::Deserialize;
use std::time::Duration;

const TIMEOUT: Duration = Duration::from_secs(30);

#[derive(Deserialize)]
struct Vault {
    name: Option<String>,
}

#[derive(Deserialize)]
struct Url {
    href: Option<String>,
    #[serde(default)]
    primary: bool,
}

#[derive(Deserialize)]
struct SshFormat {
    value: Option<String>,
}

#[derive(Deserialize, Default)]
struct SshFormats {
    openssh: Option<SshFormat>,
}

#[derive(Deserialize)]
struct Field {
    #[serde(default)]
    id: String,
    #[serde(default, rename = "type")]
    kind: String,
    #[serde(default)]
    purpose: String,
    #[serde(default)]
    label: String,
    value: Option<String>,
    #[serde(default)]
    ssh_formats: Option<SshFormats>,
}

#[derive(Deserialize)]
struct Item {
    id: String,
    #[serde(default)]
    title: String,
    #[serde(default)]
    category: String,
    vault: Option<Vault>,
    updated_at: Option<String>,
    additional_information: Option<String>,
    #[serde(default)]
    urls: Vec<Url>,
    #[serde(default)]
    fields: Vec<Field>,
}

fn kind_of(category: &str) -> Option<PmKind> {
    match category {
        "SSH_KEY" => Some(PmKind::SshKey),
        "LOGIN" => Some(PmKind::Login),
        "SERVER" => Some(PmKind::Server),
        _ => None,
    }
}

/// The item's server address: its primary URL first, then a `url` field.
fn address(item: &Item) -> Option<(String, Option<u16>, Option<String>)> {
    let mut urls: Vec<&Url> = item.urls.iter().collect();
    urls.sort_by_key(|u| !u.primary);
    urls.iter()
        .filter_map(|u| u.href.as_deref())
        .chain(
            item.fields
                .iter()
                .filter(|f| f.id == "url" || f.label.eq_ignore_ascii_case("url"))
                .filter_map(|f| f.value.as_deref()),
        )
        // A login's address is a host only as ssh://; a server entry's bare host counts.
        .find_map(|a| ssh_address_of(a, item.category == "SERVER"))
}

pub fn parse_list(json: &str) -> Result<Vec<PmItem>, String> {
    let items: Vec<Item> = serde_json::from_str(json).map_err(|e| format!("op: {e}"))?;
    Ok(items
        .into_iter()
        .filter_map(|item| {
            let kind = kind_of(&item.category)?;
            let addr = address(&item);
            Some(PmItem {
                username: addr.as_ref().and_then(|a| a.2.clone()).or_else(|| {
                    item.additional_information
                        .clone()
                        .filter(|_| kind != PmKind::SshKey)
                }),
                host: addr.as_ref().map(|a| a.0.clone()),
                port: addr.as_ref().and_then(|a| a.1),
                id: item.id,
                title: item.title,
                kind,
                vault: item.vault.and_then(|v| v.name),
                updated: item.updated_at,
            })
        })
        .collect())
}

fn field(item: &Item, pred: impl Fn(&Field) -> bool) -> Option<&Field> {
    item.fields
        .iter()
        .find(|f| pred(f) && f.value.as_deref().is_some_and(|v| !v.is_empty()))
}

pub fn parse_item(json: &str) -> Result<PmSecret, String> {
    let item: Item = serde_json::from_str(json).map_err(|e| format!("op: {e}"))?;
    let value = |f: Option<&Field>| f.and_then(|f| f.value.clone());
    let private = field(&item, |f| f.id == "private_key" || f.kind == "SSHKEY").map(|f| {
        f.ssh_formats
            .as_ref()
            .and_then(|s| s.openssh.as_ref())
            .and_then(|o| o.value.clone())
            .or_else(|| f.value.clone())
            .unwrap_or_default()
    });
    let addr = address(&item);
    Ok(PmSecret {
        username: value(field(&item, |f| {
            f.purpose == "USERNAME" || f.id == "username"
        }))
        .or_else(|| addr.as_ref().and_then(|a| a.2.clone())),
        password: value(field(&item, |f| {
            f.purpose == "PASSWORD" || f.id == "password"
        })),
        private_key: private,
        public_key: value(field(&item, |f| f.id == "public_key")),
        totp: value(field(&item, |f| f.kind == "OTP")),
        host: addr.as_ref().map(|a| a.0.clone()),
        port: addr.and_then(|a| a.1),
    })
}

/// Background checks must never pop a Touch ID or Windows Hello prompt.
pub fn env_for(quiet: bool) -> Vec<(&'static str, &'static str)> {
    if quiet {
        vec![("OP_BIOMETRIC_UNLOCK_ENABLED", "false")]
    } else {
        Vec::new()
    }
}

/// A command that may unlock: with the 1Password app integration, `op whoami` alone
/// never asks, so a status the user asked for (import, Check now) tries this next.
pub fn unlock_probe(quiet: bool) -> Option<&'static [&'static str]> {
    (!quiet).then_some(&["vault", "list", "--format", "json"][..])
}

pub fn state_from_stderr(stderr: &str) -> PmState {
    let text = stderr.to_ascii_lowercase();
    if text.contains("not currently signed in") || text.contains("no account") {
        PmState::SignedOut
    } else {
        PmState::Locked
    }
}

pub async fn status(quiet: bool) -> PmState {
    let env = env_for(quiet);
    let whoami = match run("op", &["whoami", "--format", "json"], &env, TIMEOUT).await {
        Ok(out) if out.code == Some(0) => return PmState::Unlocked,
        Ok(out) => out.stderr,
        Err(e) if e == MISSING => return PmState::Missing,
        Err(_) => return PmState::Locked,
    };
    let Some(probe) = unlock_probe(quiet) else {
        return state_from_stderr(&whoami);
    };
    match run("op", probe, &env, TIMEOUT).await {
        Ok(out) if out.code == Some(0) => PmState::Unlocked,
        Ok(out) => state_from_stderr(&out.stderr),
        Err(_) => state_from_stderr(&whoami),
    }
}

async fn op_json(args: &[&str], quiet: bool) -> Result<String, String> {
    let out = run("op", args, &env_for(quiet), TIMEOUT).await?;
    if out.code == Some(0) {
        Ok(out.stdout)
    } else {
        Err(out
            .stderr
            .lines()
            .last()
            .unwrap_or("op failed")
            .trim()
            .to_string())
    }
}

pub async fn list(quiet: bool) -> Result<Vec<PmItem>, String> {
    let json = op_json(
        &[
            "item",
            "list",
            "--categories",
            "SSH Key,Login,Server",
            "--format",
            "json",
        ],
        quiet,
    )
    .await?;
    parse_list(&json)
}

pub async fn read(id: &str, quiet: bool) -> Result<PmSecret, String> {
    let json = op_json(&["item", "get", id, "--format", "json", "--reveal"], quiet).await?;
    parse_item(&json)
}

#[cfg(test)]
mod tests {
    use super::*;

    const LIST: &str = r#"[
      {"id":"k1","title":"Deploy key","category":"SSH_KEY","vault":{"id":"v1","name":"Private"},"updated_at":"2026-11-30T10:00:00Z"},
      {"id":"l1","title":"db01","category":"LOGIN","vault":{"id":"v1","name":"Private"},"updated_at":"2026-11-30T10:00:00Z",
       "additional_information":"root","urls":[{"primary":true,"href":"ssh://admin@db01.example.com:2222"}]},
      {"id":"l2","title":"Shop","category":"LOGIN","vault":{"id":"v1","name":"Private"},"urls":[{"href":"https://shop.example.com"}]},
      {"id":"s1","title":"NAS","category":"SERVER","vault":{"id":"v2","name":"Home"}},
      {"id":"n1","title":"Note","category":"SECURE_NOTE","vault":{"id":"v1","name":"Private"}}
    ]"#;

    const KEY: &str = r#"{"id":"k1","title":"Deploy key","category":"SSH_KEY","fields":[
      {"id":"private_key","type":"SSHKEY","label":"private key","value":"-----BEGIN PRIVATE KEY-----\nPKCS8\n-----END PRIVATE KEY-----\n",
       "ssh_formats":{"openssh":{"value":"-----BEGIN OPENSSH PRIVATE KEY-----\nOPENSSH\n-----END OPENSSH PRIVATE KEY-----\n"}}},
      {"id":"public_key","type":"STRING","label":"public key","value":"ssh-ed25519 AAAA deploy"}
    ]}"#;

    const LOGIN: &str = r#"{"id":"l1","title":"db01","category":"LOGIN","fields":[
      {"id":"username","type":"STRING","purpose":"USERNAME","label":"username","value":"admin"},
      {"id":"password","type":"CONCEALED","purpose":"PASSWORD","label":"password","value":"s3cret"},
      {"id":"x1","type":"OTP","label":"one-time password","value":"otpauth://totp/db01?secret=JBSWY3DPEHPK3PXP","totp":"123456"}
    ],"urls":[{"primary":true,"href":"ssh://admin@db01.example.com:2222"}]}"#;

    const SERVER: &str = r#"{"id":"s1","title":"NAS","category":"SERVER","fields":[
      {"id":"url","type":"STRING","label":"URL","value":"nas.local"},
      {"id":"username","type":"STRING","label":"username","value":"root"},
      {"id":"password","type":"CONCEALED","label":"password","value":"pw"}
    ]}"#;

    #[test]
    fn lists_keys_logins_and_servers() {
        let items = parse_list(LIST).unwrap();
        let summary: Vec<(&str, PmKind)> = items.iter().map(|i| (i.id.as_str(), i.kind)).collect();
        assert_eq!(
            summary,
            vec![
                ("k1", PmKind::SshKey),
                ("l1", PmKind::Login),
                ("l2", PmKind::Login),
                ("s1", PmKind::Server)
            ]
        );
        let db = &items[1];
        assert_eq!(db.host.as_deref(), Some("db01.example.com"));
        assert_eq!(db.port, Some(2222));
        assert_eq!(db.username.as_deref(), Some("admin"));
        assert_eq!(db.vault.as_deref(), Some("Private"));
        assert_eq!(items[2].host, None, "a website is not a host");
    }

    #[test]
    fn reads_an_ssh_key_in_openssh_format() {
        let s = parse_item(KEY).unwrap();
        assert!(s.private_key.unwrap().contains("OPENSSH PRIVATE KEY"));
        assert_eq!(s.public_key.as_deref(), Some("ssh-ed25519 AAAA deploy"));
    }

    #[test]
    fn reads_login_username_password_and_totp() {
        let s = parse_item(LOGIN).unwrap();
        assert_eq!(s.username.as_deref(), Some("admin"));
        assert_eq!(s.password.as_deref(), Some("s3cret"));
        assert_eq!(
            s.totp.as_deref(),
            Some("otpauth://totp/db01?secret=JBSWY3DPEHPK3PXP")
        );
        assert_eq!(s.host.as_deref(), Some("db01.example.com"));
        assert_eq!(s.port, Some(2222));
    }

    #[test]
    fn reads_a_server_address_from_its_url_field() {
        let s = parse_item(SERVER).unwrap();
        assert_eq!((s.host.as_deref(), s.port), (Some("nas.local"), None));
        assert_eq!(s.username.as_deref(), Some("root"));
    }

    #[test]
    fn a_foreground_status_probes_with_a_command_that_may_unlock() {
        assert_eq!(
            unlock_probe(false),
            Some(&["vault", "list", "--format", "json"][..])
        );
        assert_eq!(
            unlock_probe(true),
            None,
            "a quiet check never tries to unlock"
        );
        assert_eq!(
            state_from_stderr("[ERROR] No accounts configured for use with 1Password CLI."),
            PmState::SignedOut
        );
        assert_eq!(
            state_from_stderr("You are not currently signed in."),
            PmState::SignedOut
        );
        assert_eq!(
            state_from_stderr("authorization prompt dismissed"),
            PmState::Locked
        );
    }

    #[test]
    fn quiet_calls_disable_biometric_unlock() {
        assert!(env_for(true).contains(&("OP_BIOMETRIC_UNLOCK_ENABLED", "false")));
        assert!(env_for(false).is_empty());
    }
}
