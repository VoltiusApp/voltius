//! Proton Pass through `pass-cli`. The CLI keeps its own login (`pass-cli login`);
//! Voltius lists the vaults, then each vault's items, and reads the one being imported.

use super::runner::{run, MISSING};
use super::{ssh_address_of, PmItem, PmKind, PmSecret, PmState};
use serde::Deserialize;
use std::time::Duration;

const TIMEOUT: Duration = Duration::from_secs(60);

#[derive(Deserialize)]
struct Vault {
    name: String,
    share_id: String,
}

#[derive(Deserialize)]
struct Vaults {
    #[serde(default)]
    vaults: Vec<Vault>,
}

#[derive(Deserialize, Default)]
struct SshKey {
    private_key: Option<String>,
    public_key: Option<String>,
}

#[derive(Deserialize, Default)]
struct Login {
    email: Option<String>,
    username: Option<String>,
    password: Option<String>,
    #[serde(default)]
    urls: Option<Vec<String>>,
    totp_uri: Option<String>,
}

#[derive(Deserialize)]
enum Body {
    SshKey(SshKey),
    Login(Login),
    #[serde(other)]
    Other,
}

#[derive(Deserialize)]
struct Content {
    #[serde(default)]
    title: String,
    content: Option<serde_json::Value>,
}

#[derive(Deserialize)]
struct Item {
    id: String,
    share_id: String,
    #[serde(default)]
    state: String,
    modify_time: Option<String>,
    content: Option<Content>,
    /// Only in a list without `--show-secrets`, which has no `content`.
    title: Option<String>,
    item_type: Option<String>,
}

#[derive(Deserialize)]
struct Items {
    /// Read one by one, so an item of unexpected shape is skipped instead of failing the list.
    #[serde(default)]
    items: Vec<serde_json::Value>,
}

#[derive(Deserialize)]
struct View {
    item: Item,
}

/// Item ids are unique per vault: Voltius keeps both as `share::item`.
pub fn split_id(id: &str) -> Option<(&str, &str)> {
    let (share, item) = id.split_once("::")?;
    (!share.is_empty() && !item.is_empty()).then_some((share, item))
}

fn non_empty(v: Option<String>) -> Option<String> {
    v.filter(|s| !s.trim().is_empty())
}

fn body(item: &Item) -> Option<Body> {
    let value = item.content.as_ref()?.content.clone()?;
    serde_json::from_value::<Body>(value).ok()
}

fn entry(item: Item, vault: &str) -> Option<(PmItem, PmSecret)> {
    if !item.state.eq_ignore_ascii_case("active") {
        return None;
    }
    // A list without content names the type only; its entries are read when imported.
    let body = match (body(&item), item.item_type.as_deref()) {
        (Some(body), _) => body,
        (None, Some("ssh-key")) if item.content.is_none() => Body::SshKey(SshKey::default()),
        (None, Some("login")) if item.content.is_none() => Body::Login(Login::default()),
        _ => return None,
    };
    let (kind, secret) = match body {
        Body::SshKey(k) => (
            PmKind::SshKey,
            PmSecret {
                private_key: non_empty(k.private_key),
                public_key: non_empty(k.public_key),
                ..Default::default()
            },
        ),
        Body::Login(l) => {
            let addr = l
                .urls
                .iter()
                .flatten()
                .find_map(|u| ssh_address_of(u, false));
            let username = non_empty(l.username)
                .or_else(|| addr.as_ref().and_then(|a| a.2.clone()))
                .or_else(|| non_empty(l.email));
            (
                PmKind::Login,
                PmSecret {
                    username,
                    password: non_empty(l.password),
                    totp: non_empty(l.totp_uri),
                    host: addr.as_ref().map(|a| a.0.clone()),
                    port: addr.and_then(|a| a.1),
                    ..Default::default()
                },
            )
        }
        Body::Other => return None,
    };
    let item_out = PmItem {
        id: format!("{}::{}", item.share_id, item.id),
        title: item
            .content
            .map(|c| c.title)
            .or(item.title)
            .unwrap_or_default(),
        kind,
        vault: Some(vault.to_string()),
        updated: item.modify_time,
        host: secret.host.clone(),
        port: secret.port,
        username: secret.username.clone().filter(|_| kind != PmKind::SshKey),
    };
    Some((item_out, secret))
}

