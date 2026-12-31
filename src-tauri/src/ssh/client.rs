use crate::error::{AppError, ErrorCode};
use crate::host_authorities::{self, verify_host_certificate};
use crate::knock::{self, KnockError, KnockSpec};
use crate::known_hosts::{ConflictPrompt, FirstSight, KnownHostsStore, PendingConflicts};
use crate::port_forward::{RemoteRoute, RemoteRouteMap};
use crate::proxy::{self, authority, ProxyError, ProxySpec};
use crate::ssh::auth_prompt::{AuthAsk, Hop, PendingPrompts, PromptItem, PromptKindTag};
use russh::client::{self, AuthResult, KeyboardInteractiveAuthResponse, Prompt};
use russh::keys::ssh_key::{Fingerprint, HashAlg};
use russh::keys::{PrivateKeyWithHashAlg, PublicKeyOrCertificate};
use russh::{MethodKind, MethodSet};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::sync::Arc;
use std::time::Duration;
use tauri::AppHandle;
use tauri::Emitter;
use tokio::net::TcpStream;
use tokio::sync::{watch, Mutex};

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct JumpHostConnect {
    pub host: String,
    pub port: u16,
    pub username: String,
    pub password: Option<String>,
    pub private_key: Option<String>,
    pub passphrase: Option<String>,
    #[serde(default)]
    pub auth_timeout_secs: Option<u64>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum SshStep {
    Knocking,
    TcpConnected,
    Handshake,
    Authenticating,
    OpeningShell,
    ResolvingContainer,
    OpeningSocket,
}

#[derive(Debug, Clone, Serialize)]
pub struct SshStepEvent {
    pub step: SshStep,
    pub detail: String,
}

/// Where a connect reports its steps and asks the hosts' sign-in questions.
pub struct Progress<'a> {
    pub ask: Option<&'a AuthAsk>,
    pub step: &'a (dyn Fn(SshStep, String) + Sync),
}

impl Progress<'_> {
    pub fn knocking(&self, route: &HopRoute) {
        if let Some(spec) = &route.knock {
            (self.step)(SshStep::Knocking, spec.steps.len().to_string());
        }
    }
}

pub struct SshClient {
    host: String,
    port: u16,
    known_hosts: Arc<KnownHostsStore>,
    conflict_prompt: Option<ConflictPrompt>,
    check_link: watch::Sender<TailscaleAuth>,
    netbird_pin: Option<Fingerprint>,
    /// Remote-forward route table: (bind_host, remote_port) → RemoteRoute.
    /// Populated by PortForwardManager before calling tcpip_forward.
    pub remote_routes: RemoteRouteMap,
    /// Server's SSH identification banner, captured in `kex_done`. Read after
    /// the handshake to detect Windows OpenSSH (see `platform_from_sshid`).
    remote_sshid: Arc<Mutex<Option<Vec<u8>>>>,
    /// Whether this connection requested agent forwarding; gates the server's
    /// agent channels (see `open_agent_channel`).
    agent_forwarding: bool,
    host_keys: watch::Sender<Option<Vec<russh::keys::PublicKey>>>,
    known_session: Arc<std::sync::OnceLock<String>>,
}

/// The host keys announced after sign-in, and the session key's fingerprint when it was
/// trusted before this connect (not a first sight, not a key change just accepted).
pub struct HostKeyNews {
    announced: watch::Receiver<Option<Vec<russh::keys::PublicKey>>>,
    known_session: Arc<std::sync::OnceLock<String>>,
}

impl SshClient {
    /// Non-interactive constructor (exec commands, SFTP, jump hosts).
    pub fn new(host: String, port: u16, known_hosts: Arc<KnownHostsStore>) -> Self {
        Self {
            host,
            port,
            known_hosts,
            conflict_prompt: None,
            check_link: watch::channel(TailscaleAuth::Idle).0,
            netbird_pin: None,
            remote_routes: Arc::new(Mutex::new(HashMap::new())),
            remote_sshid: Arc::new(Mutex::new(None)),
            agent_forwarding: false,
            host_keys: watch::channel(None).0,
            known_session: Arc::default(),
        }
    }

    /// Take before the handshake consumes the handler, like `check_link`.
    pub fn host_key_news(&self) -> HostKeyNews {
        HostKeyNews {
            announced: self.host_keys.subscribe(),
            known_session: Arc::clone(&self.known_session),
        }
    }

    /// Take before the handshake consumes the handler.
    pub fn check_link(&self) -> CheckLink {
        CheckLink(self.check_link.subscribe())
    }

    pub fn linked(host: String, port: u16, known_hosts: Arc<KnownHostsStore>) -> (Self, CheckLink) {
        let client = Self::new(host, port, known_hosts);
        let link = client.check_link();
        (client, link)
    }
}

/// Only a validated auth banner can supply a browser URL. The SSH software ID
/// lets the terminal show progress while the server consults its policy.
#[derive(Clone, Debug, Serialize)]
#[serde(tag = "state", rename_all = "camelCase")]
pub enum TailscaleAuth {
    Idle,
    Authenticating,
    Verify {
        url: String,
        banner: String,
        #[serde(rename = "autoOpen")]
        auto_open: bool,
    },
}

#[derive(Clone)]
pub struct CheckLink(watch::Receiver<TailscaleAuth>);

impl CheckLink {
    fn shown(&self) -> bool {
        matches!(*self.0.borrow(), TailscaleAuth::Verify { .. })
    }
}

pub type CheckSink<'a> = Option<&'a tauri::ipc::Channel<TailscaleAuth>>;

impl client::Handler for SshClient {
    async fn openssh_ext_host_keys_announced(
        &mut self,
        keys: Vec<russh::keys::PublicKey>,
        _session: &mut client::Session,
    ) -> Result<(), Self::Error> {
        self.host_keys.send_replace(Some(keys));
        Ok(())
    }

    type Error = HopError;

    async fn auth_banner(
        &mut self,
        banner: &str,
        _: &mut client::Session,
    ) -> Result<(), Self::Error> {
        if let Some(url) = tailscale_check_url(banner) {
            self.check_link.send_if_modified(|state| {
                if matches!(state, TailscaleAuth::Verify { .. }) {
                    return false;
                }
                *state = TailscaleAuth::Verify {
                    url: url.to_owned(),
                    banner: display_check_banner(banner),
                    auto_open: matches!(state, TailscaleAuth::Authenticating),
                };
                true
            });
        }
        Ok(())
    }

    // Capture the server's SSH identification banner once key exchange completes
    // (before we open the shell) so `connect` can detect Windows OpenSSH and
    // pick a shell path it can actually run.
    async fn kex_done(
        &mut self,
        _shared_secret: Option<&[u8]>,
        _names: &russh::Names,
        session: &mut client::Session,
    ) -> Result<(), Self::Error> {
        let id = session.remote_sshid();
        if id.split(|b| b.is_ascii_whitespace()).next() == Some(b"SSH-2.0-Tailscale")
            && matches!(*self.check_link.borrow(), TailscaleAuth::Idle)
        {
            self.check_link.send_replace(TailscaleAuth::Authenticating);
        }
        *self.remote_sshid.lock().await = Some(id.to_vec());
        Ok(())
    }

    async fn check_server_key(
        &mut self,
        server_key: &PublicKeyOrCertificate,
    ) -> Result<bool, Self::Error> {
        // A certificate is only asked for when an authority is trusted for this host (`hop_config`).
        let (fp, key_type, certificate) = match server_key {
            PublicKeyOrCertificate::PublicKey { key, .. } => {
                (key.fingerprint(HashAlg::Sha256), key.algorithm(), None)
            }
            PublicKeyOrCertificate::Certificate(cert) => (
                cert.public_key().fingerprint(HashAlg::Sha256),
                cert.public_key().algorithm(),
                Some(cert),
            ),
        };
        if self.netbird_pin.is_some_and(|pin| pin != fp) {
            return Err(HopError::Coded(super::netbird::pin_mismatch(&fp)));
        }

        let authorities = self
            .known_hosts
            .authorities_for(&self.host, self.port)
            .await;
        if let Some(cert) = certificate {
            let signer = host_authorities::signer_of(cert);
            if authorities.contains(&signer) {
                let now = host_authorities::now_unix();
                return match verify_host_certificate(cert, &self.host, now, &signer) {
                    Ok(()) => Ok(true),
                    Err(problem) => {
                        let refusal = problem.refusal(&self.host, self.port, &signer);
                        Err(HopError::Coded(refusal))
                    }
                };
            }
            log::info!(
                "host certificate for {}:{} signed by untrusted {signer}; checking its key",
                self.host,
                self.port
            );
        }
        let certificate_expected = !authorities.is_empty();
        if certificate_expected && self.conflict_prompt.is_none() {
            let status = self
                .known_hosts
                .check(&self.host, self.port, &fp.to_string())
                .await;
            if matches!(status, crate::known_hosts::HostKeyStatus::Unknown) {
                let required = host_authorities::certificate_required(&self.host, self.port);
                return Err(HopError::Coded(required));
            }
        }

        let known_before = self
            .known_hosts
            .verify_or_prompt(
                &self.host,
                self.port,
                fp.to_string(),
                self.conflict_prompt.as_ref(),
                if certificate_expected {
                    FirstSight::CaExpected
                } else {
                    FirstSight::Pin
                },
            )
            .await
            .map_err(HopError::HostKey)?;
        let key_type = key_type.as_str().to_string();
        self.known_hosts
            .note_key_types(&self.host, self.port, &[(fp.to_string(), key_type)])
            .await;
        if known_before {
            let _ = self.known_session.set(fp.to_string());
        }
        Ok(true)
    }

    async fn server_channel_open_forwarded_tcpip(
        &mut self,
        channel: russh::Channel<client::Msg>,
        connected_address: &str,
        connected_port: u32,
        _originator_address: &str,
        _originator_port: u32,
        reply: client::ChannelOpenHandle,
        _session: &mut client::Session,
    ) -> Result<(), Self::Error> {
        let route: Option<RemoteRoute> = {
            let routes = self.remote_routes.lock().await;
            routes
                .get(&(connected_address.to_string(), connected_port as u16))
                .cloned()
        };

        if let Some(route) = route {
            reply.accept().await;
            tokio::spawn(bridge_remote_channel(channel, route));
        } else {
            reply.reject(russh::ChannelOpenFailure::ConnectFailed).await;
        }
        Ok(())
    }

    async fn server_channel_open_agent_forward(
        &mut self,
        channel: russh::Channel<russh::client::Msg>,
        reply: client::ChannelOpenHandle,
        _session: &mut russh::client::Session,
    ) -> Result<(), Self::Error> {
        open_agent_channel(self.agent_forwarding, channel, reply).await;
        Ok(())
    }
}

/// Only a connection that asked for agent forwarding may reach the local agent;
/// jump hosts, SFTP/exec connections and forwarding-off sessions are refused.
async fn open_agent_channel(
    enabled: bool,
    channel: russh::Channel<client::Msg>,
    reply: client::ChannelOpenHandle,
) {
    if !enabled {
        reply
            .reject(russh::ChannelOpenFailure::AdministrativelyProhibited)
            .await;
        return;
    }
    match super::agent::connect().await {
        Ok(agent) => {
            reply.accept().await;
            tokio::spawn(crate::port_forward::pipe::pump(
                channel,
                agent,
                tokio_util::sync::CancellationToken::new(),
                Default::default(),
            ));
        }
        Err(_) => reply.reject(russh::ChannelOpenFailure::ConnectFailed).await,
    }
}

pub struct ConnectedSession {
    pub handle: std::sync::Arc<client::Handle<SshClient>>,
    pub input_tx: tokio::sync::mpsc::Sender<SessionInput>,
    pub shutdown_tx: tokio::sync::mpsc::Sender<()>,
    /// True when the remote shell was wrapped in a persistent multiplexer
    /// (tmux/screen). A user-initiated disconnect kills that session.
    pub persist: bool,
    /// Keeps intermediate jump-host SSH handles alive for the lifetime of this session.
    pub jump_handles: Vec<Arc<client::Handle<SshClient>>>,
    /// Shared remote-forward route table for this session.
    pub remote_routes: RemoteRouteMap,
    /// Prefix putting a command on the machine this shell is on (`pct exec <vmid> --` in an LXC tab).
    pub machine: Option<String>,
    pub platform: Option<&'static str>,
    /// Set when the host shares one connection between its tabs: what a new tab
    /// must match (target, user, credentials, route) to open its shell on this one.
    pub share_key: Option<String>,
    /// True when this dial created a new shell rather than attaching to an existing
    /// multiplexer session (whose replayed scrollback must not trigger login scripts).
    pub fresh_shell: bool,
}

pub(crate) fn spawn_exec(
    handle: Arc<client::Handle<SshClient>>,
    cmd: String,
    limit: std::time::Duration,
) {
    tokio::spawn(async move {
        if let Ok(channel) = handle.channel_open_session().await {
            let _ = exec_collect(channel, &cmd, limit).await;
        }
    });
}

/// Runs `cmd` on `channel` and collects stdout; `None` if the exec request fails,
/// otherwise the output and whether it reached EOF within `limit`.
pub(crate) async fn exec_collect(
    channel: russh::Channel<client::Msg>,
    cmd: &str,
    limit: std::time::Duration,
) -> Option<(Vec<u8>, bool)> {
    channel.exec(true, cmd).await.ok()?;
    Some(crate::ssh::exec::collect_stdout(channel, limit).await)
}

/// Whether this dial creates a shell rather than attaching to an existing multiplexer
/// session. An inconclusive probe counts as an attach: old scrollback must never run login scripts.
fn fresh_shell_after_probe(
    persist: bool,
    attach_only: bool,
    state: Option<PersistentSession>,
) -> bool {
    if !persist {
        return true;
    }
    if attach_only {
        return false;
    }
    matches!(
        state,
        Some(PersistentSession::Gone | PersistentSession::NoMultiplexer)
    )
}

/// Types the host's pre-command into a shell this dial creates. Attaching to a shell
/// someone is still using would put the command into vim or psql instead of a prompt.
fn append_pre_command(startup: &mut String, fresh_shell: bool, pre_command: Option<&str>) {
    if !fresh_shell {
        return;
    }
    if let Some(cmd) = pre_command {
        startup.push_str(&format!("{}\n", cmd));
    }
}

#[derive(Debug, PartialEq)]
pub(crate) enum PersistentSession {
    Present,
    Gone,
    /// Neither tmux nor screen on the host: the session ran as a plain shell.
    NoMultiplexer,
    /// Gone because the host is shutting down.
    HostStopping,
}

impl PersistentSession {
    fn from_probe(out: &str) -> Self {
        if out.contains("VOLTIUS_PRESENT") {
            Self::Present
        } else if out.contains("VOLTIUS_STOPPING") {
            Self::HostStopping
        } else if out.contains("VOLTIUS_NOMUX") {
            Self::NoMultiplexer
        } else {
            Self::Gone
        }
    }

    /// Whether the user's shell exited, rather than the multiplexer or host dying under it.
    /// A multiplexer client exits non-zero when its server was killed.
    pub(crate) fn ended(&self, clean_exit: bool) -> bool {
        match self {
            Self::Present | Self::HostStopping => false,
            Self::Gone => clean_exit,
            Self::NoMultiplexer => true,
        }
    }
}

/// `None` when the probe is inconclusive (channel failure, timeout).
pub(crate) async fn persistent_session_state(
    handle: &client::Handle<SshClient>,
    key: &str,
) -> Option<PersistentSession> {
    let probe = crate::shell_integration::persistent_probe_command(key);
    let channel = handle.channel_open_session().await.ok()?;
    let (out, completed) = exec_collect(channel, &probe, std::time::Duration::from_secs(5)).await?;
    completed.then(|| PersistentSession::from_probe(&String::from_utf8_lossy(&out)))
}

async fn bridge_remote_channel(channel: russh::Channel<client::Msg>, route: RemoteRoute) {
    let tcp = match TcpStream::connect((route.target_host.as_str(), route.target_port)).await {
        Ok(t) => t,
        Err(_) => {
            let _ = channel.close().await;
            return;
        }
    };

    crate::port_forward::pipe::pump(
        channel,
        tcp,
        tokio_util::sync::CancellationToken::new(),
        route.bytes,
    )
    .await;
}

pub enum SessionInput {
    Data(Vec<u8>),
    Resize(u32, u32),
    Colors(crate::ssh::control_mode::TerminalColors),
    PauseOutput(bool),
}

pub(crate) fn emit_step(
    app: &AppHandle,
    session_id: &str,
    step: SshStep,
    detail: impl Into<String>,
) {
    let _ = app.emit(
        &format!("ssh-step-{}", session_id),
        SshStepEvent {
            step,
            detail: detail.into(),
        },
    );
}

/// A server that never answers a userauth request would otherwise leave the UI on
/// "Authenticating" forever — every other blocking step here is already bounded.
pub const DEFAULT_AUTH_TIMEOUT: Duration = Duration::from_secs(30);
const MIN_AUTH_TIMEOUT_SECS: u64 = 5;
const MAX_AUTH_TIMEOUT_SECS: u64 = 600;

const CHECK_TIMEOUT: Duration = Duration::from_secs(5 * 60);

pub fn auth_timeout(secs: Option<u64>) -> Duration {
    secs.map_or(DEFAULT_AUTH_TIMEOUT, |s| {
        Duration::from_secs(s.clamp(MIN_AUTH_TIMEOUT_SECS, MAX_AUTH_TIMEOUT_SECS))
    })
}

/// Forward only a complete, canonical Tailscale check link. Banners are server-controlled.
fn tailscale_check_url(banner: &str) -> Option<&str> {
    banner.split_ascii_whitespace().find(|word| {
        word.strip_prefix("https://login.tailscale.com/a/")
            .is_some_and(|id| {
                !id.is_empty()
                    && id
                        .bytes()
                        .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_'))
            })
    })
}

// Preserve the server's wording and line breaks in the verification step.
fn display_check_banner(banner: &str) -> String {
    banner
        .trim()
        .chars()
        .take(2048)
        .filter(|&c| {
            matches!(c, '\n' | '\t')
                || (!c.is_control()
                    && !matches!(c, '\u{202a}'..='\u{202e}' | '\u{2066}'..='\u{2069}'))
        })
        .collect()
}

/// Pick the RSA signature hash from what the server advertised in `server-sig-algs`
/// (RFC 8308). `Some(inner)` means the server listed its algorithms and `inner` is
/// authoritative — including `None`, which is an explicit "ssh-rsa only", not a guess.
/// The outer `None` means the server said nothing at all, so we try the modern hash
/// and let the caller retry ssh-rsa if it's refused.
fn choose_rsa_hash(reported: Option<Option<HashAlg>>) -> Option<HashAlg> {
    reported.unwrap_or(Some(HashAlg::Sha256))
}

const KEY_REJECTED: &str = "Public key authentication rejected.";
const SECURITY_KEY_UNSUPPORTED: &str =
    "The key is a FIDO2 security key (such as a YubiKey), which can only sign in through an SSH agent.";
const PASSWORD_REJECTED: &str =
    "Password authentication rejected — check the username and password.";
const KBD_INT_REJECTED: &str =
    "Keyboard-interactive authentication rejected — check the username and password.";
const KBD_INT_MAX_ROUNDS: usize = 8;

fn auth_err(e: russh::Error) -> AppError {
    AppError::caused("Auth failed", &e)
}

fn kbd_int_rejected() -> AppError {
    AppError::coded(ErrorCode::SshPasswordRejected, KBD_INT_REJECTED)
}

