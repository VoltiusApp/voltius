//! The SSH agent on this device: signs a login instead of a private key, and is
//! what agent forwarding hands to a server.
//!
//! A host that signs in this way carries [`MATERIAL`] where its private key would
//! be, optionally followed by the public key to use, so it reaches every kind of
//! connection a key does.

use crate::error::{AppError, ErrorCode};
use crate::ssh::auth_prompt::{AuthAsk, AGENT_PATIENCE};
use crate::storage::device;
use russh::client::{self, AuthResult};
use russh::keys::agent::{client::AgentClient, AgentIdentity};
use russh::keys::{HashAlg, PublicKey};
use russh::MethodKind;
use std::path::{Path, PathBuf};
use std::time::Duration;
use tokio::io::{AsyncRead, AsyncWrite};

/// Written by `agentKeyMaterial` in src/services/credentialLogic.ts.
const MATERIAL: &str = "voltius-ssh-agent";
/// OpenSSH disconnects after six failed tries, and a password may still follow.
const MAX_KEYS: usize = 5;
const PATH_FILE: &str = "ssh_agent.json";
/// For the settings and the host form, which show no wait and offer no cancel.
const LISTING_TIMEOUT: Duration = Duration::from_secs(30);

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Choice<'a> {
    /// The public key's base64 part; `None` offers what the agent holds, in its order.
    key: Option<&'a str>,
}

impl<'a> Choice<'a> {
    pub fn parse(material: &'a str) -> Option<Self> {
        let mut lines = material.trim().lines();
        (lines.next()?.trim() == MATERIAL).then(|| Self {
            // A key that can't be read must match nothing, not everything.
            key: lines
                .next()
                .map(|line| line.split_whitespace().nth(1).unwrap_or("")),
        })
    }
}

/// A certificate counts as the key it certifies.
fn public_key(identity: &AgentIdentity) -> PublicKey {
    match identity {
        AgentIdentity::PublicKey { key, .. } => key.clone(),
        AgentIdentity::Certificate { certificate, .. } => certificate.public_key().clone().into(),
    }
}

/// `algorithm base64`, without a comment.
fn openssh(key: &PublicKey) -> String {
    let line = key.to_openssh().unwrap_or_default();
    line.split_whitespace()
        .take(2)
        .collect::<Vec<_>>()
        .join(" ")
}

// ─── Reaching the agent ──────────────────────────────────────────────────────

#[cfg(not(test))]
fn saved_path() -> String {
    device::read(&device::path(PATH_FILE))
}

/// Tests must never reach the developer's own agent.
#[cfg(test)]
fn saved_path() -> String {
    if cfg!(windows) {
        r"\\.\pipe\voltius-no-such-agent".into()
    } else {
        "/nonexistent/voltius-agent.sock".into()
    }
}