pub fn parse_vaults(json: &str) -> Result<Vec<(String, String)>, String> {
    let v: Vaults = serde_json::from_str(json).map_err(|e| format!("pass-cli: {e}"))?;
    Ok(v.vaults.into_iter().map(|v| (v.share_id, v.name)).collect())
}

/// One vault's keys and logins, each with its content (kept in Rust; lists send only `PmItem`).
pub fn parse_items(json: &str, vault: &str) -> Result<Vec<(PmItem, PmSecret)>, String> {
    let items: Items = serde_json::from_str(json).map_err(|e| format!("pass-cli: {e}"))?;
    Ok(items
        .items
        .into_iter()
        .filter_map(|v| serde_json::from_value::<Item>(v).ok())
        .filter_map(|i| entry(i, vault))
        .collect())
}

pub fn parse_view(json: &str) -> Result<PmSecret, String> {
    let view: View = serde_json::from_str(json).map_err(|e| format!("pass-cli: {e}"))?;
    entry(view.item, "")
        .map(|(_, s)| s)
        .ok_or_else(|| "This Proton Pass item is not an active SSH key or login.".to_string())
}

async fn pass(args: &[&str]) -> Result<String, String> {
    run("pass-cli", args, &[], TIMEOUT)
        .await?
        .into_result("pass-cli failed")
}

/// Sessions that may not show secrets (agent sessions) refuse `--show-secrets` with this.
pub fn secrets_refused(err: &str) -> bool {
    err.to_ascii_lowercase().contains("not allowed")
}

/// A failed `pass-cli info`: a session lock (`pass-cli session unlock`) or no login.
/// Anything else (offline, a server error) counts as locked: try again later.
pub fn state_from_failure(stderr: &str) -> PmState {
    let s = stderr.to_ascii_lowercase();
    if s.contains("lock") {
        PmState::Locked
    } else if s.contains("log in") || s.contains("login") || s.contains("logged") {
        PmState::SignedOut
    } else {
        PmState::Locked
    }
}

/// The vaults that could be read; an error only if none could.
pub fn merge_vaults(results: Vec<Result<Vec<PmItem>, String>>) -> Result<Vec<PmItem>, String> {
    let mut out = Vec::new();
    let mut first_err = None;
    let mut any_ok = false;
    for r in results {
        match r {
            Ok(items) => {
                any_ok = true;
                out.extend(items);
            }
            Err(e) => {
                first_err.get_or_insert(e);
            }
        }
    }
    match first_err {
        Some(e) if !any_ok => Err(e),
        _ => Ok(out),
    }
}

/// `pass-cli` keeps its own session and never prompts: quiet or not makes no difference.
pub async fn status() -> PmState {
    match run("pass-cli", &["info", "--output", "json"], &[], TIMEOUT).await {
        Ok(out) if out.code == Some(0) => PmState::Unlocked,
        Ok(out) => state_from_failure(&out.stderr),
        Err(e) if e == MISSING => PmState::Missing,
        Err(_) => PmState::Locked,
    }
}

async fn list_vault(share: &str, name: &str, with_content: bool) -> Result<Vec<PmItem>, String> {
    let base = [
        "item",
        "list",
        "--share-id",
        share,
        "--filter-state",
        "active",
        "--output",
        "json",
    ];
    // Content tells logins apart by their ssh:// address; a refusing session lists titles only.
    let json = if with_content {
        match pass(&[&base[..], &["--show-secrets"]].concat()).await {
            Err(e) if secrets_refused(&e) => pass(&base).await?,
            other => other?,
        }
    } else {
        pass(&base).await?
    };
    Ok(parse_items(&json, name)?
        .into_iter()
        .map(|(item, _)| item)
        .collect())
}

/// `quiet`: a background check needs the ids only, so nothing is decrypted.
pub async fn list(quiet: bool) -> Result<Vec<PmItem>, String> {
    let mut results = Vec::new();
    for (share, name) in parse_vaults(&pass(&["vault", "list", "--output", "json"]).await?)? {
        results.push(list_vault(&share, &name, !quiet).await);
    }
    merge_vaults(results)
}