/// None on success; otherwise the methods left and whether this one was accepted
/// as a first factor (`partial_success`: the server wants another one).
fn rejected(res: AuthResult) -> Option<(MethodSet, bool)> {
    match res {
        AuthResult::Success => None,
        AuthResult::Failure {
            remaining_methods,
            partial_success,
        } => Some((remaining_methods, partial_success)),
    }
}

const PASSWORD_EXPIRED: &str =
    "The server requires a new password — sign in once from a terminal and change it there.";
const PASSWORD_WORDS: &[&str] = &[
    "password",
    "passwort",
    "mot de passe",
    "пароль",
    "parola",
    "şifre",
    "密码",
    "heslo",
];
// PAM's expired-password flow re-asks the current password before the new one.
const PASSWORD_CHANGE_WORDS: &[&str] = &[
    "new ",
    "retype",
    "again",
    "confirm",
    "current",
    "change",
    "expired",
    "neu",
    "aktuell",
    "nouveau",
    "actuel",
    "нов",
    "текущ",
    "смен",
    "yeni",
    "mevcut",
    "新",
    "当前",
    "nové",
    "současné",
];

// "One-time password" is a code; any other password prompt outranks the code words.
const ONE_TIME_WORDS: &[&str] = &["one-time", "one time", "otp"];
const CODE_WORDS: &[&str] = &[
    "code",
    "passcode",
    "token",
    "authenticator",
    "2fa",
    "two-factor",
    "two factor",
];

enum PromptKind {
    Password,
    PasswordChange,
    Code,
    Other,
}

// `user@host` parts are names, never keywords: "Password for root@otp-relay:".
fn prompt_text(p: &Prompt) -> String {
    p.prompt
        .to_lowercase()
        .split_whitespace()
        .filter(|w| !w.contains('@'))
        .collect::<Vec<_>>()
        .join(" ")
}

fn has_word(text: &str, word: &str) -> bool {
    text.match_indices(word).any(|(i, _)| {
        let before = text[..i].chars().next_back();
        let after = text[i + word.len()..].chars().next();
        !before.is_some_and(char::is_alphanumeric) && !after.is_some_and(char::is_alphanumeric)
    })
}

fn classify_prompt(p: &Prompt) -> PromptKind {
    let text = prompt_text(p);
    let any_word = |words: &[&str]| words.iter().any(|w| has_word(&text, w));
    let one_time = any_word(ONE_TIME_WORDS);
    if !p.echo && !one_time && PASSWORD_WORDS.iter().any(|w| text.contains(w)) {
        return if PASSWORD_CHANGE_WORDS.iter().any(|w| text.contains(w)) {
            PromptKind::PasswordChange
        } else {
            PromptKind::Password
        };
    }
    if one_time || any_word(CODE_WORDS) {
        PromptKind::Code
    } else {
        PromptKind::Other
    }
}

fn unanswerable(p: &Prompt) -> AppError {
    let asked = p.prompt.trim();
    AppError::coded(
        ErrorCode::SshPromptUnanswerable,
        format!("The server asked \"{asked}\", which can't be answered automatically."),
    )
    .with_param("prompt", asked)
}

/// A stored password answers the first password prompt; a second one means it was
/// wrong. Everything else goes to `ask` (the UI), one round at a time, without the
/// answers already filled: those never leave this process.
async fn answer_prompts(
    prompts: &[Prompt],
    name: &str,
    instruction: &str,
    password: Option<&str>,
    sent: &mut bool,
    ask: Option<&AuthAsk>,
) -> Result<Vec<String>, AppError> {
    let mut answers: Vec<Option<String>> = Vec::with_capacity(prompts.len());
    let mut open: Vec<(usize, PromptItem)> = Vec::new();
    for (i, p) in prompts.iter().enumerate() {
        let kind = classify_prompt(p);
        let tag = match kind {
            PromptKind::PasswordChange => {
                return Err(AppError::coded(
                    ErrorCode::SshPasswordExpired,
                    PASSWORD_EXPIRED,
                ))
            }
            PromptKind::Password if std::mem::replace(sent, true) => return Err(kbd_int_rejected()),
            PromptKind::Password => match password {
                Some(pw) => {
                    answers.push(Some(pw.to_owned()));
                    continue;
                }
                None => PromptKindTag::Password,
            },
            PromptKind::Code => PromptKindTag::Code,
            PromptKind::Other => PromptKindTag::Other,
        };
        if ask.is_none() {
            return Err(unanswerable(p));
        }
        answers.push(None);
        open.push((
            i,
            PromptItem {
                text: p.prompt.trim().to_string(),
                echo: p.echo,
                kind: tag,
            },
        ));
    }
    if let (Some(ask), false) = (ask, open.is_empty()) {
        let (slots, items): (Vec<usize>, Vec<PromptItem>) = open.into_iter().unzip();
        let given = ask.ask(name, instruction, items).await?;
        for (slot, answer) in slots.into_iter().zip(given) {
            answers[slot] = Some(answer);
        }
    }
    Ok(answers.into_iter().map(Option::unwrap_or_default).collect())
}

/// Splits key material into the private key and the OpenSSH certificate the
/// keychain appends after it (`ssh-ed25519-cert-v01@openssh.com AAAA…`), if any.
pub(crate) fn split_certificate(material: &str) -> (&str, Option<&str>) {
    let found = material.match_indices('\n').find_map(|(at, _)| {
        let line = material[at + 1..].trim_start();
        line.split_whitespace()
            .next()
            .is_some_and(|algo| algo.ends_with("-cert-v01@openssh.com"))
            .then_some(at)
    });
    match found {
        Some(at) => (&material[..at], Some(material[at + 1..].trim())),
        None => (material, None),
    }
}

/// Whether `material` is a file like `id_ed25519_sk`: a handle to a FIDO2 key, which signs
/// in hardware and can't be reached from here.
fn is_security_key(material: &str) -> bool {
    use russh::keys::Algorithm;
    let (key, _) = split_certificate(material);
    russh::keys::PrivateKey::from_openssh(key.trim()).is_ok_and(|key| {
        matches!(
            key.algorithm(),
            Algorithm::SkEd25519 | Algorithm::SkEcdsaSha2NistP256
        )
    })
}

/// Why a key's certificate did not sign in; reported only if the bare key fails too.
#[derive(Debug, Clone, Copy, PartialEq)]
enum CertificateIssue {
    Foreign,
    Expired(u64),
    Rejected,
}

/// A certificate that does not certify this very key, or has expired, costs no auth attempt.
fn certificate_for(
    text: &str,
    key: &russh::keys::PrivateKey,
) -> Result<russh::keys::Certificate, CertificateIssue> {
    let cert =
        russh::keys::Certificate::from_openssh(text).map_err(|_| CertificateIssue::Foreign)?;
    if cert.public_key() != key.public_key().key_data() {
        return Err(CertificateIssue::Foreign);
    }
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |d| d.as_secs());
    if now >= cert.valid_before() {
        return Err(CertificateIssue::Expired(cert.valid_before()));
    }
    Ok(cert)
}

const CERT_FOREIGN: &str =
    "Public key authentication rejected — the key's certificate is for another key or can't be read.";
const CERT_EXPIRED: &str = "Public key authentication rejected — the key's certificate expired on";
const CERT_REJECTED: &str =
    "Public key authentication rejected — the server refused the key's certificate.";

fn key_rejected(issue: Option<CertificateIssue>) -> AppError {
    match issue {
        None => AppError::coded(ErrorCode::SshKeyRejected, KEY_REJECTED),
        Some(CertificateIssue::Foreign) => {
            AppError::coded(ErrorCode::SshKeyCertificateMismatch, CERT_FOREIGN)
        }
        Some(CertificateIssue::Rejected) => {
            AppError::coded(ErrorCode::SshKeyCertificateRejected, CERT_REJECTED)
        }
        Some(CertificateIssue::Expired(at)) => {
            let at = i64::try_from(at)
                .ok()
                .and_then(|secs| chrono::DateTime::from_timestamp(secs, 0))
                .map_or_else(
                    || at.to_string(),
                    |d| d.format("%Y-%m-%d %H:%M UTC").to_string(),
                );
            AppError::coded(
                ErrorCode::SshKeyCertificateExpired,
                format!("{CERT_EXPIRED} {at}."),
            )
            .with_param("expired", at)
        }
    }
}

/// Only RSA has a choice of signature hash. Ask the server which it accepts
/// (`server-sig-algs`, RFC 8308): dropbear before 2020.79 only supports ssh-rsa.
/// True when the server didn't say: too old for that, it may be too old for
/// rsa-sha2-* as well, and ssh-rsa is worth a second try.
pub(super) async fn rsa_hash<H: client::Handler>(
    handle: &client::Handle<H>,
    algorithm: &russh::keys::Algorithm,
) -> (Option<HashAlg>, bool) {
    if !matches!(algorithm, russh::keys::Algorithm::Rsa { .. }) {
        return (None, false);
    }
    let reported = handle.best_supported_rsa_hash().await.ok().flatten();
    (choose_rsa_hash(reported), reported.is_none())
}

async fn authenticate_key<H: client::Handler>(
    handle: &mut client::Handle<H>,
    username: &str,
    key_str: &str,
    passphrase: Option<&str>,
) -> Result<(AuthResult, Option<CertificateIssue>), AppError> {
    let (key_str, certificate) = split_certificate(key_str);
    let key_pair = Arc::new(
        russh::keys::decode_secret_key(key_str, passphrase)
            .map_err(|e| format!("Invalid private key: {}", e))?,
    );
    let (hash, sha1_too) = rsa_hash(handle, &key_pair.algorithm()).await;

    let signing = PrivateKeyWithHashAlg::new(Arc::clone(&key_pair), hash);

    let mut issue = None;
    if let Some(text) = certificate {
        match certificate_for(text, &key_pair) {
            Ok(cert) => {
                let signed = handle
                    .authenticate_openssh_cert(username, signing.clone(), cert)
                    .await;
                match signed {
                    Ok(res) if res.success() => return Ok((res, None)),
                    _ => issue = Some(CertificateIssue::Rejected),
                }
            }
            Err(skipped) => issue = Some(skipped),
        }
    }

    let mut res = handle
        .authenticate_publickey(username, signing)
        .await
        .map_err(auth_err)?;

    if !res.success() && sha1_too {
        res = handle
            .authenticate_publickey(username, PrivateKeyWithHashAlg::new(key_pair, None))
            .await
            .map_err(auth_err)?;
    }
    Ok((res, issue))
}

// What `ssh` falls back to on `PasswordAuthentication no` + `UsePAM yes` (FreeBSD's default).
async fn authenticate_keyboard_interactive<H: client::Handler>(
    handle: &mut client::Handle<H>,
    username: &str,
    password: Option<&str>,
    ask: Option<&AuthAsk>,
) -> Result<(), AppError> {
    let mut reply = handle
        .authenticate_keyboard_interactive_start(username, None::<String>)
        .await
        .map_err(auth_err)?;
    let mut sent = false;
    for _ in 0..KBD_INT_MAX_ROUNDS {
        let (name, instructions, prompts) = match reply {
            KeyboardInteractiveAuthResponse::Success => return Ok(()),
            KeyboardInteractiveAuthResponse::Failure { .. } => return Err(kbd_int_rejected()),
            KeyboardInteractiveAuthResponse::InfoRequest {
                name,
                instructions,
                prompts,
            } => (name, instructions, prompts),
        };
        let answers =
            answer_prompts(&prompts, &name, &instructions, password, &mut sent, ask).await?;
        reply = handle
            .authenticate_keyboard_interactive_respond(answers)
            .await
            .map_err(auth_err)?;
    }
    Err("Keyboard-interactive authentication gave up: the server kept prompting.".into())
}

/// Key, then password, or keyboard-interactive with the same password when the
/// server has no `password` method. Like `ssh`, a "none" request lists them first.
async fn authenticate_handle_inner<H: client::Handler>(
    handle: &mut client::Handle<H>,
    username: &str,
    password: Option<&str>,
    private_key: Option<&str>,
    passphrase: Option<&str>,
    link: &CheckLink,
    ask: Option<&AuthAsk>,
) -> Result<(), AppError> {
    let Some((mut remaining, _)) =
        rejected(handle.authenticate_none(username).await.map_err(auth_err)?)
    else {
        return Ok(());
    };
    if link.shown() {
        return Err(AppError::coded(
            ErrorCode::SshTailscaleCheckDenied,
            "Tailscale did not approve this SSH session.",
        ));
    }
    if password.is_none() && private_key.is_none() {
        return Err("No authentication method provided".into());
    }
    let mut key_failure = None;
    let mut first_factor = false;
    let security_key = private_key.is_some_and(is_security_key);

    if let Some(key) =
        private_key.filter(|_| !security_key && remaining.contains(&MethodKind::PublicKey))
    {
        let (res, failure) = match super::agent::Choice::parse(key) {
            Some(choice) => {
                let tried = super::agent::authenticate(handle, username, choice, ask).await?;
                (tried.result, tried.failure)
            }
            None => {
                let (res, issue) = authenticate_key(handle, username, key, passphrase).await?;
                (Some(res), key_rejected(issue))
            }
        };
        if let Some(res) = res {
            match rejected(res) {
                None => return Ok(()),
                Some((m, partial)) => (remaining, first_factor) = (m, partial),
            }
        }
        key_failure = (!first_factor).then_some(failure);
    }
    if let Some(pwd) = password.filter(|_| remaining.contains(&MethodKind::Password)) {
        // A password rejected here would fail keyboard-interactive too; trying both
        // doubles the failures fail2ban/sshguard count against the host.
        match rejected(
            handle
                .authenticate_password(username, pwd)
                .await
                .map_err(auth_err)?,
        ) {
            None => return Ok(()),
            Some((m, true)) => (remaining, first_factor) = (m, true),
            Some((_, false)) => {
                return Err(AppError::coded(
                    ErrorCode::SshPasswordRejected,
                    PASSWORD_REJECTED,
                ))
            }
        }
    }
    // Without a password, only a second factor is asked: a lone key rejection stays a rejection.
    if remaining.contains(&MethodKind::KeyboardInteractive) && (password.is_some() || first_factor)
    {
        return authenticate_keyboard_interactive(handle, username, password, ask).await;
    }

    if security_key && remaining.contains(&MethodKind::PublicKey) {
        return Err(AppError::coded(
            ErrorCode::SshSecurityKeyUnsupported,
            SECURITY_KEY_UNSUPPORTED,
        ));
    }
    if let Some(failure) = key_failure {
        return Err(failure);
    }
    let accepted = remaining
        .iter()
        .map(<&str>::from)
        .collect::<Vec<_>>()
        .join(", ");
    Err(AppError::coded(
        ErrorCode::SshNoUsableAuthMethod,
        format!("No usable authentication method — the server only accepts: {accepted}."),
    )
    .with_param("methods", accepted))
}

pub async fn authenticate_handle<H: client::Handler>(
    handle: &mut client::Handle<H>,
    username: &str,
    password: Option<&str>,
    private_key: Option<&str>,
    passphrase: Option<&str>,
    link: CheckLink,
    sink: CheckSink<'_>,
    ask: Option<&AuthAsk>,
    timeout: Duration,
) -> Result<(), AppError> {
    let open = ask.map(AuthAsk::watch_open);
    let auth = authenticate_handle_inner(
        handle,
        username,
        password,
        private_key,
        passphrase,
        &link,
        ask,
    );
    wait_for_auth(auth, link.clone(), sink, open, timeout).await
}

/// Resolves when `open` changes; never when there is nothing to watch.
async fn prompt_toggled(open: &mut Option<watch::Receiver<bool>>) -> bool {
    match open {
        Some(rx) => match rx.changed().await {
            Ok(()) => *rx.borrow_and_update(),
            Err(_) => std::future::pending().await,
        },
        None => std::future::pending().await,
    }
}

async fn wait_for_auth(
    auth: impl std::future::Future<Output = Result<(), AppError>>,
    link: CheckLink,
    sink: CheckSink<'_>,
    mut open: Option<watch::Receiver<bool>>,
    timeout: Duration,
) -> Result<(), AppError> {
    let mut updates = link.0;
    let patient = CHECK_TIMEOUT.max(timeout);
    let deadline = tokio::time::sleep(timeout);
    tokio::pin!(auth, deadline);
    let mut notified = false;
    // A question open for the user gets the same patience as a Tailscale check.
    let mut asking = open.as_mut().is_some_and(|rx| *rx.borrow_and_update());
    if asking {
        deadline
            .as_mut()
            .reset(tokio::time::Instant::now() + patient);
    }
    let result = loop {
        let state = updates.borrow_and_update().clone();
        if !matches!(state, TailscaleAuth::Idle) {
            if let Some(sink) = sink {
                if !notified {
                    deadline
                        .as_mut()
                        .reset(tokio::time::Instant::now() + patient);
                    notified = true;
                }
                let _ = sink.send(state);
            } else if matches!(state, TailscaleAuth::Verify { .. }) {
                return Err(AppError::coded(
                    ErrorCode::SshTailscaleCheckRequired,
                    "Tailscale SSH needs a browser check for this host. Open a terminal to it, \
                     approve the check, then try again.",
                ));
            }
        }
        // Keep the original userauth request pending. Only the server can grant access.
        tokio::select! {
            biased;
            result = &mut auth => break result,
            Ok(()) = updates.changed() => continue,
            now_open = prompt_toggled(&mut open) => {
                asking = now_open;
                let wait = if asking || notified { patient } else { timeout };
                deadline.as_mut().reset(tokio::time::Instant::now() + wait);
                continue;
            }
            () = &mut deadline => {
                if notified {
                    let minutes = patient.as_secs() / 60;
                    break Err(AppError::coded(ErrorCode::SshTailscaleCheckTimeout,
                        format!("Tailscale SSH authentication did not finish within {minutes} minutes."))
                        .with_param("minutes", minutes));
                }
                let seconds = timeout.as_secs();
                break Err(AppError::coded(ErrorCode::SshAuthTimeout,
                    format!("Authentication timed out after {seconds}s — the server accepted the connection \
                             but never answered the authentication request. Some older SSH servers stall \
                             here; try the host's \"Legacy algorithms\" option, or another authentication method. \
                             Slow sign-in backends such as TACACS+ or RADIUS may need a longer authentication \
                             timeout in the host's Advanced settings."))
                    .with_param("seconds", seconds));
            }
        }
    };
    if let Some(sink) = sink.filter(|_| notified) {
        let _ = sink.send(TailscaleAuth::Idle);
    }
    result
}

// Retry transient connect failures: busy/throttling sshd often RSTs new connections.
const CONNECT_MAX_ATTEMPTS: u32 = 3;
const CONNECT_RETRY_BACKOFF_MS: u64 = 300;

/// Platforms with no POSIX shell, named by their banner whatever the login shell:
/// `SSH-2.0-OpenSSH_for_Windows_9.5`, MikroTik's `SSH-2.0-ROSSSH`.
pub(crate) fn platform_from_sshid(sshid: &[u8]) -> Option<&'static str> {
    let id = String::from_utf8_lossy(sshid).to_ascii_lowercase();
    if id.contains("windows") {
        Some("windows")
    } else if id.contains("rosssh") {
        Some("routeros")
    } else {
        None
    }
}

async fn platform_of(sshid: &Mutex<Option<Vec<u8>>>) -> Option<&'static str> {
    sshid.lock().await.as_deref().and_then(platform_from_sshid)
}

fn is_transient_connect_error(e: &russh::Error) -> bool {
    match e {
        russh::Error::IO(io) => proxy::is_transient_io_kind(io.kind()),
        russh::Error::HUP | russh::Error::ConnectionTimeout => true,
        _ => false,
    }
}

#[derive(Debug, Clone, Default)]
pub struct HopRoute {
    pub proxy: Option<ProxySpec>,
    pub knock: Option<KnockSpec>,
}