/// Only a socket or pipe on this machine: a remote pipe would be handed the
/// user's Windows sign-in, and Windows resolves `\\.\pipe\..\UNC\server\…` to one.
fn check_path(path: &str) -> Result<(), String> {
    #[cfg(windows)]
    let valid = path
        .get(..9)
        .is_some_and(|start| start.eq_ignore_ascii_case(r"\\.\pipe\"))
        && path.len() > 9
        && !path[9..].contains(['\\', '/']);
    #[cfg(not(windows))]
    let valid = path.starts_with('/') || path.starts_with("~/");
    if valid && !path.contains(char::is_control) {
        Ok(())
    } else {
        Err(path.to_string())
    }
}

/// Where a set path leads, with `~/` resolved; `None` means the system's own agent.
fn socket(path: &str) -> std::io::Result<Option<PathBuf>> {
    if path.is_empty() {
        return Ok(None);
    }
    check_path(path).map_err(|path| {
        let error = format!("{path} is not a local socket or pipe");
        std::io::Error::new(std::io::ErrorKind::InvalidInput, error)
    })?;
    Ok(Some(match path.strip_prefix("~/") {
        Some(rest) => dirs::home_dir()
            .ok_or(std::io::ErrorKind::NotFound)?
            .join(rest),
        None => PathBuf::from(path),
    }))
}

#[cfg(unix)]
pub type Stream = tokio::net::UnixStream;
#[cfg(windows)]
pub type Stream = tokio::net::windows::named_pipe::NamedPipeClient;

#[cfg(unix)]
async fn open(socket: Option<PathBuf>) -> std::io::Result<Stream> {
    let path = match socket {
        Some(path) => path,
        None => std::env::var_os("SSH_AUTH_SOCK")
            .ok_or_else(|| {
                std::io::Error::new(std::io::ErrorKind::NotFound, "SSH_AUTH_SOCK is not set")
            })?
            .into(),
    };
    tokio::net::UnixStream::connect(path).await
}

#[cfg(windows)]
async fn open(socket: Option<PathBuf>) -> std::io::Result<Stream> {
    const PIPE_BUSY: i32 = 231;
    const TRIES: u32 = 40;
    let path = socket.unwrap_or_else(|| r"\\.\pipe\openssh-ssh-agent".into());
    let mut tries = 0;
    loop {
        tries += 1;
        match tokio::net::windows::named_pipe::ClientOptions::new().open(&path) {
            Err(e) if e.raw_os_error() == Some(PIPE_BUSY) && tries < TRIES => {
                tokio::time::sleep(Duration::from_millis(50)).await;
            }
            opened => return opened,
        }
    }
}

/// The agent set on this device, or the system's own.
pub async fn connect() -> std::io::Result<Stream> {
    open(socket(&saved_path())?).await
}

type Held<S> = (AgentClient<S>, Vec<AgentIdentity>);

/// The agent and the keys it holds.
async fn held() -> Result<Held<Stream>, AppError> {
    let mut agent = AgentClient::connect(connect().await.map_err(unavailable)?);
    let identities = agent.request_identities().await.map_err(unavailable)?;
    Ok((agent, identities))
}

// ─── Signing in ──────────────────────────────────────────────────────────────

fn unavailable(e: impl std::fmt::Display) -> AppError {
    AppError::coded(
        ErrorCode::SshAgentUnavailable,
        format!("The SSH agent on this device can't be reached: {e}"),
    )
    .with_param("error", e)
}

fn silent() -> AppError {
    unavailable("no answer in time")
}

fn empty() -> AppError {
    AppError::coded(
        ErrorCode::SshAgentEmpty,
        "The SSH agent holds no keys, or it is locked.",
    )
}

fn key_missing() -> AppError {
    AppError::coded(
        ErrorCode::SshAgentKeyMissing,
        "The SSH agent doesn't hold the key this host signs in with.",
    )
}

fn refused() -> AppError {
    AppError::coded(
        ErrorCode::SshAgentRefused,
        "The SSH agent didn't sign: the request was declined, not confirmed in time, or the PIN was wrong.",
    )
}

fn rejected(tried: usize, untried: usize) -> AppError {
    if untried == 0 {
        return AppError::coded(
            ErrorCode::SshAgentKeyRejected,
            "The server accepted no key from the SSH agent.",
        );
    }
    AppError::coded(
        ErrorCode::SshAgentTooManyKeys,
        format!(
            "The server accepted none of the first {tried} keys in the SSH agent. \
             Choose the right one in the host's settings."
        ),
    )
    .with_param("count", tried)
}

/// The server knew a declined key, so that says more than the keys it refused.
fn unaccepted(declined: &[String], tried: usize, untried: usize) -> AppError {
    if declined.is_empty() {
        rejected(tried, untried)
    } else {
        refused()
    }
}

enum SignFailure {
    /// The connection to the server is gone, or the user cancelled.
    Stop(AppError),
    /// The agent won't use this key, for example because it isn't plugged in.
    Declined,
    /// The agent gave no answer; a password may still sign in.
    Unsigned(AppError),
}

impl From<russh::SendError> for SignFailure {
    fn from(e: russh::SendError) -> Self {
        Self::Stop(format!("Auth failed: {e}").into())
    }
}

/// Pauses the sign-in timeout and tells the user while the agent waits for them.
struct Signer<'a, S: AsyncRead + AsyncWrite> {
    agent: &'a mut AgentClient<S>,
    ask: Option<&'a AuthAsk>,
}

impl<S: AsyncRead + AsyncWrite + Unpin + Send> russh::Signer for Signer<'_, S> {
    type Error = SignFailure;

    async fn auth_sign(
        &mut self,
        key: &AgentIdentity,
        hash_alg: Option<HashAlg>,
        to_sign: Vec<u8>,
    ) -> Result<Vec<u8>, SignFailure> {
        let signing = self.agent.sign_request(key, hash_alg, to_sign);
        match patiently(self.ask, signing).await {
            Err(cancelled) => Err(SignFailure::Stop(cancelled)),
            Ok(Some(Ok(signature))) => Ok(signature),
            Ok(Some(Err(russh::keys::Error::AgentFailure))) => Err(SignFailure::Declined),
            Ok(None) => Err(SignFailure::Unsigned(refused())),
            Ok(Some(Err(e))) => Err(SignFailure::Unsigned(unavailable(e))),
        }
    }
}

