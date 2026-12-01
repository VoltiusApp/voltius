//! Bitwarden through `bw`. Login stays with `bw`; Voltius unlocks with the
//! master password the user types in a dialog and keeps the session in memory.

use super::runner::{run, MISSING};
use super::{ssh_address_of, PmItem, PmKind, PmSecret, PmState};
use serde::Deserialize;
use std::sync::Mutex;
use std::time::Duration;
use zeroize::{Zeroize, Zeroizing};

const TIMEOUT: Duration = Duration::from_secs(60);
/// The variable `bw unlock --passwordenv` reads; set only for that child process.
pub const PASSWORD_ENV: &str = "VOLTIUS_BW_PASSWORD";
const NO_PROMPT: &str = "--nointeraction";

/// The unlocked session, in memory until the app locks, signs out, switches account or ends.
#[derive(Default)]
pub struct BwSession(Mutex<Option<Zeroizing<String>>>);

impl BwSession {
    fn get(&self) -> Option<Zeroizing<String>> {
        self.0.lock().unwrap_or_else(|e| e.into_inner()).clone()
    }

    fn set(&self, key: Option<Zeroizing<String>>) {
        *self.0.lock().unwrap_or_else(|e| e.into_inner()) = key;
    }

    pub fn forget(&self) {
        self.set(None);
    }
}

/// Where the vault locks or the account changes: the session must not outlive it.
pub fn forget_session(app: &tauri::AppHandle) {
    use tauri::Manager;
    if let Some(session) = app.try_state::<BwSession>() {
        session.forget();
    }
}

#[derive(Deserialize)]
struct Status {
    status: String,
}

#[derive(Deserialize)]
struct Uri {
    uri: Option<String>,
}

#[derive(Deserialize)]
struct Login {
    username: Option<String>,
    password: Option<String>,
    totp: Option<String>,
    #[serde(default)]
    uris: Option<Vec<Uri>>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct SshKey {
    private_key: Option<String>,
    public_key: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Item {
    id: String,
    #[serde(default)]
    name: String,
    #[serde(rename = "type")]
    kind: u8,
    revision_date: Option<String>,
    login: Option<Login>,
    ssh_key: Option<SshKey>,
}

pub fn parse_status(json: &str) -> PmState {
    match serde_json::from_str::<Status>(json).map(|s| s.status) {
        Ok(s) if s == "unlocked" => PmState::Unlocked,
        Ok(s) if s == "unauthenticated" => PmState::SignedOut,
        _ => PmState::Locked,
    }
}

fn kind_of(item: &Item) -> Option<PmKind> {
    match item.kind {
        5 => Some(PmKind::SshKey),
        1 => Some(PmKind::Login),
        _ => None,
    }
}

fn address(login: Option<&Login>) -> Option<(String, Option<u16>, Option<String>)> {
    // Bitwarden has no server type: a login is a host only through an ssh:// address.
    login?
        .uris
        .iter()
        .flatten()
        .filter_map(|u| u.uri.as_deref())
        .find_map(|u| ssh_address_of(u, false))
}

pub fn parse_list(json: &str) -> Result<Vec<PmItem>, String> {
    let items: Vec<Item> = serde_json::from_str(json).map_err(|e| format!("bw: {e}"))?;
    Ok(items
        .into_iter()
        .filter_map(|item| {
            let kind = kind_of(&item)?;
            let addr = address(item.login.as_ref());
            Some(PmItem {
                username: item
                    .login
                    .as_ref()
                    .and_then(|l| l.username.clone())
                    .or_else(|| addr.as_ref().and_then(|a| a.2.clone())),
                host: addr.as_ref().map(|a| a.0.clone()),
                port: addr.and_then(|a| a.1),
                id: item.id,
                title: item.name,
                kind,
                vault: None,
                updated: item.revision_date,
            })
        })
        .collect())
}

pub fn parse_item(json: &str) -> Result<PmSecret, String> {
    let item: Item = serde_json::from_str(json).map_err(|e| format!("bw: {e}"))?;
    let addr = address(item.login.as_ref());
    let login = item.login.as_ref();
    let key = item.ssh_key.as_ref();
    Ok(PmSecret {
        username: login
            .and_then(|l| l.username.clone())
            .or_else(|| addr.as_ref().and_then(|a| a.2.clone())),
        password: login.and_then(|l| l.password.clone()),
        private_key: key.and_then(|k| k.private_key.clone()),
        public_key: key.and_then(|k| k.public_key.clone()),
        totp: login.and_then(|l| l.totp.clone()),
        host: addr.as_ref().map(|a| a.0.clone()),
        port: addr.and_then(|a| a.1),
    })
}

/// Arguments and environment for `bw unlock`: the password only in the child's environment.
pub fn unlock_call(password: &str) -> (Vec<&'static str>, Vec<(&'static str, &str)>) {
    (
        vec!["unlock", "--raw", "--passwordenv", PASSWORD_ENV, NO_PROMPT],
        vec![(PASSWORD_ENV, password)],
    )
}

/// Every call carries `--nointeraction`: `bw` must never wait for input nobody can give.
fn call_args<'a>(args: &[&'a str]) -> Vec<&'a str> {
    args.iter().copied().chain([NO_PROMPT]).collect()
}