#[derive(Debug)]
pub enum HopError {
    Knock(KnockError),
    AfterKnock(Box<HopError>),
    Proxy(ProxyError),
    Ssh(russh::Error),
    /// Shown verbatim and never retried; the frontend matches on its text.
    HostKey(String),
    /// A refusal that already carries its code; never retried.
    Coded(AppError),
}

impl From<russh::Error> for HopError {
    fn from(e: russh::Error) -> Self {
        Self::Ssh(e)
    }
}

impl std::fmt::Display for HopError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Knock(e) => write!(f, "{e}"),
            Self::AfterKnock(e) => write!(f, "{e} (after port knock)"),
            Self::Proxy(e) => write!(f, "{e}"),
            Self::Ssh(e) => write!(f, "{e}"),
            Self::HostKey(reason) => f.write_str(reason),
            Self::Coded(e) => write!(f, "{e}"),
        }
    }
}

impl HopError {
    fn is_transient(&self) -> bool {
        match self {
            Self::Knock(_) => false,
            Self::AfterKnock(e) => e.is_transient(),
            Self::Proxy(e) => e.is_transient(),
            Self::Ssh(e) => is_transient_connect_error(e),
            Self::HostKey(_) | Self::Coded(_) => false,
        }
    }

    /// The error for the user: a host-key verdict as is, any other failure as
    /// `<context>: <error>`, coded after its cause (refused, unreachable…).
    pub(crate) fn describe(self, context: &str) -> AppError {
        match self {
            Self::HostKey(reason) => AppError::Msg(reason),
            Self::Coded(e) => e,
            Self::AfterKnock(inner) if matches!(*inner, Self::HostKey(_) | Self::Coded(_)) => {
                inner.describe(context)
            }
            e => AppError::caused(context, &e),
        }
    }
}

/// `user` is who the hop signs in as, for a proxy command's `%r`. The returned
/// `Option<String>` is the proxy's `via` label.
pub(crate) async fn connect_first_hop<H>(
    config: Arc<client::Config>,
    route: &HopRoute,
    host: &str,
    port: u16,
    user: &str,
    handler: H,
) -> Result<(client::Handle<H>, Option<String>), HopError>
where
    H: client::Handler + Send + 'static,
    H::Error: Into<HopError>,
{
    let dialed = knock_and_dial(route, host, port, user).await?;
    let handle = client::connect_stream(config, dialed.stream, handler)
        .await
        .map_err(|e| after_knock(route, e.into()))?;
    Ok((handle, dialed.via))
}

fn after_knock(route: &HopRoute, e: HopError) -> HopError {
    if route.knock.is_some() {
        HopError::AfterKnock(Box::new(e))
    } else {
        e
    }
}

pub(crate) async fn knock_and_dial(
    route: &HopRoute,
    host: &str,
    port: u16,
    user: &str,
) -> Result<proxy::Dialed, HopError> {
    if let Some(spec) = &route.knock {
        knock::knock(spec, route.proxy.as_ref(), host, port)
            .await
            .map_err(HopError::Knock)?;
    }
    dial_through(route, host, port, user)
        .await
        .map_err(|e| after_knock(route, HopError::Proxy(e)))
}

pub(crate) async fn dial_through(
    route: &HopRoute,
    host: &str,
    port: u16,
    user: &str,
) -> Result<proxy::Dialed, proxy::ProxyError> {
    let proxy = route.proxy.as_ref().map(|p| p.signing_in_as(user));
    proxy::dial(proxy.as_ref(), host, port).await
}

pub(crate) fn hop_detail(host: &str, port: u16, suffix: &str, via: Option<&str>) -> String {
    let address = authority(host, port);
    match via {
        Some(v) => format!("{address}{suffix} via {v}"),
        None => format!("{address}{suffix}"),
    }
}

/// The handler is rebuilt each attempt because `connect_stream` consumes it.
pub(crate) async fn connect_first_hop_retrying<H, T>(
    config: &Arc<client::Config>,
    route: &HopRoute,
    host: &str,
    port: u16,
    user: &str,
    max_attempts: u32,
    mut make: impl FnMut() -> (H, T),
) -> Result<(client::Handle<H>, Option<String>, T), HopError>
where
    H: client::Handler + Send + 'static,
    H::Error: Into<HopError>,
{
    let mut attempt = 1;
    loop {
        let (handler, extra) = make();
        match connect_first_hop(Arc::clone(config), route, host, port, user, handler).await {
            Ok((h, via)) => return Ok((h, via, extra)),
            Err(e) if attempt < max_attempts && e.is_transient() => {
                tokio::time::sleep(std::time::Duration::from_millis(
                    CONNECT_RETRY_BACKOFF_MS * attempt as u64,
                ))
                .await;
                attempt += 1;
            }
            Err(e) => return Err(e),
        }
    }
}

pub(crate) async fn connect_first_hop_plain(
    config: &Arc<client::Config>,
    route: &HopRoute,
    known_hosts: &Arc<KnownHostsStore>,
    host: &str,
    port: u16,
    user: &str,
    max_attempts: u32,
) -> Result<(client::Handle<SshClient>, Option<String>, CheckLink), HopError> {
    connect_first_hop_certified(
        config,
        route,
        known_hosts,
        host,
        port,
        user,
        max_attempts,
        || SshClient::linked(host.into(), port, Arc::clone(known_hosts)),
    )
    .await
}

/// Every first hop dials through here, so none skips the certificates an authority asks for.
pub(crate) async fn connect_first_hop_certified<T>(
    config: &Arc<client::Config>,
    route: &HopRoute,
    known_hosts: &Arc<KnownHostsStore>,
    host: &str,
    port: u16,
    user: &str,
    max_attempts: u32,
    make: impl FnMut() -> (SshClient, T),
) -> Result<(client::Handle<SshClient>, Option<String>, T), HopError> {
    let config = hop_config(config, known_hosts, host, port).await;
    connect_first_hop_retrying(&config, route, host, port, user, max_attempts, make).await
}

/// The handshake config for one hop: it asks for a host certificate when an
/// authority is trusted for host:port, and is `config` itself otherwise.
pub(crate) async fn hop_config(
    config: &Arc<client::Config>,
    known_hosts: &KnownHostsStore,
    host: &str,
    port: u16,
) -> Arc<client::Config> {
    if known_hosts.authorities_for(host, port).await.is_empty() {
        return Arc::clone(config);
    }
    Arc::new(with_host_certificates(config))
}

/// Key types whose signatures this client verifies.
pub(crate) fn verifiable_key_type(algorithm: &russh::keys::Algorithm) -> bool {
    use russh::keys::Algorithm;
    matches!(
        algorithm,
        Algorithm::Ed25519 | Algorithm::Ecdsa { .. } | Algorithm::Rsa { .. }
    )
}

fn certifiable(algorithm: &russh::keys::Algorithm) -> bool {
    verifiable_key_type(algorithm) && host_authorities::signature_accepted(algorithm)
}

/// `config` asking for host certificates ahead of plain keys.
fn with_host_certificates(config: &client::Config) -> client::Config {
    let mut preferred = config.preferred.clone();
    preferred.host_key_certificates = preferred
        .key
        .iter()
        .filter(|a| certifiable(a))
        .cloned()
        .collect::<Vec<_>>()
        .into();
    // Every field spelled out, so a field russh adds later is a compile error here, not a silent default.
    client::Config {
        client_id: match &config.client_id {
            russh::SshId::Standard(id) => russh::SshId::Standard(id.clone()),
            russh::SshId::Raw(id) => russh::SshId::Raw(id.clone()),
        },
        limits: config.limits.clone(),
        window_size: config.window_size,
        maximum_packet_size: config.maximum_packet_size,
        channel_buffer_size: config.channel_buffer_size,
        preferred,
        inactivity_timeout: config.inactivity_timeout,
        keepalive_interval: config.keepalive_interval,
        keepalive_max: config.keepalive_max,
        anonymous: config.anonymous,
        gex: config.gex.clone(),
        nodelay: config.nodelay,
    }
}

/// Opens a direct-tcpip channel through `via` and runs `handler`'s handshake over it.
pub(crate) async fn tunnel_hop(
    via: &client::Handle<SshClient>,
    config: &Arc<client::Config>,
    role: &str,
    handler: SshClient,
) -> Result<client::Handle<SshClient>, AppError> {
    let (host, port) = (handler.host.clone(), handler.port);
    let config = hop_config(config, &handler.known_hosts, &host, port).await;
    let channel = via
        .channel_open_direct_tcpip(host.as_str(), port as u32, "127.0.0.1", 0)
        .await
        .map_err(|e| AppError::caused(format!("Failed to open tunnel to {role} {host}"), &e))?;
    client::connect_stream(config, channel.into_stream(), handler)
        .await
        .map_err(|e| e.describe(&format!("SSH handshake with {role} {host} failed")))
}

/// Hops from `first` through each of `jumps`, returning the last hop and the handles it rides on.
async fn chain_jumps(
    first: client::Handle<SshClient>,
    jumps: &[JumpHostConnect],
    config: &Arc<client::Config>,
    known_hosts: &Arc<KnownHostsStore>,
    sink: CheckSink<'_>,
    ask: Option<&AuthAsk>,
    mut reached: impl FnMut(String),
) -> Result<
    (
        client::Handle<SshClient>,
        Vec<Arc<client::Handle<SshClient>>>,
    ),
    AppError,
> {
    let mut current = first;
    let mut passed = Vec::new();
    for (i, jump) in jumps.iter().enumerate() {
        // `jumps` starts at the second jump host: the first one is index 0.
        let hop_ask = ask.map(|a| a.for_hop(jump.hop(i + 1)));
        let next = jump
            .reach_through(&current, config, known_hosts, sink, hop_ask.as_ref())
            .await?;
        passed.push(Arc::new(std::mem::replace(&mut current, next)));
        reached(hop_detail(
            &jump.host,
            jump.port,
            &format!(" (jump {})", i + 2),
            None,
        ));
    }
    Ok((current, passed))
}

/// Dials and signs in to every jump host in turn; `reached` hears each hop.
pub(crate) async fn connect_jumps(
    jumps: &[JumpHostConnect],
    config: &Arc<client::Config>,
    route: &HopRoute,
    known_hosts: &Arc<KnownHostsStore>,
    max_attempts: u32,
    sink: CheckSink<'_>,
    ask: Option<&AuthAsk>,
    mut reached: impl FnMut(String),
) -> Result<
    (
        client::Handle<SshClient>,
        Vec<Arc<client::Handle<SshClient>>>,
    ),
    AppError,
> {
    let Some((first, rest)) = jumps.split_first() else {
        return Err("No jump hosts to connect through".into());
    };
    let (mut handle, via, link) = first
        .connect_first(config, route, known_hosts, max_attempts)
        .await?;
    reached(hop_detail(
        &first.host,
        first.port,
        " (jump 1)",
        via.as_deref(),
    ));
    let first_ask = ask.map(|a| a.for_hop(first.hop(0)));
    first
        .authenticate(&mut handle, link, sink, first_ask.as_ref())
        .await?;
    chain_jumps(handle, rest, config, known_hosts, sink, ask, reached).await
}

impl JumpHostConnect {
    /// This jump host as the machine asking, `index` counted from the first jump host.
    pub(crate) fn hop(&self, index: usize) -> Hop {
        Hop {
            host: self.host.clone(),
            port: self.port,
            jump_index: Some(index),
        }
    }

    pub(crate) async fn connect_first(
        &self,
        config: &Arc<client::Config>,
        route: &HopRoute,
        known_hosts: &Arc<KnownHostsStore>,
        max_attempts: u32,
    ) -> Result<(client::Handle<SshClient>, Option<String>, CheckLink), AppError> {
        connect_first_hop_plain(
            config,
            route,
            known_hosts,
            &self.host,
            self.port,
            &self.username,
            max_attempts,
        )
        .await
        .map_err(|e| self.failed(e.describe(&format!("Jump host {} connection failed", self.host))))
    }

    /// Names this hop beside the code, so the translation says which machine failed.
    fn failed(&self, e: AppError) -> AppError {
        e.with_param("jumpHost", &self.host)
    }

    pub(crate) async fn authenticate(
        &self,
        handle: &mut client::Handle<SshClient>,
        link: CheckLink,
        sink: CheckSink<'_>,
        ask: Option<&AuthAsk>,
    ) -> Result<(), String> {
        authenticate_handle(
            handle,
            &self.username,
            self.password.as_deref(),
            self.private_key.as_deref(),
            self.passphrase.as_deref(),
            link,
            sink,
            ask,
            auth_timeout(self.auth_timeout_secs),
        )
        .await
        .map_err(|e| format!("Jump host {} auth failed: {e}", self.host))
    }

    pub(crate) async fn reach_through(
        &self,
        via: &client::Handle<SshClient>,
        config: &Arc<client::Config>,
        known_hosts: &Arc<KnownHostsStore>,
        sink: CheckSink<'_>,
        ask: Option<&AuthAsk>,
    ) -> Result<client::Handle<SshClient>, AppError> {
        let (handler, link) =
            SshClient::linked(self.host.clone(), self.port, Arc::clone(known_hosts));
        let mut handle = tunnel_hop(via, config, "jump host", handler)
            .await
            .map_err(|e| self.failed(e))?;
        self.authenticate(&mut handle, link, sink, ask).await?;
        Ok(handle)
    }
}

async fn authenticate_terminal(
    handle: &mut client::Handle<SshClient>,
    sshid: &Mutex<Option<Vec<u8>>>,
    username: &str,
    password: Option<&str>,
    private_key: Option<&str>,
    passphrase: Option<&str>,
    netbird_token: Option<&str>,
    link: CheckLink,
    sink: CheckSink<'_>,
    ask: Option<&AuthAsk>,
    timeout: Duration,
) -> Result<(), AppError> {
    let jwt = sshid
        .lock()
        .await
        .as_deref()
        .is_some_and(super::netbird::requires_jwt);
    match (jwt, netbird_token) {
        (true, Some(token)) => super::netbird::authenticate(handle, username, token).await,
        (true, None) => Err(super::netbird::required()),
        (false, _) => {
            authenticate_handle(
                handle,
                username,
                password,
                private_key,
                passphrase,
                link,
                sink,
                ask,
                timeout,
            )
            .await
        }
    }
}

/// Where a terminal dials and how it signs in.
pub struct DialTarget {
    pub host: String,
    pub port: u16,
    pub username: String,
    pub password: Option<String>,
    pub private_key: Option<String>,
    pub passphrase: Option<String>,
    pub jump_hosts: Vec<JumpHostConnect>,
    pub route: HopRoute,
    pub legacy_algorithms: bool,
    pub auth_timeout: Duration,
}

/// Tabs share a connection only when this digest matches: same host entry, target, credentials,
/// route and agent forwarding. Secrets only ever enter it hashed, and it stays in memory.
pub fn share_key(connection_id: &str, target: &DialTarget, agent_forwarding: bool) -> String {
    use sha2::{Digest, Sha256};
    let mut hasher = Sha256::new();
    // Every field length-prefixed, so no two different targets can run together.
    let mut field = |value: Option<&str>| match value {
        None => hasher.update([0u8]),
        Some(v) => {
            hasher.update([1u8]);
            hasher.update((v.len() as u64).to_le_bytes());
            hasher.update(v.as_bytes());
        }
    };
    let port = target.port.to_string();
    for value in [
        Some(connection_id),
        Some(target.host.as_str()),
        Some(port.as_str()),
        Some(target.username.as_str()),
        target.password.as_deref(),
        target.private_key.as_deref(),
        target.passphrase.as_deref(),
    ] {
        field(value);
    }
    let hops = target.jump_hosts.len().to_string();
    field(Some(hops.as_str()));
    for hop in &target.jump_hosts {
        let hop_port = hop.port.to_string();
        for value in [
            Some(hop.host.as_str()),
            Some(hop_port.as_str()),
            Some(hop.username.as_str()),
            hop.password.as_deref(),
            hop.private_key.as_deref(),
            hop.passphrase.as_deref(),
        ] {
            field(value);
        }
    }
    let proxy = proxy_identity(target.route.proxy.as_ref());
    for value in &proxy {
        field(value.as_deref());
    }
    field(Some(if target.legacy_algorithms {
        "legacy"
    } else {
        ""
    }));
    field(Some(if agent_forwarding { "agent" } else { "" }));
    hasher
        .finalize()
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect()
}

/// The proxy fields a shared connection depends on, password included.
fn proxy_identity(spec: Option<&crate::proxy::ProxySpec>) -> Vec<Option<String>> {
    use crate::proxy::ProxySpec as P;
    let endpoint = |kind: &str, ep: &crate::proxy::ProxyEndpoint| {
        vec![
            Some(kind.to_string()),
            Some(ep.host.clone()),
            Some(ep.port.to_string()),
            ep.username.clone(),
            ep.password.clone(),
        ]
    };
    match spec {
        None => vec![None],
        Some(P::Direct) => vec![Some("direct".into())],
        Some(P::System) => vec![Some("system".into())],
        Some(P::Socks5(ep)) => endpoint("socks5", ep),
        Some(P::Http(ep)) => endpoint("http", ep),
        Some(P::Https(ep)) => endpoint("https", ep),
        Some(P::Command { command, .. }) => vec![Some("command".into()), Some(command.clone())],
    }
}

/// The error a reattach gets when its multiplexer session is gone from the host.
pub const SESSION_ENDED: &str = "SESSION_ENDED";

/// How long a joining tab waits for a shell channel before dialing its own connection.
pub const JOIN_OPEN_WITHIN: std::time::Duration = std::time::Duration::from_secs(5);

/// The steps a tab on a shared connection shows: no dial and no sign-in of its own.
pub fn emit_shared_step(app: &AppHandle, session_id: &str, host: &str, port: u16) {
    emit_step(
        app,
        session_id,
        SshStep::TcpConnected,
        hop_detail(host, port, " (shared connection)", None),
    );
}

/// Quotes a value for the persistent wrappers, which embed their inner command in a double-quoted
/// assignment: one the outer shell would expand is dropped rather than mangled.
fn embeddable_arg(value: Option<String>) -> Option<String> {
    value
        .filter(|v| !v.is_empty() && !v.contains(['"', '$', '`', '\\', '\n', '\r']))
        .map(|v| crate::ssh::exec::shell_quote(&v))
}

/// How the terminal on a signed-in connection starts.
#[derive(Clone)]
pub struct TerminalOptions {
    pub env_vars: Vec<(String, String)>,
    pub agent_forwarding: bool,
    pub pre_command: Option<String>,
    /// Login scripts are armed, or a pre-command is set, so a persistent dial needs
    /// to know whether it creates a shell or attaches to an existing multiplexer session.
    pub need_fresh_shell: bool,
    pub shell_integration: bool,
    pub persist: bool,
    pub restore: bool,
    pub attach_only: bool,
    pub pty_cols: u32,
    pub pty_rows: u32,
    pub initial_cwd: Option<String>,
    pub start_notice: Option<String>,
    pub terminal_colors: Option<crate::ssh::control_mode::TerminalColors>,
    pub detached_ttl_secs: Option<u64>,
}