/// Waits for the agent, which may wait for the user. `None` when it took too long;
/// `Err` when the user cancelled.
async fn patiently<T>(
    ask: Option<&AuthAsk>,
    work: impl std::future::Future<Output = T>,
) -> Result<Option<T>, AppError> {
    let work = tokio::time::timeout(AGENT_PATIENCE, work);
    let done = match ask {
        Some(ask) => ask.while_agent_works(work).await?,
        None => work.await,
    };
    Ok(done.ok())
}

pub struct Outcome {
    /// The server's last answer; `None` when no key was offered.
    pub result: Option<AuthResult>,
    /// Reported if nothing else signs in either.
    pub failure: AppError,
}

impl Outcome {
    fn failed(failure: AppError) -> Self {
        Self {
            result: None,
            failure,
        }
    }
}

/// `Err` ends the sign-in; any other failure leaves room for the next method.
pub async fn authenticate<H: client::Handler>(
    handle: &mut client::Handle<H>,
    username: &str,
    choice: Choice<'_>,
    ask: Option<&AuthAsk>,
) -> Result<Outcome, AppError> {
    // Listing can already make an agent ask to be unlocked.
    match patiently(ask, held()).await? {
        Some(Ok(held)) => authenticate_with(held, handle, username, choice, ask).await,
        Some(Err(e)) => Ok(Outcome::failed(e)),
        None => Ok(Outcome::failed(silent())),
    }
}