async fn bw(args: &[&str], session: Option<&str>) -> Result<String, String> {
    let env: Vec<(&str, &str)> = session.map(|s| vec![("BW_SESSION", s)]).unwrap_or_default();
    run("bw", &call_args(args), &env, TIMEOUT)
        .await?
        .into_result("bw failed")
}

/// Unlocked only with a session this app holds; `bw` itself may report more.
pub async fn status(session: &BwSession) -> PmState {
    let held = session.get();
    match bw(&["status"], held.as_deref().map(String::as_str)).await {
        Ok(json) => match parse_status(&json) {
            PmState::Unlocked if held.is_none() => PmState::Locked,
            state => state,
        },
        Err(e) if e == MISSING => PmState::Missing,
        Err(_) => PmState::Locked,
    }
}

pub async fn unlock(session: &BwSession, password: &str) -> Result<PmState, String> {
    let (args, env) = unlock_call(password);
    let mut out = run("bw", &args, &env, TIMEOUT).await?;
    let key = Zeroizing::new(out.stdout.trim().to_string());
    out.stdout.zeroize();
    if out.code != Some(0) || key.is_empty() {
        return Err(out.error("bw unlock failed"));
    }
    session.set(Some(key));
    Ok(PmState::Unlocked)
}

fn held(session: &BwSession) -> Result<Zeroizing<String>, String> {
    session.get().ok_or_else(|| "locked".to_string())
}

pub async fn list(session: &BwSession) -> Result<Vec<PmItem>, String> {
    let key = held(session)?;
    // Pulls the vault's latest state first; listing alone shows bw's local cache.
    let _ = bw(&["sync"], Some(key.as_str())).await;
    parse_list(&bw(&["list", "items"], Some(key.as_str())).await?)
}

pub async fn read(session: &BwSession, id: &str) -> Result<PmSecret, String> {
    let key = held(session)?;
    parse_item(&bw(&["get", "item", id], Some(key.as_str())).await?)
}

#[cfg(test)]
mod tests {
    use super::*;