pub async fn connect(
    app: AppHandle,
    session_id: String,
    target: &DialTarget,
    known_hosts: Arc<KnownHostsStore>,
    pending_conflicts: Arc<PendingConflicts>,
    pending_prompts: Arc<PendingPrompts>,
    keepalive_interval_secs: u64,
    keepalive_max: usize,
    on_verification: Option<tauri::ipc::Channel<TailscaleAuth>>,
    netbird: Option<super::netbird::Login>,
    container: Option<super::channel_io::ContainerTarget>,
    terminal: TerminalOptions,
) -> Result<ConnectedSession, AppError> {
    let DialTarget {
        host,
        port,
        username,
        password,
        private_key,
        passphrase,
        jump_hosts,
        route,
        legacy_algorithms,
        auth_timeout,
    } = target;
    let (host, port, username, legacy_algorithms) =
        (host.as_str(), *port, username.as_str(), *legacy_algorithms);
    let (password, private_key, passphrase) = (
        password.as_deref(),
        private_key.as_deref(),
        passphrase.as_deref(),
    );
    let agent_forwarding = terminal.agent_forwarding;
    let config = Arc::new(client_config(
        keepalive_interval_secs,
        keepalive_max,
        legacy_algorithms,
    ));

    // Build the chain: jump_hosts[0] → jump_hosts[1] → ... → final host
    // Each hop opens a direct-tcpip channel to the next host, layering SSH over it.
    let mut jump_handles: Vec<Arc<client::Handle<SshClient>>> = Vec::new();

    let sink = on_verification.as_ref();
    let asker = AuthAsk::via_app(
        app.clone(),
        "ssh-auth-prompt",
        session_id.clone(),
        Hop::target(host, port),
        pending_prompts,
    );
    let netbird_pin = netbird
        .as_ref()
        .map(|login| super::netbird::pin(&login.settings))
        .transpose()?;
    let make_final_client = || {
        let client = SshClient {
            conflict_prompt: Some(ConflictPrompt::via_app(
                app.clone(),
                "ssh-host-key-conflict",
                session_id.clone(),
                Arc::clone(&pending_conflicts),
            )),
            netbird_pin,
            agent_forwarding,
            ..SshClient::new(host.to_owned(), port, Arc::clone(&known_hosts))
        };
        let routes = Arc::clone(&client.remote_routes);
        let sshid = Arc::clone(&client.remote_sshid);
        let link = client.check_link();
        let news = client.host_key_news();
        (client, (routes, sshid, link, news))
    };

    if let Some(spec) = &route.knock {
        emit_step(
            &app,
            &session_id,
            SshStep::Knocking,
            spec.steps.len().to_string(),
        );
    }

    // A NetBird peer drops unauthenticated connections after a minute, so a device flow
    // that outlasts it dials again with the token.
    let mut netbird_token: Option<zeroize::Zeroizing<String>> = None;
    let (final_handle, final_routes, final_sshid, final_news) = loop {
        jump_handles.clear();
        let (mut final_handle, (final_routes, final_sshid, final_link, final_news)) =
            if jump_hosts.is_empty() {
                let (h, via, slots) = connect_first_hop_certified(
                    &config,
                    route,
                    &known_hosts,
                    host,
                    port,
                    username,
                    CONNECT_MAX_ATTEMPTS,
                    &make_final_client,
                )
                .await
                .map_err(|e| e.describe("Connection failed"))?;
                emit_step(
                    &app,
                    &session_id,
                    SshStep::TcpConnected,
                    hop_detail(host, port, "", via.as_deref()),
                );
                (h, slots)
            } else {
                let (current_handle, passed) = connect_jumps(
                    jump_hosts,
                    &config,
                    route,
                    &known_hosts,
                    CONNECT_MAX_ATTEMPTS,
                    sink,
                    Some(&asker),
                    |detail| emit_step(&app, &session_id, SshStep::TcpConnected, detail),
                )
                .await?;
                jump_handles.extend(passed);

                let (final_client, slots) = make_final_client();
                let h = tunnel_hop(&current_handle, &config, "final host", final_client).await?;

                jump_handles.push(Arc::new(current_handle));
                emit_step(
                    &app,
                    &session_id,
                    SshStep::TcpConnected,
                    authority(host, port),
                );
                (h, slots)
            };

        emit_step(
            &app,
            &session_id,
            SshStep::Handshake,
            "Negotiating encryption",
        );
        emit_step(
            &app,
            &session_id,
            SshStep::Authenticating,
            format!("as {}", username),
        );
        let mut auth = authenticate_terminal(
            &mut final_handle,
            &final_sshid,
            username,
            password,
            private_key,
            passphrase,
            netbird_token.as_deref().map(String::as_str),
            final_link,
            sink,
            Some(&asker),
            *auth_timeout,
        )
        .await;
        let sign_in = match (&auth, &netbird) {
            (Err(e), Some(login))
                if netbird_token.is_none()
                    && e.code() == Some(ErrorCode::SshNetbirdSsoRequired) =>
            {
                Some(login)
            }
            _ => None,
        };
        if let Some(login) = sign_in {
            let token = netbird_token.insert(login.sign_in().await?);
            if final_handle.is_closed() {
                continue;
            }
            auth = super::netbird::authenticate(&mut final_handle, username, token.as_str()).await;
            if auth.is_err() && final_handle.is_closed() {
                continue;
            }
        }
        auth?;
        break (final_handle, final_routes, final_sshid, final_news);
    };

    let platform = platform_of(&final_sshid).await;
    let link = super::session::Link {
        handle: Arc::new(final_handle),
        jump_handles,
        remote_routes: final_routes,
        platform,
    };
    if let Some(target) = container {
        let (machine, command) = target.shell(platform);
        emit_step(&app, &session_id, SshStep::OpeningShell, "Requesting PTY");
        let io = crate::ssh::channel_io::open_pty_exec(
            &app,
            &session_id,
            &link.handle,
            &command,
            terminal.pty_cols,
            terminal.pty_rows,
        )
        .await?;
        return Ok(link.session(io, machine));
    }
    tokio::spawn(update_host_keys(
        Arc::clone(&link.handle),
        final_news,
        Arc::clone(&known_hosts),
        host.to_owned(),
        port,
    ));
    open_terminal(app, session_id, link, terminal, None).await
}

/// Opens the login shell of a new terminal on an SSH connection that is already
/// signed in: a fresh one from [`connect`], or one another tab of the host shares.
pub async fn open_terminal(
    app: AppHandle,
    session_id: String,
    link: super::session::Link,
    terminal: TerminalOptions,
    open_within: Option<std::time::Duration>,
) -> Result<ConnectedSession, AppError> {
    let TerminalOptions {
        env_vars,
        agent_forwarding,
        pre_command,
        need_fresh_shell,
        shell_integration,
        persist,
        restore,
        attach_only,
        pty_cols,
        pty_rows,
        initial_cwd,
        start_notice,
        terminal_colors,
        detached_ttl_secs,
    } = terminal;
    let terminal_colors =
        terminal_colors.filter(crate::ssh::control_mode::TerminalColors::is_valid);
    let super::session::Link {
        handle,
        jump_handles,
        remote_routes: final_routes,
        platform,
    } = link;
    let final_handle = &*handle;
    // The bootstraps and env injection below are POSIX shell; without one they leave a blank terminal.
    let posix_shell = platform.is_none();
    let shell_integration = shell_integration && posix_shell;
    let persist = persist && posix_shell;
    let restore = restore && posix_shell;

    // Attach-only (reconnect/join): verify the multiplexer session still exists
    // before attaching — attaching never creates, so a dead session must fail
    // fast with the stable SESSION_ENDED error the frontend tears down on. An
    // inconclusive probe (timeout, channel failure) falls through to the attach,
    // whose own guard exits if the session is truly gone.
    let mut attach_only = attach_only;
    let mut fresh_shell = !persist;
    if persist {
        let key = crate::shell_integration::tmux_session_key(&session_id);
        if attach_only {
            let state = persistent_session_state(final_handle, &key).await;
            match &state {
                Some(PersistentSession::Gone) => return Err(SESSION_ENDED.into()),
                // A shell created now would die with the host.
                Some(PersistentSession::HostStopping) => {
                    return Err("The server is shutting down.".into())
                }
                // A host without tmux/screen never had anything to attach to: reconnect
                // with a fresh shell, as a non-persistent session does.
                Some(PersistentSession::NoMultiplexer) => attach_only = false,
                _ => {}
            }
            fresh_shell = fresh_shell_after_probe(persist, attach_only, state);
        } else if need_fresh_shell {
            // `new-session -A` attaches when the multiplexer session exists, otherwise
            // creates one. Skip the probe entirely for sessions with neither login
            // scripts nor a pre-command.
            let state = persistent_session_state(final_handle, &key).await;
            fresh_shell = fresh_shell_after_probe(persist, attach_only, state);
        }
    }

    // Open channel + shell
    emit_step(&app, &session_id, SshStep::OpeningShell, "Requesting PTY");

    let open = final_handle.channel_open_session();
    let channel = match open_within {
        Some(limit) => tokio::time::timeout(limit, open)
            .await
            .map_err(|_| "Timed out opening a channel".to_string())?,
        None => open.await,
    }
    .map_err(|e| format!("Failed to open channel: {}", e))?;

    channel
        .request_pty(false, "xterm-256color", pty_cols, pty_rows, 0, 0, &[])
        .await
        .map_err(|e| format!("PTY request failed: {}", e))?;

    if agent_forwarding {
        channel
            .agent_forward(false)
            .await
            .map_err(|e| format!("Agent forwarding request failed: {}", e))?;
    }

    // Workspace restore of a persistent session: replay the multiplexer's
    // scrollback history (tmux or screen) into the frontend terminal BEFORE the
    // attach below redraws the live screen. Runs on its own exec channel;
    // ordering is guaranteed because the shell channel hasn't been exec'd yet.
    // If the multiplexer or session is gone (host rebooted), the capture is
    // empty and we skip.
    if restore && persist {
        let key = crate::shell_integration::tmux_session_key(&session_id);
        let capture = crate::shell_integration::capture_history_command(&key, pty_rows);
        if let Ok(cap_channel) = final_handle.channel_open_session().await {
            if let Some((history, _)) =
                exec_collect(cap_channel, &capture, std::time::Duration::from_secs(5)).await
            {
                if !history.iter().all(|b| b.is_ascii_whitespace())
                    && !history
                        .starts_with(crate::shell_integration::CONTROL_MODE_MARKER.as_bytes())
                {
                    // capture-pane emits bare LF; the PTY-less exec channel
                    // does no ONLCR translation, so normalize for xterm.
                    let mut out: Vec<u8> =
                        Vec::with_capacity(history.len() + (pty_rows as usize) * 2);
                    for b in history {
                        if b == b'\n' {
                            out.push(b'\r');
                        }
                        out.push(b);
                    }
                    // Scroll the history fully into xterm's scrollback so the
                    // attach redraw below paints a clean viewport.
                    for _ in 0..pty_rows {
                        out.extend_from_slice(b"\r\n");
                    }
                    crate::terminal_output::emit_output(&app, &session_id, &out);
                }
            }
        }
    }

    // `cd` into the starting directory from inside the exec'd command rather than
    // by writing to the shell's stdin: no line in the scrollback, no entry in the
    // shell's history, and no race with the shell (or the multiplexer) coming up.
    let cd_prefix = embeddable_arg(initial_cwd)
        .map(|p| format!("cd {p} 2>/dev/null; "))
        .unwrap_or_default();
    // Printed by the new shell itself: a multiplexer's first redraw wipes anything shown earlier.
    let start_prefix = embeddable_arg(start_notice.map(|n| format!("--- {n} ---")))
        .map(|n| format!("{cd_prefix}echo {n}; "))
        .unwrap_or_else(|| cd_prefix.clone());

    // When shell integration is enabled we replace the standard shell channel
    // request with an exec of our wrapper script. The wrapper detects the
    // remote $SHELL and execs into it with OSC 7 emission already hooked
    // (writes a temp rcfile under /tmp). Falling back to request_shell keeps
    // the historical behavior available via the setting.
    let exec_cmd = if shell_integration {
        let inner = crate::shell_integration::ssh_exec_command(&start_prefix);
        Some(if persist {
            let key = crate::shell_integration::tmux_session_key(&session_id);
            if attach_only {
                crate::shell_integration::persistent_attach_command(&key)
            } else {
                crate::shell_integration::persistent_exec_command(&key, &inner)
            }
        } else {
            inner
        })
    } else if persist {
        // Persistence without shell integration: bare login shell. `inner` must
        // have no double quotes (embedded in the multiplexer's quoted command),
        // so SHELL is left unquoted. MOTD runs inside the inner so tmux's redraw
        // on attach doesn't wipe it.
        let key = crate::shell_integration::tmux_session_key(&session_id);
        let inner = format!(
            "{}{}; exec ${{SHELL:-/bin/sh}} -l",
            start_prefix,
            crate::shell_integration::MOTD_PREAMBLE
        );
        Some(if attach_only {
            crate::shell_integration::persistent_attach_command(&key)
        } else {
            crate::shell_integration::persistent_exec_command(&key, &inner)
        })
    } else {
        None
    };

    // dropbear aborts the whole connection with "String too long" once an SSH
    // string passes its 9000-byte MAX_STRING_LEN, which reads as a hang right
    // after authentication rather than an error (#85). Servers that small are
    // better served by a plain shell than by a session that never opens.
    let exec_cmd = exec_cmd.filter(|c| c.len() <= crate::shell_integration::MAX_EXEC_COMMAND_LEN);
    // A plain `request_shell` has nowhere to carry the prefix, so it goes in over
    // stdin below instead.
    let cd_over_stdin = exec_cmd.is_none() && !cd_prefix.is_empty();
    let wrapped = persist && exec_cmd.is_some();
    match exec_cmd {
        Some(cmd) => channel
            .exec(false, cmd.as_bytes())
            .await
            .map_err(|e| format!("Shell exec failed: {}", e))?,
        None => channel
            .request_shell(false)
            .await
            .map_err(|e| format!("Shell request failed: {}", e))?,
    }

    let (read_half, write_half) = channel.split();

    let mut startup = String::new();
    if posix_shell {
        startup.push_str(&crate::ssh::env_handoff::startup_input(final_handle, &env_vars).await);
        // Before pre_command: a host command that changes directory itself must win.
        if cd_over_stdin {
            startup.push_str(&format!("{}\n", cd_prefix.trim_end()));
        }
    }
    append_pre_command(&mut startup, fresh_shell, pre_command.as_deref());

    let control = if wrapped {
        crate::ssh::control_mode::ControlSession::new(
            crate::shell_integration::tmux_session_key(&session_id),
            pty_cols,
            pty_rows,
            terminal_colors.clone(),
        )
    } else {
        crate::ssh::control_mode::ControlSession::raw()
    };
    let osc7_seen = control.osc7_flag();

    // Multiplexers keep the shell's OSC 7 for themselves (control mode passes it
    // through once the shell emits one), so poll the pane's cwd until then.
    let tab_closed = tokio_util::sync::CancellationToken::new();
    if persist {
        let poll_handle = Arc::clone(&handle);
        let poll_app = app.clone();
        let poll_stop = tab_closed.clone();
        let key = crate::shell_integration::tmux_session_key(&session_id);
        spawn_exec(
            Arc::clone(&handle),
            crate::shell_integration::persistent_legacy_setup_command(
                &key,
                terminal_colors.as_ref(),
            ),
            std::time::Duration::from_secs(30),
        );
        spawn_exec(
            Arc::clone(&handle),
            crate::shell_integration::persistent_ttl_command(&key, detached_ttl_secs),
            std::time::Duration::from_secs(30),
        );
        let cwd_cmd = crate::shell_integration::cwd_probe_command(&key);
        let cwd_event = format!("ssh-cwd-{}", session_id);
        tokio::spawn(async move {
            let mut interval = tokio::time::interval(std::time::Duration::from_secs(2));
            let mut last: Option<String> = None;
            let mut backoff = crate::ssh::exec::OpenBackoff::default();
            loop {
                interval.tick().await;
                // Stops with this tab, not with the connection, which other tabs may share.
                if poll_stop.is_cancelled()
                    || poll_handle.is_closed()
                    || osc7_seen.load(std::sync::atomic::Ordering::Relaxed)
                {
                    break;
                }
                if !backoff.ready() {
                    continue;
                }
                let channel = match poll_handle.channel_open_session().await {
                    Ok(c) => c,
                    Err(e) => {
                        backoff.missed("cwd probe", &e);
                        continue;
                    }
                };
                backoff.opened();
                let Some((out, _)) =
                    exec_collect(channel, &cwd_cmd, std::time::Duration::from_secs(3)).await
                else {
                    continue;
                };
                let path = String::from_utf8_lossy(&out).trim().to_string();
                if crate::shell_integration::is_live_probe_cwd(&path)
                    && Some(&path) != last.as_ref()
                {
                    let _ = poll_app.emit(&cwd_event, path.clone());
                    last = Some(path);
                }
            }
        });
    }

    let io = crate::ssh::channel_io::spawn_channel_io_split(
        app,
        &session_id,
        read_half,
        write_half,
        control,
        wrapped.then(|| {
            (
                Arc::clone(&handle),
                crate::shell_integration::tmux_session_key(&session_id),
            )
        }),
    );
    if !startup.is_empty() {
        let _ = io
            .input_tx
            .send(SessionInput::Data(startup.into_bytes()))
            .await;
    }
    if persist {
        // The tab's I/O task drops its input when the tab shuts down.
        let input = io.input_tx.clone();
        tokio::spawn(async move {
            input.closed().await;
            tab_closed.cancel();
        });
    }

    Ok(ConnectedSession {
        handle,
        input_tx: io.input_tx,
        shutdown_tx: io.shutdown_tx,
        persist,
        jump_handles,
        remote_routes: final_routes,
        machine: None,
        platform,
        share_key: None,
        fresh_shell,
    })
}

const HOST_KEYS_WAIT: std::time::Duration = std::time::Duration::from_secs(10);

/// OpenSSH's UpdateHostKeys, only over a session whose key was trusted before this connect.
async fn update_host_keys<H: client::Handler>(
    handle: Arc<client::Handle<H>>,
    mut news: HostKeyNews,
    known_hosts: Arc<KnownHostsStore>,
    host: String,
    port: u16,
) {
    let Ok(Ok(keys)) =
        tokio::time::timeout(HOST_KEYS_WAIT, news.announced.wait_for(Option::is_some))
            .await
            .map(|r| r.map(|k| k.clone().unwrap_or_default()))
    else {
        return;
    };
    let Some(session_fp) = news.known_session.get().cloned() else {
        return;
    };
    let typed: Vec<(String, String)> = keys
        .iter()
        .map(|k| {
            let fp = k.fingerprint(HashAlg::Sha256).to_string();
            (fp, k.algorithm().as_str().to_string())
        })
        .collect();
    let announced: Vec<String> = typed.iter().map(|(fp, _)| fp.clone()).collect();
    let unknown = known_hosts.unlearned(&host, port, &announced).await;
    let new_keys: Vec<(russh::keys::PublicKey, String)> = keys
        .into_iter()
        .zip(announced.iter().cloned())
        .filter(|(k, fp)| verifiable_key_type(&k.algorithm()) && unknown.contains(fp))
        .take(crate::known_hosts::MAX_LIVE_HOST_KEYS)
        .collect();
    if !new_keys.is_empty() {
        let proof = handle
            .hostkeys_prove(new_keys.iter().map(|(k, _)| k.clone()).collect())
            .await;
        if let Err(e) = proof {
            log::warn!("{host}:{port}: announced host keys not proven, nothing changed: {e}");
            return;
        }
    }
    let proven: Vec<String> = new_keys.into_iter().map(|(_, fp)| fp).collect();
    let (added, retired) = known_hosts
        .update_host_keys(&host, port, &session_fp, &announced, &proven)
        .await;
    known_hosts.note_key_types(&host, port, &typed).await;
    if added + retired > 0 {
        log::info!("{host}:{port}: host keys updated, {added} learned, {retired} retired");
    }
}