async fn authenticate_with<H: client::Handler, S: AsyncRead + AsyncWrite + Unpin + Send>(
    (mut agent, mut identities): Held<S>,
    handle: &mut client::Handle<H>,
    username: &str,
    choice: Choice<'_>,
    ask: Option<&AuthAsk>,
) -> Result<Outcome, AppError> {
    if identities.is_empty() {
        return Ok(Outcome::failed(empty()));
    }
    if let Some(key) = choice.key {
        identities.retain(|identity| openssh(&public_key(identity)).split(' ').nth(1) == Some(key));
        // As with a saved key, its certificate goes first.
        identities.sort_by_key(|identity| matches!(identity, AgentIdentity::PublicKey { .. }));
    }
    if identities.is_empty() {
        return Ok(Outcome::failed(key_missing()));
    }
    let count = identities.len();
    let mut result = None;
    // An RSA key can take two tries, and each one counts for the server.
    let mut offers = 0;
    let mut declined: Vec<String> = Vec::new();
    for (tried, identity) in identities.iter().enumerate() {
        let id = openssh(&public_key(identity));
        // A key and its certificate need the same signature.
        if declined.contains(&id) {
            continue;
        }
        let algorithm = match identity {
            AgentIdentity::PublicKey { key, .. } => key.algorithm(),
            AgentIdentity::Certificate { certificate, .. } => certificate.algorithm(),
        };
        let (hash, sha1_too) = super::client::rsa_hash(handle, &algorithm).await;
        for hash in std::iter::once(hash).chain(sha1_too.then_some(None)) {
            if offers == MAX_KEYS {
                return Ok(Outcome {
                    result,
                    failure: unaccepted(&declined, tried, count - tried),
                });
            }
            offers += 1;
            let mut signer = Signer {
                agent: &mut agent,
                ask,
            };
            let signed = match identity {
                AgentIdentity::PublicKey { key, .. } => {
                    handle
                        .authenticate_publickey_with(username, key.clone(), hash, &mut signer)
                        .await
                }
                AgentIdentity::Certificate { certificate, .. } => {
                    let certificate = certificate.clone();
                    handle
                        .authenticate_certificate_with(username, certificate, hash, &mut signer)
                        .await
                }
            };
            let answer = match signed {
                Ok(answer) => answer,
                Err(SignFailure::Stop(e)) => return Err(e),
                Err(SignFailure::Declined) => {
                    declined.push(id);
                    break;
                }
                // The server knows this key, so the agent is what went wrong.
                Err(SignFailure::Unsigned(failure)) => return Ok(Outcome { result, failure }),
            };
            // Accepted, a first factor, or a server that takes no more keys.
            let last = match &answer {
                AuthResult::Success => true,
                AuthResult::Failure {
                    remaining_methods,
                    partial_success,
                } => *partial_success || !remaining_methods.contains(&MethodKind::PublicKey),
            };
            result = Some(answer);
            if last {
                return Ok(Outcome {
                    result,
                    failure: unaccepted(&declined, tried + 1, count - tried - 1),
                });
            }
        }
    }
    Ok(Outcome {
        result,
        failure: unaccepted(&declined, count, 0),
    })
}

// ─── Commands ────────────────────────────────────────────────────────────────

#[derive(Debug, PartialEq, serde::Serialize)]
pub struct AgentKey {
    /// `algorithm base64`, without the comment.
    public_key: String,
    comment: String,
    fingerprint: String,
}

/// One entry per key; a certificate counts as its key.
fn listed(identities: &[AgentIdentity]) -> Vec<AgentKey> {
    let mut keys: Vec<AgentKey> = Vec::new();
    for identity in identities {
        let key = public_key(identity);
        let public_key = openssh(&key);
        if public_key.is_empty() || keys.iter().any(|k| k.public_key == public_key) {
            continue;
        }
        keys.push(AgentKey {
            public_key,
            comment: identity.comment().to_string(),
            fingerprint: key.fingerprint(HashAlg::Sha256).to_string(),
        });
    }
    keys
}

#[tauri::command]
pub async fn ssh_agent_keys() -> Result<Vec<AgentKey>, AppError> {
    let (_, identities) = tokio::time::timeout(LISTING_TIMEOUT, held())
        .await
        .map_err(|_| silent())??;
    Ok(listed(&identities))
}

#[tauri::command]
pub fn ssh_agent_path() -> String {
    saved_path()
}

/// The agent set on this device as `SSH_AUTH_SOCK` takes it, which knows no `~`.
/// `None` when a program should find the system's agent by itself.
#[tauri::command]
pub fn ssh_agent_socket() -> Result<Option<String>, AppError> {
    let socket = socket(&saved_path()).map_err(unavailable)?;
    Ok(socket.map(|path| path.to_string_lossy().into_owned()))
}

/// Kept on this device only. No synced setting, team vault or MCP tool reaches it.
#[tauri::command]
pub fn ssh_agent_set_path(path: String) -> Result<(), AppError> {
    save_path(&device::path(PATH_FILE), path.trim())
}