    const LIST: &str = r#"[
      {"object":"item","id":"k1","type":5,"name":"Deploy key","revisionDate":"2026-11-30T10:00:00Z",
       "sshKey":{"privateKey":"-----BEGIN OPENSSH PRIVATE KEY-----\nX\n-----END OPENSSH PRIVATE KEY-----\n","publicKey":"ssh-ed25519 AAAA deploy","keyFingerprint":"SHA256:x"}},
      {"object":"item","id":"l1","type":1,"name":"db01","revisionDate":"2026-11-30T10:00:00Z",
       "login":{"username":"admin","password":"s3cret","totp":"JBSWY3DPEHPK3PXP","uris":[{"uri":"ssh://db01.example.com:2222"}]}},
      {"object":"item","id":"l2","type":1,"name":"Shop","login":{"username":"me","password":"pw","uris":[{"uri":"https://shop.example.com"}]}},
      {"object":"item","id":"n1","type":2,"name":"Note"}
    ]"#;

    #[test]
    fn a_login_with_null_uris_or_a_bare_web_address_is_no_host() {
        let json = r#"[
          {"id":"a","type":1,"name":"A","login":{"username":"u","uris":null}},
          {"id":"b","type":1,"name":"B","login":{"username":"u","uris":[{"uri":"github.com"}]}}
        ]"#;
        let items = parse_list(json).unwrap();
        assert_eq!(items.len(), 2);
        assert!(items.iter().all(|i| i.host.is_none()));
    }

    #[test]
    fn status_maps_the_three_states() {
        assert_eq!(
            parse_status(r#"{"status":"unauthenticated"}"#),
            PmState::SignedOut
        );
        assert_eq!(parse_status(r#"{"status":"locked"}"#), PmState::Locked);
        assert_eq!(parse_status(r#"{"status":"unlocked"}"#), PmState::Unlocked);
        assert_eq!(parse_status("garbage"), PmState::Locked);
    }

    #[test]
    fn lists_ssh_keys_and_logins_without_secrets() {
        let items = parse_list(LIST).unwrap();
        let summary: Vec<(&str, PmKind)> = items.iter().map(|i| (i.id.as_str(), i.kind)).collect();
        assert_eq!(
            summary,
            vec![
                ("k1", PmKind::SshKey),
                ("l1", PmKind::Login),
                ("l2", PmKind::Login)
            ]
        );
        assert_eq!(items[1].host.as_deref(), Some("db01.example.com"));
        assert_eq!(items[1].port, Some(2222));
        assert_eq!(items[1].username.as_deref(), Some("admin"));
        assert_eq!(items[2].host, None);
        let json = serde_json::to_string(&items).unwrap();
        assert!(
            !json.contains("s3cret") && !json.contains("PRIVATE KEY"),
            "{json}"
        );
    }

    #[test]
    fn reads_key_and_login() {
        let items: Vec<serde_json::Value> = serde_json::from_str(LIST).unwrap();
        let key = parse_item(&items[0].to_string()).unwrap();
        assert!(key.private_key.unwrap().contains("OPENSSH PRIVATE KEY"));
        assert_eq!(key.public_key.as_deref(), Some("ssh-ed25519 AAAA deploy"));
        let login = parse_item(&items[1].to_string()).unwrap();
        assert_eq!(login.username.as_deref(), Some("admin"));
        assert_eq!(login.password.as_deref(), Some("s3cret"));
        assert_eq!(login.totp.as_deref(), Some("JBSWY3DPEHPK3PXP"));
        assert_eq!(
            (login.host.as_deref(), login.port),
            (Some("db01.example.com"), Some(2222))
        );
    }

    #[test]
    fn unlock_never_puts_the_password_in_arguments() {
        let (args, env) = unlock_call("hunter2");
        assert!(!args.iter().any(|a| a.contains("hunter2")), "{args:?}");
        assert_eq!(env, vec![(PASSWORD_ENV, "hunter2")]);
        assert!(args
            .windows(2)
            .any(|w| w == ["--passwordenv", PASSWORD_ENV]));
        assert!(args.contains(&NO_PROMPT));
    }

    #[test]
    fn every_call_refuses_to_prompt() {
        assert_eq!(
            call_args(&["list", "items"]),
            vec!["list", "items", NO_PROMPT]
        );
    }

    #[test]
    fn forget_drops_the_session() {
        let session = BwSession::default();
        session.set(Some(Zeroizing::new("key".into())));
        assert!(held(&session).is_ok());
        session.forget();
        assert_eq!(held(&session).unwrap_err(), "locked");
    }
}