/// `keepalive_interval_secs == 0` disables keepalive.
pub fn client_config(
    keepalive_interval_secs: u64,
    keepalive_max: usize,
    legacy_algorithms: bool,
) -> client::Config {
    client::Config {
        keepalive_interval: (keepalive_interval_secs > 0)
            .then(|| std::time::Duration::from_secs(keepalive_interval_secs)),
        keepalive_max,
        preferred: if legacy_algorithms {
            legacy_preferred()
        } else {
            Default::default()
        },
        gex: group_exchange_sizes(),
        ..Default::default()
    }
}

/// OpenSSH's minimum and maximum. russh asks for at least 3072 bits by default and drops a server that
/// answers with 2048, as many switches do, although it takes the fixed 2048-bit group 14.
fn group_exchange_sizes() -> client::GexParams {
    client::GexParams::new(2048, 8192, 8192).expect("a valid range")
}

/// A one-shot connection and the platform its banner names.
pub type Authenticated = (client::Handle<SshClient>, Option<&'static str>);

/// One-shot connect + auth for headless commands (no PTY, no jump hosts).
pub async fn connect_authenticated(
    known_hosts: Arc<KnownHostsStore>,
    host: &str,
    port: u16,
    username: &str,
    password: Option<&str>,
    private_key: Option<&str>,
    passphrase: Option<&str>,
    legacy_algorithms: bool,
    route: &HopRoute,
    auth_timeout: Duration,
) -> Result<Authenticated, String> {
    let config = Arc::new(client_config(
        0,
        client::Config::default().keepalive_max,
        legacy_algorithms,
    ));
    let (mut handle, _via, (sshid, link)) = connect_first_hop_certified(
        &config,
        route,
        &known_hosts,
        host,
        port,
        username,
        1,
        || {
            let c = SshClient::new(host.into(), port, Arc::clone(&known_hosts));
            let slots = (Arc::clone(&c.remote_sshid), c.check_link());
            (c, slots)
        },
    )
    .await
    .map_err(|e| e.describe("Connection failed"))?;
    authenticate_handle(
        &mut handle,
        username,
        password,
        private_key,
        passphrase,
        link,
        None,
        None,
        auth_timeout,
    )
    .await?;
    Ok((handle, platform_of(&sshid).await))
}

/// russh's safe defaults plus legacy/weak algorithms appended (OpenSSH `+algo`
/// semantics): strong algorithms still negotiate first, but old devices — e.g.
/// legacy Cisco IOS that only offers `diffie-hellman-group1-sha1` / `3des-cbc`
/// / `hmac-sha1` — can still connect. `ssh-rsa` host keys are already accepted
/// by russh's default, so only kex/cipher/mac need extending here.
fn legacy_preferred() -> russh::Preferred {
    use russh::{cipher, kex, mac};

    let base = russh::Preferred::DEFAULT;

    // None of these are present in russh's safe defaults, so plain appends keep
    // the secure-first ordering without duplicates.
    let mut kex_algos = base.kex.to_vec();
    // Group 14 goes before the group exchange: in that one, an old device may answer with
    // 1024 bits, which ends the connection, while it can do the fixed 2048-bit group.
    kex_algos.extend([kex::DH_G14_SHA1, kex::DH_GEX_SHA1, kex::DH_G1_SHA1]);

    let mut ciphers = base.cipher.to_vec();
    ciphers.extend([
        cipher::AES_256_CBC,
        cipher::AES_192_CBC,
        cipher::AES_128_CBC,
        cipher::TRIPLE_DES_CBC,
    ]);

    let mut macs = base.mac.to_vec();
    macs.extend([mac::HMAC_SHA1_ETM, mac::HMAC_SHA1]);

    russh::Preferred {
        kex: kex_algos.into(),
        cipher: ciphers.into(),
        mac: macs.into(),
        key: base.key,
        host_key_certificates: base.host_key_certificates,
        compression: base.compression,
    }
}

/// Whether turning on legacy algorithms would give `kind` a match among `theirs`.
pub(crate) fn legacy_algorithms_match(kind: &russh::AlgorithmKind, theirs: &[String]) -> bool {
    use russh::AlgorithmKind as K;
    let legacy = legacy_preferred();
    let ours: Vec<&str> = match kind {
        K::Kex => legacy.kex.iter().map(AsRef::as_ref).collect(),
        K::Cipher => legacy.cipher.iter().map(AsRef::as_ref).collect(),
        K::Mac => legacy.mac.iter().map(AsRef::as_ref).collect(),
        K::Key | K::Compression => return false,
    };
    theirs.iter().any(|t| ours.contains(&t.as_str()))
}

/// `theirs` without the protocol markers a KEX list carries beside real algorithms.
pub(crate) fn offered_algorithms(theirs: &[String]) -> String {
    use russh::kex;
    let markers = [
        kex::EXTENSION_SUPPORT_AS_CLIENT,
        kex::EXTENSION_SUPPORT_AS_SERVER,
        kex::EXTENSION_OPENSSH_STRICT_KEX_AS_CLIENT,
        kex::EXTENSION_OPENSSH_STRICT_KEX_AS_SERVER,
    ];
    theirs
        .iter()
        .map(String::as_str)
        .filter(|name| !markers.iter().any(|m| m.as_ref() == *name))
        .collect::<Vec<_>>()
        .join(", ")
}

#[cfg(test)]
pub(super) mod tests {
    use super::{
        answer_prompts, append_pre_command, authenticate_handle, choose_rsa_hash, client,
        client_config, connect_first_hop_retrying, fresh_shell_after_probe,
        legacy_algorithms_match, legacy_preferred, open_agent_channel, platform_from_sshid, Arc,
        HopError, HopRoute, PersistentSession, SshClient, DEFAULT_AUTH_TIMEOUT, KBD_INT_REJECTED,
        KEY_REJECTED, PASSWORD_EXPIRED, PASSWORD_REJECTED, SECURITY_KEY_UNSUPPORTED,
    };

    #[test]
    fn embeddable_arg_quotes_text_and_drops_what_the_outer_shell_would_expand() {
        let arg = |v: &str| super::embeddable_arg(Some(v.to_string()));
        assert_eq!(
            arg("--- New shell ---").as_deref(),
            Some("'--- New shell ---'")
        );
        assert_eq!(arg("/srv/l'app").as_deref(), Some(r"'/srv/l'\''app'"));
        for unsafe_value in ["", "$HOME", "`id`", "a\"b", r"a\b", "a\nb"] {
            assert_eq!(arg(unsafe_value), None);
        }
    }

    fn ed25519(seed: u8) -> russh::keys::PrivateKey {
        russh::keys::ssh_key::private::Ed25519Keypair::from_seed(&[seed; 32]).into()
    }

    pub(crate) fn certificate(
        key: &russh::keys::PrivateKey,
        ca: &russh::keys::PrivateKey,
    ) -> String {
        certificate_until(key, ca, u64::MAX)
    }

    fn certificate_until(
        key: &russh::keys::PrivateKey,
        ca: &russh::keys::PrivateKey,
        valid_before: u64,
    ) -> String {
        use russh::keys::ssh_key::certificate::{Builder, CertType};
        let mut builder = Builder::new(
            [0u8; 16],
            key.public_key().key_data().clone(),
            0,
            valid_before,
        )
        .unwrap();
        builder.cert_type(CertType::User).unwrap();
        builder.key_id("test").unwrap();
        builder.valid_principal("deploy").unwrap();
        builder.sign(ca).unwrap().to_openssh().unwrap()
    }

    fn ed25519_pem(key: &russh::keys::PrivateKey) -> String {
        key.to_openssh(russh::keys::ssh_key::LineEnding::LF)
            .unwrap()
            .to_string()
    }

    #[test]
    fn a_certificate_after_its_key_is_split_off() {
        let key = ed25519(1);
        let pem = ed25519_pem(&key);
        let cert = certificate(&key, &ed25519(9));
        let material = format!("{}\n{cert}\n", pem.trim_end());
        let (private, found) = super::split_certificate(&material);
        assert_eq!(private, pem.trim_end());
        assert_eq!(found, Some(cert.as_str()));
        assert_eq!(super::split_certificate(&pem), (pem.as_str(), None));
        assert!(russh::keys::decode_secret_key(private, None).is_ok());
    }

    #[test]
    fn only_a_valid_certificate_for_this_very_key_is_used() {
        use super::CertificateIssue::{Expired, Foreign};
        let key = ed25519(1);
        let ca = ed25519(9);
        assert!(super::certificate_for(&certificate(&key, &ca), &key).is_ok());
        let other = ed25519(2);
        assert_eq!(
            super::certificate_for(&certificate(&other, &ca), &key).err(),
            Some(Foreign)
        );
        assert_eq!(
            super::certificate_for("not a certificate", &key).err(),
            Some(Foreign)
        );
        assert_eq!(
            super::certificate_for(&certificate_until(&key, &ca, 1), &key).err(),
            Some(Expired(1))
        );
    }

    #[test]
    fn a_failed_certificate_names_why_in_the_key_rejected_error() {
        use super::CertificateIssue::{Expired, Foreign, Rejected};
        use crate::error::ErrorCode::{
            SshKeyCertificateMismatch, SshKeyCertificateRejected, SshKeyRejected,
        };
        let code = |issue| super::key_rejected(issue).code();
        assert_eq!(code(None), Some(SshKeyRejected));
        assert_eq!(code(Some(Foreign)), Some(SshKeyCertificateMismatch));
        assert_eq!(code(Some(Rejected)), Some(SshKeyCertificateRejected));
        let expired = serde_json::to_value(super::key_rejected(Some(Expired(1)))).unwrap();
        assert_eq!(expired["code"], "ssh-key-certificate-expired");
        assert_eq!(expired["params"]["expired"], "1970-01-01 00:00 UTC");
    }

    /// Takes only certificates signed by `ca` for user "deploy".
    struct CertOnly(russh::keys::PublicKey);

    impl russh::server::Handler for CertOnly {
        type Error = russh::Error;

        async fn auth_openssh_certificate(
            &mut self,
            user: &str,
            certificate: &russh::keys::Certificate,
        ) -> Result<russh::server::Auth, Self::Error> {
            let by_ca = certificate.signature_key() == self.0.key_data();
            Ok(if by_ca && user == "deploy" {
                russh::server::Auth::Accept
            } else {
                russh::server::Auth::reject()
            })
        }
    }

    /// Refuses every certificate; takes the bare key it knows.
    struct KeyOnly(russh::keys::PublicKey);

    impl russh::server::Handler for KeyOnly {
        type Error = russh::Error;

        async fn auth_publickey(
            &mut self,
            _: &str,
            key: russh::server::VerifiedPublicKey<'_>,
        ) -> Result<russh::server::Auth, Self::Error> {
            Ok(if key.public_key.key_data() == self.0.key_data() {
                russh::server::Auth::Accept
            } else {
                russh::server::Auth::reject()
            })
        }
    }

    async fn sign_in<S: russh::server::Handler + Send + 'static>(
        server: S,
        key_pem: &str,
        certificate: &str,
    ) -> (russh::client::AuthResult, Option<super::CertificateIssue>) {
        use crate::port_forward::test_ssh::{serve_one, TestClient};
        let port = serve_one(Default::default(), server).await;
        let mut handle = russh::client::connect(
            Arc::new(Default::default()),
            ("127.0.0.1", port),
            TestClient,
        )
        .await
        .unwrap();
        let material = format!("{}\n{certificate}\n", key_pem.trim_end());
        super::authenticate_key(&mut handle, "deploy", &material, None)
            .await
            .unwrap()
    }

    async fn signs_in_with_its_certificate(key_pem: &str) {
        let key = russh::keys::decode_secret_key(key_pem, None).unwrap();
        let ca = ed25519(9);
        let server = CertOnly(ca.public_key().clone());
        let (res, issue) = sign_in(server, key_pem, &certificate(&key, &ca)).await;
        assert!(res.success(), "{:?}", key.algorithm());
        assert_eq!(issue, None);
    }

    #[tokio::test]
    async fn a_refused_certificate_falls_back_to_the_bare_key() {
        let key = ed25519(1);
        let server = KeyOnly(key.public_key().clone());
        let (res, _) = sign_in(server, &ed25519_pem(&key), &certificate(&key, &ed25519(9))).await;
        assert!(res.success());
    }

    #[tokio::test]
    async fn a_refused_certificate_is_named_when_the_key_fails_too() {
        let key = ed25519(1);
        let server = KeyOnly(ed25519(3).public_key().clone());
        let (res, issue) =
            sign_in(server, &ed25519_pem(&key), &certificate(&key, &ed25519(9))).await;
        assert!(!res.success());
        assert_eq!(issue, Some(super::CertificateIssue::Rejected));
    }

    #[tokio::test]
    async fn an_expired_certificate_is_skipped_and_named() {
        let key = ed25519(1);
        let ca = ed25519(9);
        let server = CertOnly(ca.public_key().clone());
        let (res, issue) =
            sign_in(server, &ed25519_pem(&key), &certificate_until(&key, &ca, 1)).await;
        assert!(!res.success());
        assert_eq!(issue, Some(super::CertificateIssue::Expired(1)));
    }

    #[tokio::test]
    async fn an_ed25519_certificate_signs_in_where_only_certificates_are_taken() {
        signs_in_with_its_certificate(&ed25519_pem(&ed25519(1))).await;
    }

    #[tokio::test]
    async fn an_rsa_certificate_signs_in_with_rsa_sha2() {
        let pair = crate::commands::keygen::generate_ssh_keypair(
            "rsa".into(),
            None,
            Some(2048),
            None,
            None,
            None,
        )
        .await
        .unwrap();
        signs_in_with_its_certificate(&pair.private_key).await;
    }

    fn ed25519_public(seed: u8) -> russh::keys::PublicKey {
        let key: russh::keys::PrivateKey =
            russh::keys::ssh_key::private::Ed25519Keypair::from_seed(&[seed; 32]).into();
        key.public_key().clone()
    }

    async fn connected() -> Arc<client::Handle<crate::port_forward::test_ssh::TestClient>> {
        use crate::port_forward::test_ssh::{connect_to_server, Behavior};
        let mut handle = connect_to_server(
            Default::default(),
            Default::default(),
            Behavior::GreetThenClose,
        )
        .await
        .unwrap();
        assert!(handle.authenticate_none("t").await.unwrap().success());
        Arc::new(handle)
    }

    fn news(
        keys: Option<Vec<russh::keys::PublicKey>>,
        known_session: Option<&str>,
    ) -> (
        tokio::sync::watch::Sender<Option<Vec<russh::keys::PublicKey>>>,
        super::HostKeyNews,
    ) {
        let (tx, rx) = tokio::sync::watch::channel(keys);
        let known = Arc::new(std::sync::OnceLock::new());
        if let Some(fp) = known_session {
            known.set(fp.to_string()).unwrap();
        }
        (
            tx,
            super::HostKeyNews {
                announced: rx,
                known_session: known,
            },
        )
    }

    #[tokio::test]
    async fn host_keys_are_learned_only_when_proven_over_a_key_trusted_before() {
        use crate::known_hosts::KnownHostsStore;
        const HOST: &str = "127.0.0.1";
        let session = "SHA256:session";
        let store = Arc::new(KnownHostsStore::pinned(&[(HOST, 22, session)]));
        let fp = ed25519_public(3).fingerprint(HashAlg::Sha256).to_string();

        // This server can't answer hostkeys-prove.
        let (_tx, n) = news(Some(vec![ed25519_public(3)]), Some(session));
        super::update_host_keys(connected().await, n, Arc::clone(&store), HOST.into(), 22).await;
        assert!(!store.is_known(HOST, 22, &fp).await);
        assert!(store.is_known(HOST, 22, session).await);

        let (tx, n) = news(None, Some(session));
        drop(tx);
        super::update_host_keys(connected().await, n, Arc::clone(&store), HOST.into(), 22).await;
        assert!(!store.is_known(HOST, 22, &fp).await);
        assert!(store.is_known(HOST, 22, session).await);
    }

    #[tokio::test]
    async fn keys_are_retired_only_over_a_key_trusted_before() {
        const HOST: &str = "127.0.0.1";
        let session = ed25519_public(4);
        let session_fp = session.fingerprint(HashAlg::Sha256).to_string();
        let store = Arc::new(KnownHostsStore::pinned(&[
            (HOST, 22, session_fp.as_str()),
            (HOST, 22, "SHA256:old"),
        ]));

        let (_tx, n) = news(Some(vec![session.clone()]), None);
        super::update_host_keys(connected().await, n, Arc::clone(&store), HOST.into(), 22).await;
        assert!(store.is_known(HOST, 22, "SHA256:old").await);

        let (_tx, n) = news(Some(vec![session]), Some(&session_fp));
        super::update_host_keys(connected().await, n, Arc::clone(&store), HOST.into(), 22).await;
        assert!(!store.is_known(HOST, 22, "SHA256:old").await);
        assert!(store.is_known(HOST, 22, &session_fp).await);
    }

    /// A first hop dialled as `connect()` dials it, the user answering any host-key prompt with
    /// `action`: whether the session counts as known before, and the prompts shown.
    async fn first_hop_answering(
        store: &Arc<KnownHostsStore>,
        port: u16,
        action: fn() -> crate::known_hosts::ConflictAction,
    ) -> (
        Result<bool, HopError>,
        Vec<crate::known_hosts::HostKeyConflictEvent>,
    ) {
        let seen: Arc<std::sync::Mutex<Vec<_>>> = Arc::default();
        let make = || {
            let client = SshClient {
                conflict_prompt: Some(crate::known_hosts::answering(action, Arc::clone(&seen))),
                ..SshClient::new("127.0.0.1".into(), port, Arc::clone(store))
            };
            let news = client.host_key_news();
            (client, news)
        };
        let config = Arc::new(client_config(0, 3, false));
        let route = HopRoute::default();
        let result = super::connect_first_hop_certified(
            &config,
            &route,
            store,
            "127.0.0.1",
            port,
            "u",
            1,
            make,
        )
        .await
        .map(|(_, _, news)| news.known_session.get().is_some());
        let seen = std::mem::take(&mut *seen.lock().unwrap());
        (result, seen)
    }

    #[tokio::test]
    async fn a_terminal_first_hop_accepts_a_trusted_host_certificate_without_learning() {
        use crate::host_authorities::handshake_tests::{ca, certified_server, host_cert, trusting};
        use crate::known_hosts::ConflictAction;
        let ca = ca(9);
        let store = trusting(&ca);
        let port = certified_server(vec![host_cert(&ca, "127.0.0.1")]).await;
        let (known, seen) = first_hop_answering(&store, port, || ConflictAction::Abort).await;
        assert!(!known.unwrap());
        assert!(store.list().await.is_empty());
        assert!(seen.is_empty());
    }

    #[tokio::test]
    async fn an_uncertified_key_on_a_covered_host_is_asked_about_never_pinned_silently() {
        use crate::host_authorities::handshake_tests::{
            ca, certified_server, served_key, trusting,
        };
        use crate::known_hosts::ConflictAction;
        let store = trusting(&ca(9));

        let port = certified_server(Vec::new()).await;
        let (refused, seen) = first_hop_answering(&store, port, || ConflictAction::Abort).await;
        assert!(refused.is_err());
        assert!(store.list().await.is_empty());
        assert_eq!(seen.len(), 1);
        assert!(seen[0].certificate_expected);
        assert!(seen[0].stored_entries.is_empty());

        let port = certified_server(Vec::new()).await;
        let (known, seen) = first_hop_answering(&store, port, || ConflictAction::AddNew).await;
        assert!(!known.unwrap());
        assert_eq!(
            store.fingerprints_for("127.0.0.1", port).await,
            [served_key()]
        );
        assert!(seen[0].certificate_expected);
    }

    #[tokio::test]
    async fn only_a_key_trusted_before_this_connect_marks_a_known_session() {
        use crate::port_forward::test_ssh::{host_key, spawn_server, Behavior};
        let fp = host_key()
            .public_key()
            .fingerprint(HashAlg::Sha256)
            .to_string();
        for (pinned, known) in [
            (None, false),
            (Some("SHA256:other"), false),
            (Some(fp.as_str()), true),
        ] {
            let port = spawn_server(Default::default(), Behavior::GreetThenClose).await;
            let store = match pinned {
                Some(p) => KnownHostsStore::pinned(&[("127.0.0.1", port, p)]),
                None => KnownHostsStore::new(),
            };
            let handler = SshClient::new("127.0.0.1".into(), port, Arc::new(store));
            let news = handler.host_key_news();
            let _ = client::connect(Default::default(), ("127.0.0.1", port), handler).await;
            assert_eq!(news.known_session.get().is_some(), known, "{pinned:?}");
        }
    }

    #[test]
    fn only_key_types_this_client_can_verify_are_asked_for() {
        assert!(super::verifiable_key_type(&ed25519_public(1).algorithm()));
        let dsa = russh::keys::PublicKey::from_openssh(
            "ssh-dss AAAAB3NzaC1kc3MAAACBAP1/U4EddRIpUt9KnC7s5Of2EbdSPO9EAMMeP4C2USZpRV1AIlH7WT2NWPq/xfW6MPbLm1Vs14E7gB00b/JmYLdrmVClpJ+f6AR7ECLCT7up1/63xhv4O1fnxqimFQ8E+4P208UewwI1VBNaFpEy9nXzrith1yrv8iIDGZ3RSAHHAAAAFQCXYFCPFSMLzLKSuYKi64QL8Fgc9QAAAIEA9+GghdabPd7LvKtcNrhXuXmUr7v6OuqC+VdMCz0HgmdRWVeOutRZT+ZxBxCBgLRJFnEj6EwoFhO3zwkyjMim4TwWeotUfI0o4KOuHiuzpnWRbqN/C/ohNWLx+2J6ASQ7zKTxvqhRkImog9/hWuWfBpKLZl6Ae1UlZAFMO/7PSSoAAACAU7dvW9Q1rf2T3h3gOeJXVJ1+i3nVF2B9wFMfV33PPRo+29wN4D6TXNCqq19xGXJQxuMdYJ2Qkqvoi9qN5tg/1o+Zk8lzZT9sp+tJSiaRPtjZnmDoM6VZsiSI82s+v6/2C2jKrK2TEEhZsVFzrmnqjtg8CxJOg7qbWr/8f0qMOJ8= t",
        )
        .unwrap();
        assert!(!super::verifiable_key_type(&dsa.algorithm()));
    }

    fn dial_target() -> super::DialTarget {
        super::DialTarget {
            host: "db.internal".into(),
            port: 22,
            username: "deploy".into(),
            password: None,
            private_key: Some("KEY-A".into()),
            passphrase: None,
            jump_hosts: vec![],
            route: HopRoute::default(),
            legacy_algorithms: false,
            auth_timeout: DEFAULT_AUTH_TIMEOUT,
        }
    }

    fn key_of(target: &super::DialTarget) -> String {
        super::share_key("c1", target, false)
    }

    #[test]
    fn tabs_share_a_connection_only_when_everything_it_depends_on_matches() {
        let base = key_of(&dial_target());
        assert_eq!(base, key_of(&dial_target()));
        let differs = |change: fn(&mut super::DialTarget)| {
            let mut target = dial_target();
            change(&mut target);
            key_of(&target) != base
        };
        // Another user or credential ("connect as") must sign in on its own.
        assert!(differs(|t| t.username = "root".into()));
        assert!(differs(|t| t.private_key = Some("KEY-B".into())));
        assert!(differs(|t| t.password = Some("pw".into())));
        assert!(differs(|t| t.port = 2222));
        assert!(differs(|t| t.host = "db2.internal".into()));
        assert!(differs(|t| t.passphrase = Some("pp".into())));
        assert!(differs(|t| t.legacy_algorithms = true));
        assert!(differs(
            |t| t.route.proxy = Some(crate::proxy::ProxySpec::System)
        ));
        assert_ne!(super::share_key("c2", &dial_target(), false), base);
        assert_ne!(super::share_key("c1", &dial_target(), true), base);

        // A jump host's credentials and a proxy's password count too.
        let via = |password: &str| {
            let mut target = dial_target();
            target.jump_hosts = vec![super::JumpHostConnect {
                host: "bastion".into(),
                port: 22,
                username: "jump".into(),
                password: Some(password.into()),
                private_key: None,
                passphrase: None,
                auth_timeout_secs: None,
            }];
            key_of(&target)
        };
        assert_ne!(via("a"), via("b"));
        assert_ne!(via("a"), base);
        let socks = |password: &str| {
            let mut target = dial_target();
            target.route.proxy = Some(crate::proxy::ProxySpec::Socks5(
                crate::proxy::ProxyEndpoint {
                    host: "p".into(),
                    port: 1080,
                    username: Some("u".into()),
                    password: Some(password.into()),
                },
            ));
            key_of(&target)
        };
        assert_ne!(socks("a"), socks("b"));
        let command = |command: &str| {
            let mut target = dial_target();
            target.route.proxy = Some(crate::proxy::ProxySpec::Command {
                command: command.into(),
                user: None,
            });
            key_of(&target)
        };
        assert_ne!(command("nc %h %p"), command("ssh -W %h:%p bastion"));
    }

    #[test]
    fn a_share_key_never_holds_a_secret_in_the_clear() {
        let mut target = dial_target();
        target.password = Some("hunter2".into());
        let key = key_of(&target);
        assert!(!key.contains("hunter2") && !key.contains("KEY-A"));
        assert_eq!(key.len(), 64);
    }

    #[test]
    fn a_host_without_a_multiplexer_is_not_a_gone_session() {
        assert_eq!(
            PersistentSession::from_probe("VOLTIUS_PRESENT"),
            PersistentSession::Present
        );
        assert_eq!(PersistentSession::from_probe(""), PersistentSession::Gone);
        assert_eq!(
            PersistentSession::from_probe("VOLTIUS_NOMUX"),
            PersistentSession::NoMultiplexer
        );
        for (probe, clean_exit, ended) in [
            ("VOLTIUS_PRESENT", true, false),
            ("", true, true),
            ("", false, false),
            ("VOLTIUS_STOPPING", true, false),
            ("VOLTIUS_NOMUX", false, true),
            ("VOLTIUS_NOMUXVOLTIUS_STOPPING", true, false),
        ] {
            let state = PersistentSession::from_probe(probe);
            assert_eq!(state.ended(clean_exit), ended, "{probe} {clean_exit}");
        }
        assert!(fresh_shell_after_probe(false, false, None));
        assert!(fresh_shell_after_probe(
            true,
            false,
            Some(PersistentSession::Gone)
        ));
        assert!(fresh_shell_after_probe(
            true,
            false,
            Some(PersistentSession::NoMultiplexer)
        ));
        assert!(!fresh_shell_after_probe(
            true,
            false,
            Some(PersistentSession::Present)
        ));
        assert!(!fresh_shell_after_probe(true, false, None));
        assert!(!fresh_shell_after_probe(
            true,
            true,
            Some(PersistentSession::Present)
        ));
        assert!(!fresh_shell_after_probe(true, true, None));
    }

    #[test]
    fn pre_command_only_reaches_a_shell_this_dial_created() {
        let mut created = String::new();
        append_pre_command(&mut created, true, Some("cd /srv"));
        assert_eq!(created, "cd /srv\n");

        // An attached multiplexer session may be running vim or psql.
        let mut attached = String::new();
        append_pre_command(&mut attached, false, Some("cd /srv"));
        assert!(attached.is_empty());

        let mut unset = String::new();
        append_pre_command(&mut unset, true, None);
        assert!(unset.is_empty());
    }
    use crate::error::{AppError, ErrorCode};
    use crate::known_hosts::KnownHostsStore;
    use crate::port_forward::test_ssh::{served_key, Relay};
    use russh::client::Prompt;
    use russh::keys::ssh_key::HashAlg;
    use russh::server::{Auth, Response};
    use russh::MethodKind::{self, KeyboardInteractive, Password, PublicKey};
    use std::borrow::Cow;
    use std::sync::atomic::{AtomicU32, Ordering};

    const SECRET: &str = "s3cret";

    fn prompt(text: &str, echo: bool) -> Prompt {
        Prompt {
            prompt: text.into(),
            echo,
        }
    }

    /// A failure as the frontend sees it: its code and English message.
    fn wire<T>(r: Result<T, AppError>) -> Result<T, (Option<ErrorCode>, String)> {
        r.map_err(|e| (e.code(), e.to_string()))
    }

    #[tokio::test]
    async fn only_password_prompts_are_answered_once() {
        for text in [
            "Password:",
            "Password for root@fbsd:",
            "Parola:",
            "Mot de passe :",
            "Пароль:",
            "密码：",
            "Heslo:",
        ] {
            let got = answer_prompts(
                &[prompt(text, false)],
                "",
                "",
                Some(SECRET),
                &mut false,
                None,
            )
            .await;
            assert_eq!(wire(got), Ok(vec![SECRET.to_string()]), "{text}");
        }
        for text in [
            "You are required to change your password immediately (administrator enforced).\n\
             Changing password for bob.\nCurrent password: ",
            "(current) UNIX password:",
            "New password:",
            "Retype new password:",
            "Nouveau mot de passe :",
            "Новый пароль:",
            "Yeni parola:",
            "Nové heslo:",
        ] {
            let got = answer_prompts(
                &[prompt(text, false)],
                "",
                "",
                Some(SECRET),
                &mut false,
                None,
            )
            .await;
            let expired = (Some(ErrorCode::SshPasswordExpired), PASSWORD_EXPIRED.into());
            assert_eq!(wire(got), Err(expired), "{text}");
        }
        for p in [
            prompt("Verification code:", false),
            prompt("Password:", true),
        ] {
            let asked = p.prompt.to_string();
            let err = answer_prompts(&[p], "", "", Some(SECRET), &mut false, None)
                .await
                .unwrap_err();
            assert!(err.to_string().contains("can't be answered"), "{err}");
            let json = serde_json::to_value(&err).unwrap();
            assert_eq!(json["code"], "ssh-prompt-unanswerable");
            assert_eq!(json["params"]["prompt"], asked.trim());
        }
        let again = answer_prompts(
            &[prompt("Password:", false)],
            "",
            "",
            Some(SECRET),
            &mut true,
            None,
        )
        .await;
        let rejected = (
            Some(ErrorCode::SshPasswordRejected),
            KBD_INT_REJECTED.into(),
        );
        assert_eq!(wire(again), Err(rejected));
        assert_eq!(
            wire(answer_prompts(&[], "", "", Some(SECRET), &mut false, None).await),
            Ok(vec![])
        );
    }

    /// Like sshd: a disabled method always fails, and every rejection relists the enabled ones.
    struct AuthServer {
        methods: &'static [MethodKind],
        kbd_prompt: &'static str,
        accept_key: bool,
    }

    impl AuthServer {
        fn decide(&self, method: MethodKind, ok: bool) -> Auth {
            if ok && self.methods.contains(&method) {
                return Auth::Accept;
            }
            Auth::Reject {
                proceed_with_methods: Some(self.methods.into()),
                partial_success: false,
            }
        }
    }

    impl russh::server::Handler for AuthServer {
        type Error = russh::Error;

        async fn auth_password(&mut self, _: &str, password: &str) -> Result<Auth, Self::Error> {
            Ok(self.decide(Password, password == SECRET))
        }

        async fn auth_publickey(
            &mut self,
            _: &str,
            _: russh::server::VerifiedPublicKey<'_>,
        ) -> Result<Auth, Self::Error> {
            Ok(self.decide(PublicKey, self.accept_key))
        }

        async fn auth_keyboard_interactive<'a>(
            &'a mut self,
            _: &str,
            _: &str,
            response: Option<Response<'a>>,
        ) -> Result<Auth, Self::Error> {
            Ok(match response {
                None if self.methods.contains(&KeyboardInteractive) => Auth::Partial {
                    name: Cow::Borrowed(""),
                    instructions: Cow::Borrowed(""),
                    prompts: Cow::Owned(vec![(Cow::Borrowed(self.kbd_prompt), false)]),
                },
                None => self.decide(KeyboardInteractive, false),
                Some(mut r) => self.decide(
                    KeyboardInteractive,
                    r.next().as_deref() == Some(SECRET.as_bytes()),
                ),
            })
        }
    }

    async fn auth(
        server: AuthServer,
        password: Option<&str>,
        key: Option<&str>,
    ) -> Result<(), AppError> {
        use crate::port_forward::test_ssh::{serve_one, TestClient};
        let config = russh::server::Config {
            methods: server.methods.into(),
            auth_rejection_time: std::time::Duration::ZERO,
            auth_rejection_time_initial: Some(std::time::Duration::ZERO),
            ..Default::default()
        };
        let port = serve_one(config, server).await;
        let addr = ("127.0.0.1", port);
        let mut handle = russh::client::connect(Default::default(), addr, TestClient)
            .await
            .unwrap();
        authenticate_handle(
            &mut handle,
            "root",
            password,
            key,
            None,
            no_link(),
            None,
            None,
            DEFAULT_AUTH_TIMEOUT,
        )
        .await
    }

    fn no_link() -> super::CheckLink {
        super::CheckLink(tokio::sync::watch::channel(super::TailscaleAuth::Idle).1)
    }

    /// A sink that forwards each JSON message it is sent.
    fn recording_sink() -> (
        tauri::ipc::Channel<super::TailscaleAuth>,
        tokio::sync::mpsc::UnboundedReceiver<String>,
    ) {
        let (tx, rx) = tokio::sync::mpsc::unbounded_channel();
        let sink = tauri::ipc::Channel::new(move |body| {
            if let tauri::ipc::InvokeResponseBody::Json(json) = body {
                let _ = tx.send(json);
            }
            Ok(())
        });
        (sink, rx)
    }

    #[tokio::test]
    async fn auth_falls_back_key_password_keyboard_interactive() {
        let key: russh::keys::PrivateKey =
            russh::keys::ssh_key::private::Ed25519Keypair::from_seed(&[7; 32]).into();
        let key = key
            .to_openssh(russh::keys::ssh_key::LineEnding::LF)
            .unwrap();
        let key = Some(key.as_str());
        // FreeBSD: UsePAM yes, PasswordAuthentication no, KbdInteractiveAuthentication yes.
        const PAM: &[MethodKind] = &[PublicKey, KeyboardInteractive];
        const ALL: &[MethodKind] = &[PublicKey, Password, KeyboardInteractive];
        const PWD: &[MethodKind] = &[Password];
        const KEY: &[MethodKind] = &[PublicKey];
        const PW: &str = "Password for root@fbsd:";
        const OTP: &str = "Verification code:";
        let (ok, bad) = (Some(SECRET), Some("wrong"));
        let otp = "The server asked \"Verification code:\", which can't be answered automatically.";
        let no_method = "No usable authentication method — the server only accepts: publickey.";

        use ErrorCode::{
            SshKeyRejected, SshNoUsableAuthMethod, SshPasswordRejected, SshPromptUnanswerable,
        };

        let cases = [
            (PAM, PW, false, ok, None, Ok(())),
            (
                PAM,
                PW,
                false,
                bad,
                None,
                Err((SshPasswordRejected, KBD_INT_REJECTED)),
            ),
            (PAM, PW, false, ok, key, Ok(())),
            (PAM, OTP, false, ok, None, Err((SshPromptUnanswerable, otp))),
            (PWD, PW, false, ok, None, Ok(())),
            (
                PWD,
                PW,
                false,
                bad,
                None,
                Err((SshPasswordRejected, PASSWORD_REJECTED)),
            ),
            (ALL, PW, false, ok, None, Ok(())),
            (
                ALL,
                PW,
                false,
                bad,
                None,
                Err((SshPasswordRejected, PASSWORD_REJECTED)),
            ),
            (KEY, PW, true, None, key, Ok(())),
            (
                KEY,
                PW,
                false,
                None,
                key,
                Err((SshKeyRejected, KEY_REJECTED)),
            ),
            (
                KEY,
                PW,
                false,
                ok,
                None,
                Err((SshNoUsableAuthMethod, no_method)),
            ),
        ];
        for (i, (methods, kbd_prompt, accept_key, password, key, want)) in
            cases.into_iter().enumerate()
        {
            let server = AuthServer {
                methods,
                kbd_prompt,
                accept_key,
            };
            assert_eq!(
                wire(auth(server, password, key).await),
                want.map_err(|(code, msg)| (Some(code), msg.to_string())),
                "case {i}"
            );
        }
    }

    /// What `ssh-keygen -t ed25519-sk` writes: a handle to the hardware key, no private key.
    fn security_key_file() -> String {
        use russh::keys::ssh_key::{private, public, LineEnding};
        let public = public::SkEd25519::new(public::Ed25519PublicKey([7; 32]), "ssh:");
        let keypair = private::SkEd25519::new(public, 1, [9; 64]).unwrap();
        russh::keys::PrivateKey::new(keypair.into(), "")
            .unwrap()
            .to_openssh(LineEnding::LF)
            .unwrap()
            .to_string()
    }

    #[tokio::test]
    async fn an_agent_out_of_reach_is_named_but_leaves_the_password_usable() {
        const KEY: &[MethodKind] = &[PublicKey];
        const BOTH: &[MethodKind] = &[PublicKey, Password];
        let cases = [
            (KEY, None, Some(ErrorCode::SshAgentUnavailable)),
            (KEY, Some(SECRET), Some(ErrorCode::SshAgentUnavailable)),
            (BOTH, None, Some(ErrorCode::SshAgentUnavailable)),
            (BOTH, Some(SECRET), None),
        ];
        for (methods, password, want) in cases {
            let server = AuthServer {
                methods,
                kbd_prompt: "",
                accept_key: true,
            };
            let result = auth(server, password, Some("voltius-ssh-agent")).await;
            assert_eq!(result.is_ok(), want.is_none());
            assert_eq!(result.err().and_then(|e| e.code()), want);
        }
    }

    #[tokio::test]
    async fn a_security_key_file_is_named_as_the_reason_but_leaves_the_password_usable() {
        const KEY: &[MethodKind] = &[PublicKey];
        const BOTH: &[MethodKind] = &[PublicKey, Password];
        const PWD: &[MethodKind] = &[Password];
        // As pasted into a form: blank lines after the end are kept.
        let key = security_key_file() + "\n\n";
        let unsupported = || {
            Err((
                Some(ErrorCode::SshSecurityKeyUnsupported),
                SECURITY_KEY_UNSUPPORTED.to_string(),
            ))
        };
        let cases = [
            (KEY, true, None, unsupported()),
            (KEY, false, None, unsupported()),
            (KEY, true, Some(SECRET), unsupported()),
            (BOTH, true, None, unsupported()),
            (BOTH, true, Some(SECRET), Ok(())),
            (
                PWD,
                true,
                None,
                Err((
                    Some(ErrorCode::SshNoUsableAuthMethod),
                    "No usable authentication method — the server only accepts: password.".into(),
                )),
            ),
        ];
        let mut got = Vec::new();
        for (methods, accept_key, password, _) in &cases {
            let server = AuthServer {
                methods,
                kbd_prompt: "",
                accept_key: *accept_key,
            };
            got.push(wire(auth(server, *password, Some(&key)).await));
        }
        assert_eq!(got, cases.map(|(.., want)| want));
    }

    #[test]
    fn server_advertised_rsa_hash_is_honoured() {
        assert_eq!(
            choose_rsa_hash(Some(Some(HashAlg::Sha512))),
            Some(HashAlg::Sha512)
        );
        assert_eq!(
            choose_rsa_hash(Some(Some(HashAlg::Sha256))),
            Some(HashAlg::Sha256)
        );
    }

    #[test]
    fn server_without_rsa_sha2_gets_ssh_rsa() {
        // dropbear < 2020.79 lists its algorithms without any rsa-sha2-*. Sending
        // rsa-sha2-256 there rejects a key the server would otherwise accept.
        assert_eq!(choose_rsa_hash(Some(None)), None);
    }

    #[test]
    fn silent_server_gets_sha256_then_falls_back() {
        // No server-sig-algs at all: optimistic, with the caller's ssh-rsa retry behind it.
        assert_eq!(choose_rsa_hash(None), Some(HashAlg::Sha256));
    }

    #[tokio::test]
    async fn netbird_only_sends_the_token_to_the_pinned_jwt_peer() {
        use crate::port_forward::test_ssh::{host_key, serve_one};
        use russh::keys::ssh_key::Fingerprint;

        type Seen = Arc<std::sync::Mutex<Vec<String>>>;
        struct Peer(Seen);
        impl russh::server::Handler for Peer {
            type Error = russh::Error;

            async fn auth_password(
                &mut self,
                user: &str,
                password: &str,
            ) -> Result<Auth, Self::Error> {
                self.0.lock().unwrap().push(password.to_owned());
                Ok(if user == "alice" && password == "test-token" {
                    Auth::Accept
                } else {
                    Auth::reject()
                })
            }
        }

        const NETBIRD: &str = "SSH-2.0-NetBird-SSH-Server-test NetBird-JWT-Required";
        const OPENSSH: &str = "SSH-2.0-OpenSSH_9.9";
        let fp = host_key().public_key().fingerprint(HashAlg::Sha256);
        let fp_text = fp.to_string();
        let other = Fingerprint::Sha256([1; 32]);
        type Case<'a> = (
            &'a str,
            Fingerprint,
            Option<&'a str>,
            Result<(), Option<ErrorCode>>,
            &'a [&'a str],
        );
        let cases: [Case; 5] = [
            (
                NETBIRD,
                fp,
                None,
                Err(Some(ErrorCode::SshNetbirdSsoRequired)),
                &[],
            ),
            (
                NETBIRD,
                other,
                Some("test-token"),
                Err(Some(ErrorCode::SshNetbirdPinMismatch)),
                &[],
            ),
            (
                OPENSSH,
                fp,
                Some("test-token"),
                Err(Some(ErrorCode::SshPasswordRejected)),
                &["vault-password"],
            ),
            (
                NETBIRD,
                fp,
                Some("rejected-token"),
                Err(Some(ErrorCode::SshNetbirdRejected)),
                &["rejected-token"],
            ),
            (NETBIRD, fp, Some("test-token"), Ok(()), &["test-token"]),
        ];
        for (banner, pin, token, result, sent) in cases {
            let seen = Seen::default();
            let port = serve_one(
                russh::server::Config {
                    server_id: russh::SshId::Standard(banner.into()),
                    ..Default::default()
                },
                Peer(seen.clone()),
            )
            .await;
            let host = "127.0.0.1";
            let known = Arc::new(KnownHostsStore::pinned(&[(host, port, fp_text.as_str())]));
            let mut handler = SshClient::new(host.into(), port, known);
            handler.netbird_pin = Some(pin);
            let id = handler.remote_sshid.clone();
            let link = handler.check_link();
            let outcome = match client::connect(Default::default(), (host, port), handler).await {
                Ok(mut handle) => {
                    super::authenticate_terminal(
                        &mut handle,
                        &id,
                        "alice",
                        Some("vault-password"),
                        None,
                        None,
                        token,
                        link,
                        None,
                        None,
                        DEFAULT_AUTH_TIMEOUT,
                    )
                    .await
                }
                Err(e) => Err(e.describe("Connection failed")),
            };
            assert_eq!(outcome.map_err(|e| e.code()), result, "{banner} {pin}");
            assert_eq!(*seen.lock().unwrap(), sent, "{banner} {pin}");
        }
    }

    #[tokio::test]
    async fn netbird_without_jwt_can_accept_none_with_no_saved_credentials() {
        let port = crate::port_forward::test_ssh::serve_one(
            russh::server::Config {
                server_id: russh::SshId::Standard("SSH-2.0-NetBird-SSH-Server-test".into()),
                ..Default::default()
            },
            Relay,
        )
        .await;
        let host = "127.0.0.1";
        let known = Arc::new(KnownHostsStore::pinned(&[(host, port, &served_key())]));
        let handler = SshClient::new(host.into(), port, known);
        let id = handler.remote_sshid.clone();
        let link = handler.check_link();
        let mut handle = client::connect(Default::default(), (host, port), handler)
            .await
            .unwrap();
        super::authenticate_terminal(
            &mut handle,
            &id,
            "alice",
            None,
            None,
            None,
            None,
            link,
            None,
            None,
            DEFAULT_AUTH_TIMEOUT,
        )
        .await
        .unwrap();
    }

    #[test]
    fn check_links_must_match_the_whole_trusted_url() {
        for banner in [
            "Welcome. See https://example.org/",
            "http://login.tailscale.com/a/test",
            "https://login.tailscale.com.evil.example/a/test",
            "https://login.tailscale.com@evil.example/a/test",
            "https://login.tailscale.com:444/a/test",
            "https://login.tailscale.com/admin",
            "https://login.tailscale.com/a/",
            "https://login.tailscale.com/a/../admin",
            "https://login.tailscale.com/a/test?next=elsewhere",
            "https://login.tailscale.com/a/test#fragment",
            "https://login.tailscale.com/a/test%2fmore",
            "https://login.tailscale.com/a/test\x1b[0m",
        ] {
            assert_eq!(super::tailscale_check_url(banner), None, "{banner:?}");
        }
    }

    #[test]
    fn check_banner_display_preserves_lines_and_limits_server_text() {
        assert_eq!(
            super::display_check_banner("first\r\nsecond\0\u{202e}\tend"),
            "first\nsecond\tend"
        );
        assert_eq!(
            super::display_check_banner(&"ä".repeat(3000)),
            "ä".repeat(2048)
        );
    }

    #[tokio::test(start_paused = true)]
    async fn a_check_link_needs_a_sink_and_gets_the_longer_deadline() {
        use std::future::pending;
        use tokio::time::{Duration, Instant};

        let (sink, mut sent) = recording_sink();
        for (shown, sink) in [(false, Some(&sink)), (true, Some(&sink)), (true, None)] {
            let (tx, rx) = tokio::sync::watch::channel(super::TailscaleAuth::Idle);
            if shown {
                tx.send_replace(super::TailscaleAuth::Verify {
                    url: "https://login.tailscale.com/a/x".to_owned(),
                    banner: "Check".into(),
                    auto_open: false,
                });
            }
            let start = Instant::now();
            let err = super::wait_for_auth(
                pending(),
                super::CheckLink(rx),
                sink,
                None,
                DEFAULT_AUTH_TIMEOUT,
            )
            .await
            .unwrap_err();
            let (code, elapsed) = match (shown, sink) {
                (false, _) => (ErrorCode::SshAuthTimeout, DEFAULT_AUTH_TIMEOUT),
                (true, Some(_)) => (ErrorCode::SshTailscaleCheckTimeout, super::CHECK_TIMEOUT),
                (true, None) => (ErrorCode::SshTailscaleCheckRequired, Duration::ZERO),
            };
            assert_eq!(err.code(), Some(code));
            assert_eq!(start.elapsed(), elapsed);
        }
        let messages: Vec<_> = std::iter::from_fn(|| sent.try_recv().ok()).collect();
        assert_eq!(
            messages,
            [
                r#"{"state":"verify","url":"https://login.tailscale.com/a/x","banner":"Check","autoOpen":false}"#,
                r#"{"state":"idle"}"#
            ]
        );
    }

    #[tokio::test(start_paused = true)]
    async fn a_tailscale_peer_can_supply_its_check_after_the_normal_auth_timeout() {
        use super::TailscaleAuth;
        let (tx, rx) = tokio::sync::watch::channel(TailscaleAuth::Authenticating);
        let (sink, mut sent) = recording_sink();
        let (approved, gate) = tokio::sync::oneshot::channel();
        let task = tokio::spawn(async move {
            super::wait_for_auth(
                async { gate.await.unwrap() },
                super::CheckLink(rx),
                Some(&sink),
                None,
                DEFAULT_AUTH_TIMEOUT,
            )
            .await
        });
        assert_eq!(sent.recv().await.unwrap(), r#"{"state":"authenticating"}"#);
        tokio::time::advance(DEFAULT_AUTH_TIMEOUT + std::time::Duration::from_secs(1)).await;
        tx.send_replace(TailscaleAuth::Verify {
            url: "https://login.tailscale.com/a/test".into(),
            banner: "Check".into(),
            auto_open: true,
        });
        assert_eq!(
            sent.recv().await.unwrap(),
            r#"{"state":"verify","url":"https://login.tailscale.com/a/test","banner":"Check","autoOpen":true}"#
        );
        assert!(!task.is_finished());
        approved.send(Ok(())).unwrap();
        task.await.unwrap().unwrap();
        assert_eq!(sent.recv().await.unwrap(), r#"{"state":"idle"}"#);
    }

    /// russh's server (0.65.4+) sends the banner with its verdict, so this server decides at once.
    /// A late verdict is covered by `a_tailscale_peer_can_supply_its_check_after_the_normal_auth_timeout`.
    #[tokio::test]
    async fn tailscale_check_banner_sets_the_verify_link_and_the_server_decides() {
        use crate::port_forward::test_ssh::{host_key, serve_one};

        const URL: &str = "https://login.tailscale.com/a/test-123";
        struct CheckServer(bool);

        impl russh::server::Handler for CheckServer {
            type Error = russh::Error;

            async fn authentication_banner(&mut self) -> Result<Option<String>, Self::Error> {
                Ok(Some(format!("# Tailscale SSH requires an additional check.\r\n# To authenticate, visit:\r\n#     {URL}\r\n")))
            }

            async fn auth_none(&mut self, _: &str) -> Result<Auth, Self::Error> {
                Ok(if self.0 { Auth::Accept } else { Auth::reject() })
            }
        }

        for (approve, tailscale) in [(false, true), (true, true), (true, false)] {
            let port = serve_one(
                russh::server::Config {
                    server_id: russh::SshId::Standard(
                        if tailscale {
                            "SSH-2.0-Tailscale"
                        } else {
                            "SSH-2.0-Other"
                        }
                        .into(),
                    ),
                    ..Default::default()
                },
                CheckServer(approve),
            )
            .await;
            let host = "127.0.0.1";
            let fp = host_key()
                .public_key()
                .fingerprint(HashAlg::Sha256)
                .to_string();
            let known = Arc::new(KnownHostsStore::pinned(&[(host, port, &fp)]));
            let (handler, link) = SshClient::linked(host.into(), port, known);
            let check = link.clone();
            let mut handle = client::connect(Default::default(), (host, port), handler)
                .await
                .unwrap();
            let (sink, _sent) = recording_sink();
            let result = authenticate_handle(
                &mut handle,
                "root",
                None,
                None,
                None,
                link,
                Some(&sink),
                None,
                DEFAULT_AUTH_TIMEOUT,
            )
            .await;

            assert_eq!(
                serde_json::to_value(&*check.0.borrow()).unwrap(),
                serde_json::json!({
                    "state": "verify", "url": URL, "autoOpen": tailscale,
                    "banner": format!("# Tailscale SSH requires an additional check.\n# To authenticate, visit:\n#     {URL}")
                })
            );
            if approve {
                result.unwrap();
            } else {
                assert_eq!(
                    result.unwrap_err().code(),
                    Some(ErrorCode::SshTailscaleCheckDenied)
                );
            }
        }
    }

    #[test]
    fn platform_banners_are_detected() {
        assert_eq!(
            platform_from_sshid(b"SSH-2.0-OpenSSH_for_Windows_9.5"),
            Some("windows")
        );
        assert_eq!(
            platform_from_sshid(b"SSH-2.0-OpenSSH_for_Windows_8.1"),
            Some("windows")
        );
        assert_eq!(
            platform_from_sshid(b"SSH-2.0-Foo_WINDOWS_1.0"),
            Some("windows")
        );
        assert_eq!(platform_from_sshid(b"SSH-2.0-ROSSSH"), Some("routeros"));
    }

    #[test]
    fn posix_banners_have_no_platform() {
        for id in [
            &b"SSH-2.0-OpenSSH_9.6"[..],
            b"SSH-2.0-OpenSSH_8.9p1 Ubuntu-3ubuntu0.4",
            b"SSH-2.0-dropbear_2022.83",
            b"",
        ] {
            assert_eq!(platform_from_sshid(id), None);
        }
    }

    #[tokio::test]
    async fn legacy_toggle_negotiates_with_sha1_only_server() {
        use crate::port_forward::test_ssh::{connect_to_server, Behavior};
        use russh::{cipher, kex, mac};
        use std::borrow::Cow;

        // No AEAD cipher, so the MAC actually has to negotiate.
        let openssh_5_3 = || russh::Preferred {
            kex: Cow::Borrowed(&[kex::DH_GEX_SHA256, kex::DH_G14_SHA1, kex::DH_G1_SHA1]),
            cipher: Cow::Borrowed(&[
                cipher::AES_128_CTR,
                cipher::AES_256_CTR,
                cipher::AES_128_CBC,
                cipher::TRIPLE_DES_CBC,
            ]),
            mac: Cow::Borrowed(&[mac::HMAC_SHA1]),
            ..Default::default()
        };
        let connect = |legacy| {
            connect_to_server(
                client_config(0, 3, legacy),
                openssh_5_3(),
                Behavior::GreetThenClose,
            )
        };
        assert!(matches!(
            connect(false).await,
            Err(russh::Error::NoCommonAlgo {
                kind: russh::AlgorithmKind::Mac,
                ..
            })
        ));
        assert!(connect(true).await.is_ok());
    }

    #[tokio::test]
    async fn a_switch_with_a_small_exchange_group_connects() {
        use crate::port_forward::test_ssh::connect_to_group_exchange;
        use russh::kex::{self, dh::groups};

        let modern = &[kex::DH_GEX_SHA256];
        let old = &[kex::DH_GEX_SHA1, kex::DH_G14_SHA1, kex::DH_G1_SHA1];
        for (name, legacy, offered, group) in [
            ("2048 bits", false, &modern[..], groups::DH_GROUP14),
            ("2048 bits, legacy", true, &old[..1], groups::DH_GROUP14),
            ("1024 bits, legacy", true, &old[..], groups::DH_GROUP1),
        ] {
            let result =
                connect_to_group_exchange(client_config(0, 3, legacy), offered, group).await;
            assert!(result.is_ok(), "{name}: {:?}", result.err());
        }
    }

    #[tokio::test]
    async fn a_group_below_the_minimum_is_refused_and_named() {
        use crate::error::{Classify, ErrorCode};
        use crate::port_forward::test_ssh::connect_to_group_exchange;
        use russh::kex::{self, dh::groups};

        let err = connect_to_group_exchange(
            client_config(0, 3, false),
            &[kex::DH_GEX_SHA256],
            groups::DH_GROUP1,
        )
        .await
        .err()
        .expect("1024 bits must be refused");
        assert_eq!(err.error_code(), Some(ErrorCode::SshKeyExchangeFailed));
    }

    #[tokio::test]
    async fn sha1_only_kex_names_the_legacy_toggle() {
        use crate::error::{AppError, ErrorCode};
        use crate::port_forward::test_ssh::{connect_to_server, Behavior};
        use russh::kex;
        use std::borrow::Cow;

        let fiberhome_olt = russh::Preferred {
            kex: Cow::Borrowed(&[
                kex::DH_GEX_SHA1,
                kex::DH_G14_SHA1,
                kex::DH_G1_SHA1,
                kex::EXTENSION_SUPPORT_AS_SERVER,
                kex::EXTENSION_OPENSSH_STRICT_KEX_AS_SERVER,
            ]),
            ..Default::default()
        };
        let err = connect_to_server(
            client_config(0, 3, false),
            fiberhome_olt,
            Behavior::GreetThenClose,
        )
        .await
        .err()
        .map(HopError::Ssh)
        .expect("default algorithms must not negotiate");
        let AppError::Coded { code, params, .. } = AppError::caused("Connection failed", &err)
        else {
            panic!("expected a coded error");
        };
        assert_eq!(code, ErrorCode::SshLegacyAlgorithmsRequired);
        assert_eq!(
            params.get("offered").map(String::as_str),
            Some("diffie-hellman-group-exchange-sha1, diffie-hellman-group14-sha1, diffie-hellman-group1-sha1")
        );
    }

    #[test]
    fn unsupported_algorithms_are_not_blamed_on_the_legacy_toggle() {
        let theirs = vec!["hmac-md5".to_string()];
        assert!(!legacy_algorithms_match(
            &russh::AlgorithmKind::Mac,
            &theirs
        ));
        assert!(!legacy_algorithms_match(
            &russh::AlgorithmKind::Key,
            &["ssh-dss".to_string()]
        ));
        assert!(legacy_algorithms_match(
            &russh::AlgorithmKind::Cipher,
            &["3des-cbc".to_string()]
        ));
    }

    #[test]
    fn legacy_preferred_includes_weak_algorithms() {
        let p = legacy_preferred();
        let kex: Vec<&str> = p.kex.iter().map(|n| n.as_ref()).collect();
        let cipher: Vec<&str> = p.cipher.iter().map(|n| n.as_ref()).collect();
        let mac: Vec<&str> = p.mac.iter().map(|n| n.as_ref()).collect();

        // The exact algorithms the legacy Cisco in issue #17 offers.
        assert!(kex.contains(&"diffie-hellman-group1-sha1"));
        assert!(cipher.contains(&"3des-cbc"));
        assert!(mac.contains(&"hmac-sha1"));

        // Strong defaults still negotiate first.
        assert_eq!(kex.first().copied(), Some("mlkem768x25519-sha256"));
        assert_eq!(
            cipher.first().copied(),
            Some("chacha20-poly1305@openssh.com")
        );
    }

    fn offered(p: &russh::Preferred) -> Vec<String> {
        p.kex
            .iter()
            .map(|n| n.as_ref().to_string())
            .chain(p.key.iter().map(|a| a.as_str().to_string()))
            .chain(p.cipher.iter().map(|n| n.as_ref().to_string()))
            .chain(p.mac.iter().map(|n| n.as_ref().to_string()))
            .chain(p.compression.iter().map(|n| n.as_ref().to_string()))
            .collect()
    }

    // russh gates algorithms behind crate features; a dropped feature silently shrinks the offer.
    #[test]
    fn the_default_offer_keeps_every_algorithm() {
        let default = offered(&client_config(0, 3, false).preferred);
        let missing: Vec<&str> = [
            "mlkem768x25519-sha256",
            "curve25519-sha256",
            "curve25519-sha256@libssh.org",
            "diffie-hellman-group-exchange-sha256",
            "diffie-hellman-group18-sha512",
            "diffie-hellman-group17-sha512",
            "diffie-hellman-group16-sha512",
            "diffie-hellman-group15-sha512",
            "diffie-hellman-group14-sha256",
            "ext-info-c",
            "kex-strict-c-v00@openssh.com",
            "ssh-ed25519",
            "ecdsa-sha2-nistp256",
            "ecdsa-sha2-nistp384",
            "ecdsa-sha2-nistp521",
            "rsa-sha2-512",
            "rsa-sha2-256",
            "ssh-rsa",
            "ssh-mldsa44-ed25519",
            "ssh-mldsa87-p384",
            "chacha20-poly1305@openssh.com",
            "aes256-gcm@openssh.com",
            "aes256-ctr",
            "aes192-ctr",
            "aes128-ctr",
            "hmac-sha2-512-etm@openssh.com",
            "hmac-sha2-256-etm@openssh.com",
            "hmac-sha2-512",
            "hmac-sha2-256",
            "none",
            "zlib",
            "zlib@openssh.com",
        ]
        .into_iter()
        .filter(|name| !default.iter().any(|d| d == name))
        .collect();
        assert!(missing.is_empty(), "no longer offered: {missing:?}");

        let legacy = offered(&legacy_preferred());
        assert!(default.iter().all(|d| legacy.contains(d)));
    }

    const WRONG_KEY: &str = "SHA256:not-the-servers-key";

    fn host_key_warning(port: u16) -> String {
        format!("WARNING: Host key changed for 127.0.0.1:{port}!")
    }

    #[tokio::test]
    async fn a_changed_host_key_behind_a_jump_host_reaches_the_user_verbatim() {
        let serve = || crate::port_forward::test_ssh::serve_one(Default::default(), Relay);
        let (jump_port, target_port) = (serve().await, serve().await);
        let known_hosts = Arc::new(KnownHostsStore::pinned(&[
            ("127.0.0.1", jump_port, &served_key()),
            ("127.0.0.1", target_port, WRONG_KEY),
        ]));
        let config = Arc::new(client::Config::default());
        let jump = super::JumpHostConnect {
            host: "127.0.0.1".into(),
            port: jump_port,
            username: "u".into(),
            password: Some("p".into()),
            private_key: None,
            passphrase: None,
            auth_timeout_secs: None,
        };
        let (mut via, _, link) = jump
            .connect_first(&config, &HopRoute::default(), &known_hosts, 1)
            .await
            .unwrap();
        jump.authenticate(&mut via, link, None, None).await.unwrap();

        let target = SshClient::new("127.0.0.1".into(), target_port, Arc::clone(&known_hosts));
        let err = super::tunnel_hop(&via, &config, "final host", target)
            .await
            .map(|_| ())
            .unwrap_err();
        assert!(
            err.to_string().starts_with(&host_key_warning(target_port)),
            "{err}"
        );
        assert_eq!(err.code(), None);
    }

    /// Returns how many times `make` ran.
    async fn count_attempts(
        port: u16,
        max_attempts: u32,
        known_hosts: Arc<KnownHostsStore>,
    ) -> (u32, Result<(), AppError>) {
        let calls = Arc::new(AtomicU32::new(0));
        let calls2 = Arc::clone(&calls);
        let result = connect_first_hop_retrying(
            &Arc::new(client::Config::default()),
            &HopRoute::default(),
            "127.0.0.1",
            port,
            "u",
            max_attempts,
            move || {
                calls2.fetch_add(1, Ordering::SeqCst);
                let c = SshClient::new("127.0.0.1".into(), port, Arc::clone(&known_hosts));
                (c, ())
            },
        )
        .await
        .map(|_| ())
        .map_err(|e| e.describe("boom"));
        (calls.load(Ordering::SeqCst), result)
    }

    fn closed_port() -> u16 {
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        listener.local_addr().unwrap().port()
    }

    #[tokio::test]
    async fn retrying_helper_retries_transient_failures_up_to_max_attempts() {
        let port = closed_port();
        let (calls, result) = count_attempts(port, 3, Arc::new(KnownHostsStore::new())).await;
        assert_eq!(calls, 3);
        let err = result.unwrap_err();
        assert!(err.to_string().starts_with("boom: "), "{err}");
        assert_eq!(err.code(), Some(ErrorCode::ConnectionRefused));
    }

    #[tokio::test]
    async fn retrying_helper_does_not_retry_a_changed_host_key() {
        let port = crate::port_forward::test_ssh::serve_one(Default::default(), Relay).await;
        let known_hosts = Arc::new(KnownHostsStore::pinned(&[("127.0.0.1", port, WRONG_KEY)]));
        let (calls, result) = count_attempts(port, 3, known_hosts).await;
        assert_eq!(calls, 1);
        let err = result.unwrap_err();
        assert!(
            err.to_string().starts_with(&host_key_warning(port)),
            "{err}"
        );
        assert_eq!(err.code(), None);
    }

    #[tokio::test]
    async fn retrying_helper_max_attempts_one_never_retries() {
        let port = closed_port();
        let (calls, _result) = count_attempts(port, 1, Arc::new(KnownHostsStore::new())).await;
        assert_eq!(calls, 1);
    }

    /// Opens an agent channel back to the client as soon as it opens a session,
    /// like a server that wants to use a forwarded agent.
    struct AgentProbeServer(Option<tokio::sync::oneshot::Sender<bool>>);

    impl russh::server::Handler for AgentProbeServer {
        type Error = russh::Error;

        async fn auth_none(&mut self, _: &str) -> Result<Auth, Self::Error> {
            Ok(Auth::Accept)
        }

        async fn channel_open_session(
            &mut self,
            _: russh::Channel<russh::server::Msg>,
            reply: russh::server::ChannelOpenHandle,
            session: &mut russh::server::Session,
        ) -> Result<(), Self::Error> {
            reply.accept().await;
            let (handle, tx) = (session.handle(), self.0.take());
            tokio::spawn(async move {
                let opened = handle.channel_open_agent().await.is_ok();
                tx.map(|tx| tx.send(opened));
            });
            Ok(())
        }
    }

    struct AgentClient(bool);

    impl russh::client::Handler for AgentClient {
        type Error = russh::Error;

        async fn check_server_key(
            &mut self,
            _: &russh::keys::PublicKeyOrCertificate,
        ) -> Result<bool, Self::Error> {
            Ok(true)
        }

        async fn server_channel_open_agent_forward(
            &mut self,
            channel: russh::Channel<russh::client::Msg>,
            reply: russh::client::ChannelOpenHandle,
            _: &mut russh::client::Session,
        ) -> Result<(), Self::Error> {
            open_agent_channel(self.0, channel, reply).await;
            Ok(())
        }
    }

    #[tokio::test]
    async fn agent_channels_are_refused_without_forwarding() {
        let (tx, rx) = tokio::sync::oneshot::channel();
        let port = crate::port_forward::test_ssh::serve_one(
            Default::default(),
            AgentProbeServer(Some(tx)),
        )
        .await;
        let mut handle =
            russh::client::connect(Default::default(), ("127.0.0.1", port), AgentClient(false))
                .await
                .unwrap();
        assert!(handle.authenticate_none("root").await.unwrap().success());
        let _session = handle.channel_open_session().await.unwrap();
        let opened = tokio::time::timeout(std::time::Duration::from_secs(5), rx)
            .await
            .expect("server never heard back")
            .unwrap();
        assert!(!opened, "the local agent was handed to the server");
    }
}

/// Servers that ask more than a password: a verification code, a second factor after a key.
#[cfg(test)]
mod two_factor_tests {
    use super::{
        authenticate_handle, classify_prompt, wait_for_auth, PromptKind, DEFAULT_AUTH_TIMEOUT,
    };
    use crate::error::{AppError, ErrorCode};
    use crate::ssh::auth_prompt::{answering, AuthAsk, AuthPromptEvent, PromptKindTag};
    use russh::client::Prompt;
    use russh::server::{Auth, Response};
    use russh::MethodKind::{self, KeyboardInteractive, Password, PublicKey};
    use std::borrow::Cow;

    const SECRET: &str = "s3cret";
    const CODE: &str = "123456";

    /// PAM with a second factor: an optional first method accepted with partial
    /// success, then keyboard-interactive rounds, each expecting its answer.
    struct TwoFactorServer {
        first: Option<MethodKind>,
        rounds: Vec<(&'static str, &'static str)>,
        step: usize,
        first_done: bool,
        refuse_first: bool,
    }

    impl TwoFactorServer {
        fn new(first: Option<MethodKind>, rounds: &[(&'static str, &'static str)]) -> Self {
            Self {
                first,
                rounds: rounds.to_vec(),
                step: 0,
                first_done: false,
                refuse_first: false,
            }
        }
        fn methods(&self) -> Vec<MethodKind> {
            self.first
                .into_iter()
                .chain([KeyboardInteractive])
                .collect()
        }
        fn partial(&mut self) -> Auth {
            self.first_done = true;
            Auth::Reject {
                proceed_with_methods: Some((&[KeyboardInteractive][..]).into()),
                partial_success: true,
            }
        }
        fn reject(&self) -> Auth {
            Auth::Reject {
                proceed_with_methods: Some(self.methods().as_slice().into()),
                partial_success: false,
            }
        }
        fn round(&self) -> Auth {
            Auth::Partial {
                name: Cow::Borrowed(""),
                instructions: Cow::Borrowed(""),
                prompts: Cow::Owned(vec![(Cow::Borrowed(self.rounds[self.step].0), false)]),
            }
        }
    }

    impl russh::server::Handler for TwoFactorServer {
        type Error = russh::Error;

        async fn auth_password(&mut self, _: &str, password: &str) -> Result<Auth, Self::Error> {
            Ok(
                if self.first == Some(Password) && password == SECRET && !self.refuse_first {
                    self.partial()
                } else {
                    self.reject()
                },
            )
        }

        async fn auth_publickey(
            &mut self,
            _: &str,
            _: russh::server::VerifiedPublicKey<'_>,
        ) -> Result<Auth, Self::Error> {
            Ok(if self.first == Some(PublicKey) && !self.refuse_first {
                self.partial()
            } else {
                self.reject()
            })
        }

        async fn auth_keyboard_interactive<'a>(
            &'a mut self,
            _: &str,
            _: &str,
            response: Option<Response<'a>>,
        ) -> Result<Auth, Self::Error> {
            if self.first.is_some() && !self.first_done {
                return Ok(self.reject());
            }
            let Some(mut r) = response else {
                return Ok(self.round());
            };
            if r.next().as_deref() != Some(self.rounds[self.step].1.as_bytes()) {
                return Ok(self.reject());
            }
            self.step += 1;
            Ok(if self.step == self.rounds.len() {
                Auth::Accept
            } else {
                self.round()
            })
        }
    }

    fn code(_: &AuthPromptEvent) -> Option<Vec<String>> {
        Some(vec![CODE.into()])
    }

    fn password(_: &AuthPromptEvent) -> Option<Vec<String>> {
        Some(vec![SECRET.into()])
    }

    fn refuse(_: &AuthPromptEvent) -> Option<Vec<String>> {
        None
    }

    fn key() -> String {
        let key: russh::keys::PrivateKey =
            russh::keys::ssh_key::private::Ed25519Keypair::from_seed(&[9; 32]).into();
        key.to_openssh(russh::keys::ssh_key::LineEnding::LF)
            .unwrap()
            .to_string()
    }

    async fn sign_in(
        server: TwoFactorServer,
        password: Option<&str>,
        key: Option<&str>,
        ask: Option<&AuthAsk>,
    ) -> Result<(), AppError> {
        use crate::port_forward::test_ssh::{serve_one, TestClient};
        let config = russh::server::Config {
            methods: server.methods().as_slice().into(),
            auth_rejection_time: std::time::Duration::ZERO,
            auth_rejection_time_initial: Some(std::time::Duration::ZERO),
            ..Default::default()
        };
        let port = serve_one(config, server).await;
        let mut handle =
            russh::client::connect(Default::default(), ("127.0.0.1", port), TestClient)
                .await
                .unwrap();
        let link = super::CheckLink(tokio::sync::watch::channel(super::TailscaleAuth::Idle).1);
        authenticate_handle(
            &mut handle,
            "root",
            password,
            key,
            None,
            link,
            None,
            ask,
            DEFAULT_AUTH_TIMEOUT,
        )
        .await
    }

    #[tokio::test]
    async fn code_prompt_is_asked_and_answered() {
        let (ask, seen) = answering(code);
        let server = TwoFactorServer::new(None, &[("Verification code:", CODE)]);
        sign_in(server, Some(SECRET), None, Some(&ask))
            .await
            .unwrap();
        let events = seen.lock().unwrap();
        assert_eq!(events.len(), 1);
        assert_eq!(events[0].prompts[0].kind, PromptKindTag::Code);
    }

    #[tokio::test]
    async fn password_then_code_in_two_rounds() {
        let (ask, seen) = answering(code);
        let server =
            TwoFactorServer::new(None, &[("Password:", SECRET), ("Verification code:", CODE)]);
        sign_in(server, Some(SECRET), None, Some(&ask))
            .await
            .unwrap();
        let events = seen.lock().unwrap();
        assert_eq!(
            events.len(),
            1,
            "the stored password is sent without asking"
        );
        assert_eq!(events[0].prompts[0].text, "Verification code:");
    }

    #[tokio::test]
    async fn publickey_partial_success_continues_to_keyboard_interactive() {
        let (ask, _) = answering(code);
        let server = TwoFactorServer::new(Some(PublicKey), &[("Verification code:", CODE)]);
        let key = key();
        sign_in(server, None, Some(&key), Some(&ask)).await.unwrap();
    }

    #[tokio::test]
    async fn password_partial_success_continues_to_keyboard_interactive() {
        let (ask, _) = answering(code);
        let server = TwoFactorServer::new(Some(Password), &[("Verification code:", CODE)]);
        sign_in(server, Some(SECRET), None, Some(&ask))
            .await
            .unwrap();
    }

    #[tokio::test]
    async fn no_credentials_keep_the_no_auth_error_even_with_ask() {
        let (ask, seen) = answering(password);
        let server = TwoFactorServer::new(None, &[("Password:", SECRET)]);
        let err = sign_in(server, None, None, Some(&ask)).await.unwrap_err();
        assert!(
            err.to_string()
                .contains("No authentication method provided"),
            "{err}"
        );
        assert!(seen.lock().unwrap().is_empty());
    }

    #[tokio::test]
    async fn a_rejected_key_without_password_is_not_turned_into_a_question() {
        let (ask, seen) = answering(password);
        let mut server = TwoFactorServer::new(Some(PublicKey), &[("Password:", SECRET)]);
        server.refuse_first = true;
        let key = key();
        let err = sign_in(server, None, Some(&key), Some(&ask))
            .await
            .unwrap_err();
        assert_eq!(err.code(), Some(ErrorCode::SshKeyRejected));
        assert!(seen.lock().unwrap().is_empty());
    }

    #[tokio::test]
    async fn a_partial_key_without_password_asks_for_the_password() {
        let (ask, seen) = answering(password);
        let server = TwoFactorServer::new(Some(PublicKey), &[("Password:", SECRET)]);
        let key = key();
        sign_in(server, None, Some(&key), Some(&ask)).await.unwrap();
        assert_eq!(
            seen.lock().unwrap()[0].prompts[0].kind,
            PromptKindTag::Password
        );
    }

    #[tokio::test]
    async fn without_ask_a_code_prompt_is_unanswerable() {
        let server = TwoFactorServer::new(None, &[("Verification code:", CODE)]);
        let err = sign_in(server, Some(SECRET), None, None).await.unwrap_err();
        assert_eq!(err.code(), Some(ErrorCode::SshPromptUnanswerable));
    }

    #[tokio::test]
    async fn a_refused_question_cancels_the_sign_in() {
        let (ask, _) = answering(refuse);
        let server = TwoFactorServer::new(None, &[("Verification code:", CODE)]);
        let err = sign_in(server, Some(SECRET), None, Some(&ask))
            .await
            .unwrap_err();
        assert_eq!(err.code(), Some(ErrorCode::SshPromptCancelled));
    }

    #[tokio::test]
    async fn second_password_prompt_is_still_rejected() {
        let (ask, seen) = answering(password);
        let prompt = Prompt {
            prompt: "Password:".into(),
            echo: false,
        };
        let mut sent = true;
        let err = super::answer_prompts(&[prompt], "", "", Some(SECRET), &mut sent, Some(&ask))
            .await
            .unwrap_err();
        assert_eq!(err.code(), Some(ErrorCode::SshPasswordRejected));
        assert!(
            seen.lock().unwrap().is_empty(),
            "a second password prompt is not asked"
        );
    }

    #[tokio::test(start_paused = true)]
    async fn open_prompt_outlasts_auth_timeout() {
        let (tx, rx) = tokio::sync::watch::channel(true);
        let link = super::CheckLink(tokio::sync::watch::channel(super::TailscaleAuth::Idle).1);
        let slow = async {
            tokio::time::sleep(DEFAULT_AUTH_TIMEOUT + std::time::Duration::from_secs(5)).await;
            Ok(())
        };
        wait_for_auth(slow, link.clone(), None, Some(rx), DEFAULT_AUTH_TIMEOUT)
            .await
            .unwrap();
        drop(tx);
        let slow = async {
            tokio::time::sleep(DEFAULT_AUTH_TIMEOUT + std::time::Duration::from_secs(5)).await;
            Ok(())
        };
        let err = wait_for_auth(slow, link, None, None, DEFAULT_AUTH_TIMEOUT)
            .await
            .unwrap_err();
        assert_eq!(err.code(), Some(ErrorCode::SshAuthTimeout));
    }

    #[tokio::test(start_paused = true)]
    async fn a_configured_auth_timeout_replaces_the_default() {
        let link = super::CheckLink(tokio::sync::watch::channel(super::TailscaleAuth::Idle).1);
        let timeout = std::time::Duration::from_secs(90);
        let task = tokio::spawn(wait_for_auth(
            std::future::pending(),
            link,
            None,
            None,
            timeout,
        ));
        tokio::task::yield_now().await;
        tokio::time::advance(DEFAULT_AUTH_TIMEOUT + std::time::Duration::from_secs(1)).await;
        tokio::task::yield_now().await;
        assert!(!task.is_finished());
        tokio::time::advance(timeout).await;
        let err = task.await.unwrap().unwrap_err();
        assert_eq!(err.code(), Some(ErrorCode::SshAuthTimeout));
        let AppError::Coded { params, .. } = err else {
            unreachable!()
        };
        assert_eq!(params["seconds"], "90");
    }

    #[test]
    fn auth_timeout_defaults_and_clamps() {
        use super::auth_timeout;
        use std::time::Duration;
        assert_eq!(auth_timeout(None), DEFAULT_AUTH_TIMEOUT);
        assert_eq!(auth_timeout(Some(1)), Duration::from_secs(5));
        assert_eq!(auth_timeout(Some(10_000)), Duration::from_secs(600));
        assert_eq!(auth_timeout(Some(45)), Duration::from_secs(45));
    }

    #[test]
    fn classify_prompt_tells_code_from_password() {
        let p = |text: &str| Prompt {
            prompt: text.into(),
            echo: false,
        };
        assert!(matches!(
            classify_prompt(&p("Verification code:")),
            PromptKind::Code
        ));
        assert!(matches!(
            classify_prompt(&p("One-time password (OATH) for root:")),
            PromptKind::Code
        ));
        assert!(matches!(
            classify_prompt(&p("Enter your 2FA token:")),
            PromptKind::Code
        ));
        assert!(matches!(
            classify_prompt(&p("Password:")),
            PromptKind::Password
        ));
        assert!(matches!(
            classify_prompt(&p("Favourite colour?")),
            PromptKind::Other
        ));
        assert!(matches!(
            classify_prompt(&p("Passcode or option (1-3):")),
            PromptKind::Code
        ));
        for text in [
            "Password for root@otp-relay:",
            "Password for tokenadmin:",
            "Password for token:",
            "(admin@2fa-gw) Password:",
            "Password for root@current-db:",
        ] {
            assert!(
                matches!(classify_prompt(&p(text)), PromptKind::Password),
                "{text}"
            );
        }
    }
}