fn save_path(file: &Path, path: &str) -> Result<(), AppError> {
    if !path.is_empty() {
        check_path(path).map_err(|path| {
            AppError::coded(
                ErrorCode::SshAgentPathInvalid,
                format!("{path} is not a local agent socket or pipe."),
            )
            .with_param("path", path)
        })?;
    }
    Ok(device::write(file, path)?)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::port_forward::test_ssh::{serve_one, TestClient};
    use crate::ssh::auth_prompt::{
        answering, recording, AgentWait, AuthPromptEvent, PendingPrompts,
    };
    use russh::keys::agent::{server, Constraint};
    use russh::keys::PrivateKey;
    use russh::server::Auth;
    use std::sync::{Arc, Mutex};
    use tokio::io::DuplexStream;

    fn key(seed: u8) -> PrivateKey {
        russh::keys::ssh_key::private::Ed25519Keypair::from_seed(&[seed; 32]).into()
    }

    fn material(key: &PrivateKey) -> String {
        format!("{MATERIAL}\n{}\n", key.public_key().to_openssh().unwrap())
    }

    /// What the user does when the agent asks them to confirm a key's use.
    #[derive(Clone, Copy)]
    enum User {
        Declines,
        Dawdles,
        NeverAnswers,
        /// The first key asked for isn't plugged in, the next one is.
        PluggedInSecond,
    }

    impl server::Agent for User {
        fn confirm(
            self,
            _: Arc<PrivateKey>,
        ) -> Box<dyn std::future::Future<Output = (Self, bool)> + Unpin + Send> {
            Box::new(Box::pin(async move {
                match self {
                    User::Declines => (self, false),
                    User::Dawdles => {
                        tokio::time::sleep(Duration::from_millis(1200)).await;
                        (self, true)
                    }
                    User::NeverAnswers => std::future::pending().await,
                    User::PluggedInSecond => (User::Dawdles, false),
                }
            }))
        }
    }

    /// An agent holding `keys`, asking `user` before it signs if there is one.
    async fn agent(keys: &[PrivateKey], user: Option<User>) -> AgentClient<DuplexStream> {
        let (ours, theirs) = tokio::io::duplex(64 * 1024);
        let listener = Box::pin(futures_util::stream::iter([Ok(theirs)]));
        tokio::spawn(server::serve(listener, user.unwrap_or(User::Declines)));
        let mut client = AgentClient::connect(ours);
        let constraints = if user.is_some() {
            &[Constraint::Confirm][..]
        } else {
            &[]
        };
        for key in keys {
            client.add_identity(key, constraints).await.unwrap();
        }
        client
    }

    type Offered = Arc<Mutex<Vec<PublicKey>>>;

    /// Takes some keys and records every key it is offered.
    struct Server {
        takes: Vec<PublicKey>,
        /// Predates RFC 8332: no `server-sig-algs`, and no RSA signature but ssh-rsa.
        old: bool,
        offered: Offered,
    }

    impl russh::server::Handler for Server {
        type Error = russh::Error;

        async fn auth_publickey_offered(
            &mut self,
            _: &str,
            offer: russh::server::PublicKeyOffer<'_>,
        ) -> Result<Auth, Self::Error> {
            self.offered.lock().unwrap().push(offer.public_key.clone());
            let too_new = self.old
                && matches!(
                    offer.algorithm,
                    russh::keys::Algorithm::Rsa { hash: Some(_) }
                );
            let offered = offer.public_key.key_data();
            let known = self.takes.iter().any(|key| key.key_data() == offered);
            Ok(if known && !too_new {
                Auth::Accept
            } else {
                Auth::reject()
            })
        }

        async fn auth_publickey(
            &mut self,
            _: &str,
            _: russh::server::VerifiedPublicKey<'_>,
        ) -> Result<Auth, Self::Error> {
            Ok(Auth::Accept)
        }
    }

    async fn sign_in(
        takes: &PrivateKey,
        agent: AgentClient<DuplexStream>,
        material: &str,
        ask: Option<&AuthAsk>,
    ) -> (Result<Outcome, AppError>, usize) {
        let takes = std::slice::from_ref(takes);
        sign_in_to(takes, false, 100, agent, material, ask).await
    }

    async fn sign_in_to(
        takes: &[PrivateKey],
        old: bool,
        max_auth_attempts: usize,
        mut agent: AgentClient<DuplexStream>,
        material: &str,
        ask: Option<&AuthAsk>,
    ) -> (Result<Outcome, AppError>, usize) {
        let offered = Offered::default();
        let server = Server {
            takes: takes.iter().map(|key| key.public_key().clone()).collect(),
            old,
            offered: Arc::clone(&offered),
        };
        let config = russh::server::Config {
            max_auth_attempts,
            auth_rejection_time: Duration::ZERO,
            ..Default::default()
        };
        let port = serve_one(config, server).await;
        let mut client = client::Config::default();
        if old {
            // A server only names its algorithms to a client that asks for them.
            let kex = client.preferred.kex.iter().copied();
            client.preferred.kex = kex
                .filter(|name| *name != russh::kex::EXTENSION_SUPPORT_AS_CLIENT)
                .collect();
        }
        let mut handle = client::connect(Arc::new(client), ("127.0.0.1", port), TestClient)
            .await
            .unwrap();
        let choice = Choice::parse(material).unwrap();
        let identities = agent.request_identities().await.unwrap();
        let held = (agent, identities);
        let outcome = authenticate_with(held, &mut handle, "deploy", choice, ask).await;
        let count = offered.lock().unwrap().len();
        (outcome, count)
    }

    fn signed_in(outcome: &Outcome) -> bool {
        outcome.result.as_ref().is_some_and(AuthResult::success)
    }

    #[tokio::test]
    async fn only_the_chosen_key_is_offered() {
        let keys: Vec<_> = (1..=8).map(key).collect();
        let (outcome, offered) = sign_in(
            &keys[6],
            agent(&keys, None).await,
            &material(&keys[6]),
            None,
        )
        .await;
        assert!(signed_in(&outcome.unwrap()));
        assert_eq!(offered, 1);
    }

    #[tokio::test]
    async fn without_a_choice_the_agents_keys_are_tried() {
        let keys: Vec<_> = (1..=4).map(key).collect();
        let (outcome, _) = sign_in(&keys[2], agent(&keys, None).await, MATERIAL, None).await;
        assert!(signed_in(&outcome.unwrap()));
    }

    #[tokio::test]
    async fn trying_stops_before_the_server_hangs_up() {
        let keys: Vec<_> = (1..=8).map(key).collect();
        let (outcome, offered) = sign_in(&key(99), agent(&keys, None).await, MATERIAL, None).await;
        let outcome = outcome.unwrap();
        assert!(!signed_in(&outcome));
        assert_eq!(offered, MAX_KEYS);
        assert_eq!(outcome.failure.code(), Some(ErrorCode::SshAgentTooManyKeys));
    }

    #[tokio::test]
    async fn a_server_that_hangs_up_early_still_asks_for_the_right_key() {
        let keys: Vec<_> = (1..=4).map(key).collect();
        let agent = agent(&keys, None).await;
        let (outcome, offered) = sign_in_to(&[key(99)], false, 2, agent, MATERIAL, None).await;
        let failure = outcome.unwrap().failure;
        assert_eq!(failure.code(), Some(ErrorCode::SshAgentTooManyKeys));
        // It hangs up on the third key instead of looking at it.
        assert_eq!(offered, 2);
        assert!(failure.to_string().contains("first 3 keys"), "{failure}");
    }

    #[tokio::test]
    async fn an_rsa_key_signs_in_to_a_server_older_than_rsa_sha2() {
        let mut rng = russh::keys::key::safe_rng();
        let rsa = PrivateKey::random(&mut rng, russh::keys::Algorithm::Rsa { hash: None }).unwrap();
        let keys = [rsa];
        let (outcome, offered) =
            sign_in_to(&keys, true, 100, agent(&keys, None).await, MATERIAL, None).await;
        assert!(signed_in(&outcome.unwrap()));
        assert_eq!(offered, 2);
    }

    #[tokio::test]
    async fn an_agent_without_keys_is_named() {
        let (outcome, _) = sign_in(&key(1), agent(&[], None).await, MATERIAL, None).await;
        assert_eq!(
            outcome.unwrap().failure.code(),
            Some(ErrorCode::SshAgentEmpty)
        );
    }

    #[tokio::test]
    async fn a_key_the_server_refuses_is_named() {
        let keys = [key(1)];
        let (outcome, _) = sign_in(&key(2), agent(&keys, None).await, MATERIAL, None).await;
        assert_eq!(
            outcome.unwrap().failure.code(),
            Some(ErrorCode::SshAgentKeyRejected)
        );
    }

    #[tokio::test]
    async fn a_chosen_key_the_agent_lacks_offers_nothing_else() {
        let held = [key(1), key(2)];
        let unreadable = format!("{MATERIAL}\nnot-a-key\n");
        for wanted in [material(&key(3)), unreadable] {
            let (outcome, offered) =
                sign_in(&held[0], agent(&held, None).await, &wanted, None).await;
            let outcome = outcome.unwrap();
            assert_eq!(outcome.failure.code(), Some(ErrorCode::SshAgentKeyMissing));
            assert!(outcome.result.is_none());
            assert_eq!(offered, 0);
        }
    }

    #[tokio::test]
    async fn a_declined_signature_is_named_and_stops_there() {
        let keys = [key(1)];
        let agent = agent(&keys, Some(User::Declines)).await;
        let (outcome, _) = sign_in(&keys[0], agent, MATERIAL, None).await;
        let outcome = outcome.unwrap();
        assert!(!signed_in(&outcome));
        assert_eq!(outcome.failure.code(), Some(ErrorCode::SshAgentRefused));
    }

    #[tokio::test]
    async fn a_key_that_is_not_plugged_in_leaves_the_next_one_to_sign() {
        let keys = [key(1), key(2)];
        let agent = agent(&keys, Some(User::PluggedInSecond)).await;
        let (outcome, offered) = sign_in_to(&keys, false, 100, agent, MATERIAL, None).await;
        assert!(signed_in(&outcome.unwrap()));
        assert_eq!(offered, 2);
    }

    #[tokio::test]
    async fn a_declined_key_is_named_even_if_the_server_refuses_the_rest() {
        let keys = [key(1), key(2)];
        let agent = agent(&keys, Some(User::Declines)).await;
        let (outcome, offered) = sign_in(&keys[0], agent, MATERIAL, None).await;
        let failure = outcome.unwrap().failure;
        assert_eq!(failure.code(), Some(ErrorCode::SshAgentRefused));
        assert_eq!(offered, 2);
    }

    fn waits(seen: &Mutex<Vec<AuthPromptEvent>>) -> Vec<Option<AgentWait>> {
        seen.lock().unwrap().iter().map(|ev| ev.agent).collect()
    }

    #[tokio::test]
    async fn the_ui_hears_of_an_agent_that_waits_for_the_user() {
        let keys = [key(1)];
        // Answers nothing: the wait must end with the signature.
        let (ask, seen) = recording(&Arc::new(PendingPrompts::new()));
        let agent = agent(&keys, Some(User::Dawdles)).await;
        let (outcome, _) = sign_in(&keys[0], agent, MATERIAL, Some(&ask)).await;
        assert!(signed_in(&outcome.unwrap()));
        assert_eq!(
            waits(&seen),
            [Some(AgentWait::Waiting), Some(AgentWait::Done)]
        );
        assert!(!*ask.watch_open().borrow());
    }

    #[tokio::test]
    async fn an_agent_that_signs_at_once_shows_nothing() {
        let keys = [key(1)];
        let (ask, seen) = recording(&Arc::new(PendingPrompts::new()));
        let (outcome, _) = sign_in(&keys[0], agent(&keys, None).await, MATERIAL, Some(&ask)).await;
        assert!(signed_in(&outcome.unwrap()));
        assert!(waits(&seen).is_empty());
    }

    #[tokio::test]
    async fn cancelling_the_wait_ends_the_sign_in() {
        let keys = [key(1)];
        let (ask, _) = answering(|_| None);
        let agent = agent(&keys, Some(User::NeverAnswers)).await;
        let (outcome, _) = sign_in(&keys[0], agent, MATERIAL, Some(&ask)).await;
        assert_eq!(
            outcome.err().and_then(|e| e.code()),
            Some(ErrorCode::SshPromptCancelled)
        );
    }

    #[test]
    fn only_the_marker_selects_the_agent() {
        assert_eq!(Choice::parse(MATERIAL), Some(Choice { key: None }));
        assert_eq!(
            Choice::parse(&format!("{MATERIAL}\r\nssh-ed25519 AAAA me@host\r\n")),
            Some(Choice { key: Some("AAAA") })
        );
        for other in [
            "",
            "-----BEGIN OPENSSH PRIVATE KEY-----\nvoltius-ssh-agent",
            "voltius-ssh-agent-2",
        ] {
            assert_eq!(Choice::parse(other), None, "{other}");
        }
    }

    #[test]
    fn only_a_socket_or_pipe_on_this_machine_is_saved() {
        let (good, bad): (&[&str], &[&str]) = if cfg!(windows) {
            (
                &[r"\\.\pipe\openssh-ssh-agent", r"\\.\PIPE\my agent"],
                &[
                    r"\\server\pipe\agent",
                    r"\\.\pipe\",
                    r"\\.\pipe\..\UNC\server\pipe\agent",
                    r"\\.\pipe\../UNC/server/pipe/agent",
                    r"C:\agent.sock",
                    "agent",
                    "é",
                ],
            )
        } else {
            (
                &["/run/user/1000/agent.sock", "~/.ssh/agent.sock"],
                &["agent.sock", "~other/agent.sock", "/tmp/a\nb"],
            )
        };
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("local").join(PATH_FILE);
        for path in good {
            save_path(&file, path).unwrap();
            assert_eq!(device::read::<String>(&file), *path);
        }
        for path in bad {
            let err = save_path(&file, path).unwrap_err();
            assert_eq!(err.code(), Some(ErrorCode::SshAgentPathInvalid), "{path}");
        }
        assert_eq!(device::read::<String>(&file), good[1]);
        save_path(&file, "").unwrap();
        assert_eq!(device::read::<String>(&file), "");
    }

    #[test]
    fn a_program_is_handed_a_full_local_path() {
        assert_eq!(socket("").unwrap(), None);
        #[cfg(windows)]
        {
            let pipe = r"\\.\pipe\my-agent";
            assert_eq!(socket(pipe).unwrap(), Some(pipe.into()));
            assert!(socket(r"\\server\pipe\my-agent").is_err());
        }
        #[cfg(not(windows))]
        {
            let home = dirs::home_dir().unwrap();
            assert_eq!(socket("~/a.sock").unwrap(), Some(home.join("a.sock")));
            assert_eq!(socket("/a.sock").unwrap(), Some("/a.sock".into()));
            assert!(socket("a.sock").is_err());
        }
    }

    #[test]
    fn a_key_and_its_certificate_are_listed_once() {
        let public = |seed| AgentIdentity::PublicKey {
            key: key(seed).public_key().clone(),
            comment: format!("key {seed}"),
        };
        let certified = AgentIdentity::Certificate {
            certificate: crate::ssh::client::tests::certificate(&key(1), &key(9))
                .parse()
                .unwrap(),
            comment: "certificate".into(),
        };
        let keys = listed(&[public(1), public(2), certified]);
        assert_eq!(
            keys.iter().map(|k| k.comment.as_str()).collect::<Vec<_>>(),
            ["key 1", "key 2"]
        );
        assert!(keys[0].public_key.starts_with("ssh-ed25519 AAAA"));
        assert!(keys[0].fingerprint.starts_with("SHA256:"));
    }
}