pub async fn read(id: &str) -> Result<PmSecret, String> {
    let (share, item) = split_id(id).ok_or("Unknown Proton Pass item.")?;
    parse_view(
        &pass(&[
            "item",
            "view",
            "--share-id",
            share,
            "--item-id",
            item,
            "--output",
            "json",
        ])
        .await?,
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    const VAULTS: &str = r#"{"vaults":[{"name":"SSH Keys","vault_id":"v1","share_id":"s1"},{"name":"Personal","vault_id":"v2","share_id":"s2"}]}"#;

    const ITEMS: &str = r#"{"items":[
      {"id":"k1","share_id":"s1","vault_id":"v1","state":"Active","modify_time":"2026-11-30T10:00:00Z",
       "content":{"title":"Deploy","content":{"SshKey":{"private_key":"-----BEGIN OPENSSH PRIVATE KEY-----\nX\n-----END OPENSSH PRIVATE KEY-----\n","public_key":"ssh-ed25519 AAAA deploy","sections":[]}}}},
      {"id":"l1","share_id":"s1","vault_id":"v1","state":"Active","modify_time":"2026-11-30T10:00:00Z",
       "content":{"title":"db01","content":{"Login":{"email":"","username":"admin","password":"s3cret","urls":["ssh://db01.example.com:2222"],"totp_uri":"otpauth://totp/x?secret=JBSWY3DPEHPK3PXP"}}}},
      {"id":"l2","share_id":"s1","vault_id":"v1","state":"Active",
       "content":{"title":"Shop","content":{"Login":{"email":"me@example.com","username":"","password":"pw","urls":["https://shop.example.com"],"totp_uri":""}}}},
      {"id":"t1","share_id":"s1","vault_id":"v1","state":"Trashed",
       "content":{"title":"Old","content":{"SshKey":{"private_key":"x","public_key":"y"}}}},
      {"id":"n1","share_id":"s1","vault_id":"v1","state":"Active","content":{"title":"Note","content":{"Note":null}}}
    ],"folders":[]}"#;

    #[test]
    fn lists_active_keys_and_logins_without_secrets() {
        let vaults = parse_vaults(VAULTS).unwrap();
        assert_eq!(
            vaults,
            vec![
                ("s1".to_string(), "SSH Keys".to_string()),
                ("s2".to_string(), "Personal".to_string())
            ]
        );
        let items = parse_items(ITEMS, "SSH Keys").unwrap();
        let summary: Vec<(String, PmKind)> =
            items.iter().map(|(i, _)| (i.id.clone(), i.kind)).collect();
        assert_eq!(
            summary,
            vec![
                ("s1::k1".to_string(), PmKind::SshKey),
                ("s1::l1".to_string(), PmKind::Login),
                ("s1::l2".to_string(), PmKind::Login)
            ]
        );
        let db = &items[1].0;
        assert_eq!(
            (db.host.as_deref(), db.port),
            (Some("db01.example.com"), Some(2222))
        );
        assert_eq!(db.username.as_deref(), Some("admin"));
        assert_eq!(db.vault.as_deref(), Some("SSH Keys"));
        assert_eq!(items[2].0.host, None);
        assert_eq!(
            items[2].0.username.as_deref(),
            Some("me@example.com"),
            "no username: the email signs in"
        );
        let listed =
            serde_json::to_string(&items.iter().map(|(i, _)| i).collect::<Vec<_>>()).unwrap();
        assert!(!listed.contains("s3cret") && !listed.contains("PRIVATE KEY"));
    }

    #[test]
    fn reads_key_and_login_content() {
        let items = parse_items(ITEMS, "SSH Keys").unwrap();
        let key = &items[0].1;
        assert!(key
            .private_key
            .as_deref()
            .unwrap()
            .contains("OPENSSH PRIVATE KEY"));
        assert_eq!(key.public_key.as_deref(), Some("ssh-ed25519 AAAA deploy"));
        let login = &items[1].1;
        assert_eq!(login.password.as_deref(), Some("s3cret"));
        assert_eq!(
            login.totp.as_deref(),
            Some("otpauth://totp/x?secret=JBSWY3DPEHPK3PXP")
        );
        assert_eq!(items[2].1.totp, None, "an empty TOTP is none");
    }

    #[test]
    fn reads_a_single_viewed_item() {
        let one = r#"{"item":{"id":"k1","share_id":"s1","vault_id":"v1","state":"Active","content":{"title":"Deploy","content":{"SshKey":{"private_key":"PRIV","public_key":"PUB"}}}},"attachments":[]}"#;
        let s = parse_view(one).unwrap();
        assert_eq!(
            (s.private_key.as_deref(), s.public_key.as_deref()),
            (Some("PRIV"), Some("PUB"))
        );
    }

    #[test]
    fn an_item_of_unexpected_shape_is_skipped_not_fatal() {
        let json = r#"{"items":[
          {"id":"bad","share_id":"s1","state":5,"content":{"title":"x","content":{"SshKey":{}}}},
          {"id":"k1","share_id":"s1","state":"Active","content":{"title":"Deploy","content":{"SshKey":{"private_key":"P","public_key":"Q"}}}}
        ]}"#;
        let items = parse_items(json, "V").unwrap();
        assert_eq!(items.len(), 1);
        assert_eq!(items[0].0.id, "s1::k1");
    }

    #[test]
    fn a_list_without_content_still_names_keys_and_logins() {
        // What pass-cli returns without --show-secrets (not allowed with agent sessions).
        let json = r#"{"items":[
          {"id":"k1","share_id":"s1","state":"Active","title":"Deploy","item_type":"ssh-key","modify_time":"t"},
          {"id":"l1","share_id":"s1","state":"Active","title":"db01","item_type":"login"},
          {"id":"n1","share_id":"s1","state":"Active","title":"Note","item_type":"note"},
          {"id":"t1","share_id":"s1","state":"Trashed","title":"Old","item_type":"ssh-key"}
        ]}"#;
        let items = parse_items(json, "V").unwrap();
        let summary: Vec<(&str, &str, PmKind)> = items
            .iter()
            .map(|(i, _)| (i.id.as_str(), i.title.as_str(), i.kind))
            .collect();
        assert_eq!(
            summary,
            vec![
                ("s1::k1", "Deploy", PmKind::SshKey),
                ("s1::l1", "db01", PmKind::Login)
            ]
        );
    }

    #[test]
    fn only_a_refused_show_secrets_falls_back() {
        assert!(secrets_refused(
            "--show-secrets is not allowed for agent sessions"
        ));
        assert!(!secrets_refused("pass-cli did not answer within 60 s"));
        assert!(!secrets_refused("Session locked"));
    }

    #[test]
    fn a_failed_status_tells_locked_from_signed_out() {
        assert_eq!(
            state_from_failure("Error: session is locked, run pass-cli session unlock"),
            PmState::Locked
        );
        assert_eq!(
            state_from_failure("Error: not logged in. Please run pass-cli login"),
            PmState::SignedOut
        );
        assert_eq!(
            state_from_failure("Error: could not reach the server"),
            PmState::Locked
        );
    }

    #[test]
    fn one_failing_vault_does_not_hide_the_others() {
        let ok = |id: &str| -> Result<Vec<PmItem>, String> {
            Ok(parse_items(ITEMS, "V")
                .unwrap()
                .into_iter()
                .map(|(i, _)| i)
                .filter(|i| i.id.ends_with(id))
                .collect())
        };
        let merged = merge_vaults(vec![Err("vault gone".into()), ok("k1")]).unwrap();
        assert_eq!(merged.len(), 1);
        assert_eq!(
            merge_vaults(vec![Err("a".into()), Err("b".into())]).unwrap_err(),
            "a"
        );
        assert!(merge_vaults(vec![]).unwrap().is_empty());
    }

    #[test]
    fn item_ids_carry_their_vault() {
        assert_eq!(split_id("s1::k1"), Some(("s1", "k1")));
        assert_eq!(split_id("k1"), None);
        assert_eq!(split_id("::k1"), None);
    }
}
