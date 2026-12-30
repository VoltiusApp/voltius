//! Unified application error type.
//!
//! `AppError` is the single error type that backend logic and Tauri commands
//! converge on. It carries rich typed variants internally (so `?` can convert
//! `io::Error`, `serde_json::Error`, …). An error without an [`ErrorCode`]
//! **serializes as a plain string** — the exact same wire shape Tauri commands
//! have always returned with `Result<T, String>`. One with a code serializes as
//! `{ code, message, params? }` so the frontend can translate it; its message is
//! the same English text the bare string would have been, and the frontend turns
//! the object back into an `Error` whose `String()` is that message.
//!
//! Migration is intentionally module-by-module; see the Phase 1 refactor plan.
//! A code only reaches the frontend through commands returning `AppError` —
//! `?` into a `Result<T, String>` keeps the message and drops the code.

use crate::device_files::link::READ_ONLY_MESSAGE;
use std::collections::BTreeMap;
use std::fmt::Display;
use std::io::ErrorKind;
use thiserror::Error;

/// Declares [`ErrorCode`] and, for the translation-coverage test, every variant.
macro_rules! error_codes {
    ($($variant:ident),* $(,)?) => {
        /// Why an operation failed, as a stable key the frontend translates
        /// (`errors.<code>` in src/i18n/locales/*/errors.json). Mirrored by
        /// `BackendErrorCode` in src/services/backendErrors.ts.
        #[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize)]
        #[serde(rename_all = "kebab-case")]
        pub enum ErrorCode {
            $($variant),*
        }

        #[cfg(test)]
        impl ErrorCode {
            pub const ALL: &[ErrorCode] = &[$(ErrorCode::$variant),*];
        }
    };
}

error_codes! {
    // Filesystems (local and remote) and sockets.
    PermissionDenied,
    NotFound,
    AlreadyExists,
    StorageFull,
    ReadOnlyFilesystem,
    ConnectionRefused,
    HostUnreachable,
    TimedOut,
    ConnectionLost,
    // File transfers.
    ConnectionLostResumable,
    TransferVerifyFailed,
    TransferSourceChanged,
    // Editor saves.
    FileChangedSinceRead,
    // Port forwarding. Params: `port` and `attempts` for PortInUse, `address`
    // for BindAddressUnavailable.
    PortInUse,
    BindAddressUnavailable,
    RemoteForwardDenied,
    // SSH key exchange. Params: `offered`, the server's list for the failed kind.
    SshLegacyAlgorithmsRequired,
    SshNoCommonAlgorithm,
    // The server's answer broke the key exchange, most often a Diffie-Hellman group below the minimum.
    SshKeyExchangeFailed,
    // SSH authentication. Params: `prompt` / `methods` / `seconds` / `minutes`,
    // `expired` for SshKeyCertificateExpired, `error` for SshAgentUnavailable,
    // `count` for SshAgentTooManyKeys, `path` for SshAgentPathInvalid.
    SshKeyRejected,
    SshKeyCertificateMismatch,
    SshKeyCertificateExpired,
    SshKeyCertificateRejected,
    SshSecurityKeyUnsupported,
    SshAgentUnavailable,
    SshAgentEmpty,
    SshAgentKeyMissing,
    SshAgentKeyRejected,
    SshAgentTooManyKeys,
    SshAgentRefused,
    SshAgentPathInvalid,
    SshPasswordRejected,
    SshPasswordExpired,
    SshPromptUnanswerable,
    SshPromptCancelled,
    SshNoUsableAuthMethod,
    SshAuthTimeout,
    SshTailscaleCheckDenied,
    SshTailscaleCheckTimeout,
    SshTailscaleCheckRequired,
    // NetBird SSH sign-in. Params: `fingerprint` for SshNetbirdPinMismatch.
    SshNetbirdSsoRequired,
    SshNetbirdSettingsInvalid,
    SshNetbirdEndpointOrigin,
    SshNetbirdProviderUnreachable,
    SshNetbirdProviderError,
    SshNetbirdDeviceFlowDeclined,
    SshNetbirdExpired,
    SshNetbirdDenied,
    SshNetbirdRejected,
    SshNetbirdAuthFailed,
    SshNetbirdPinMismatch,
    // SSH host certificates. Params: `host` (IPv6 in brackets, for display), `port`, and `authority` where one signed it.
    SshHostCertificateRequired,
    SshHostCertificateExpired,
    SshHostCertificateWrongHost,
    SshHostCertificateInvalid,
    // Certificate authority form. Params: `pattern` / `algorithm`.
    HostPatternsMissing,
    HostPatternInvalid,
    HostPatternsTooLong,
    AuthorityKeyInvalid,
    AuthorityKeyUnsupported,
    // Commands run in the background.
    CommandLinesUnsupported,
    CommandEnvUnavailable,
    // HTTP file servers (WebDAV).
    LoginRejected,
    ResourceLocked,
    // Vault access. Shares its first two codes with the frontend's own VaultError.
    // Params: `role` for VaultRoleReadOnly.
    VaultLocked,
    VaultUnreadable,
    VaultSignInRequired,
    VaultReadOnly,
    VaultRoleReadOnly,
    VaultPermissionsUnavailable,
    VaultPermissionsCorrupted,
    // Port knocking.
    KnockUdpViaProxy,
    KnockViaProxyCommand,
    // Proxy commands. Params: `command` for ProxyCommandNotTrusted, `token`,
    // `name`, `error` and `output` for the ones named after them.
    ProxyCommandNotTrusted,
    ProxyCommandUnsupported,
    ProxyCommandEmpty,
    ProxyCommandHiddenCharacters,
    ProxyCommandToken,
    ProxyCommandNoUser,
    ProxyCommandName,
    ProxyCommandStartFailed,
    ProxyCommandQuitEarly,
    // Local terminal hosts. Params: `command` for
    // LocalHostNotTrusted, `path` for LocalHostWorkingDirectoryNotFound,
    // `field` for LocalHostSettingsInvalid.
    LocalHostNotTrusted,
    LocalHostSettingsHiddenCharacters,
    LocalHostSettingsInvalid,
    LocalHostWorkingDirectoryNotFound,
    // My devices file access.
    DeviceFileAccessOff,
    DeviceAccessDenied,
    DeviceApprovalTimedOut,
    DeviceBusy,
    DeviceUnreachable,
    DeviceAccessExpired,
    DeviceReadOnly,
    DeviceForgotten,
    // Database clients. Params: `row` for DbConflict, `table` and `details` for DbCopyTableKept,
    // `refusal` (a `CopyRefusal` as JSON) for DbCopyRefused.
    DbReadOnly,
    DbTlsFailed,
    DbCancelled,
    DbClosed,
    DbConflict,
    DbCopyTableKept,
    DbCopyRefused,
    DbNotExplainable,
    DbDesignStale,
    DbDesignChanged,
    DbDesignBlocked,
    // Remote desktops. Params: `reason` for DesktopSignInRefused, `needed` and `free` for
    // DesktopNotEnoughSpace, `name` for DesktopRemoteUnreadable, `error` for the ones that
    // wrap a local failure.
    DesktopSignInRefused,
    DesktopNotEnoughSpace,
    DesktopFilesGone,
    DesktopRemoteClipboardChanged,
    DesktopFilesRefused,
    DesktopRemoteUnreadable,
    DesktopSaveFailed,
    DesktopNoFileCopy,
    DesktopFilesNotAccepted,
    DesktopFilesReplaced,
    DesktopFilesNewerOffer,
    DesktopFilesLocalCopy,
    DesktopFilesRemoteCopy,
    DesktopFilesUnreadable,
    DesktopSessionEnded,
    DesktopFilesUnavailable,
    DesktopZipFailed,
    DesktopNotFetched,
    // RD Gateway. Params: `host` for DesktopGatewayNotAllowed and DesktopGatewayUnreached,
    // `reason` for DesktopGatewayFailed, `address` for DesktopMaybeGateway.
    DesktopGatewaySignInRefused,
    DesktopGatewayNotAllowed,
    DesktopGatewayUnreached,
    DesktopGatewayFailed,
    DesktopMaybeGateway,
}

/// A lower-level failure whose cause may have an [`ErrorCode`]. The one place
/// each library's error kinds are mapped; sites wrap them with [`AppError::caused`].
pub trait Classify {
    fn error_code(&self) -> Option<ErrorCode>;

    /// Values the code's translation interpolates, or that name where it failed.
    fn error_params(&self) -> Vec<(&'static str, String)> {
        Vec::new()
    }
}

impl Classify for ErrorKind {
    fn error_code(&self) -> Option<ErrorCode> {
        use ErrorCode as C;
        Some(match self {
            ErrorKind::PermissionDenied => C::PermissionDenied,
            ErrorKind::NotFound => C::NotFound,
            ErrorKind::AlreadyExists => C::AlreadyExists,
            ErrorKind::StorageFull | ErrorKind::QuotaExceeded => C::StorageFull,
            ErrorKind::ReadOnlyFilesystem => C::ReadOnlyFilesystem,
            ErrorKind::ConnectionRefused => C::ConnectionRefused,
            ErrorKind::HostUnreachable | ErrorKind::NetworkUnreachable | ErrorKind::NetworkDown => {
                C::HostUnreachable
            }
            ErrorKind::TimedOut => C::TimedOut,
            ErrorKind::ConnectionReset
            | ErrorKind::ConnectionAborted
            | ErrorKind::BrokenPipe
            | ErrorKind::UnexpectedEof => C::ConnectionLost,
            _ => return None,
        })
    }
}

/// An `AppError` carried inside an io error keeps its own code.
impl Classify for std::io::Error {
    fn error_code(&self) -> Option<ErrorCode> {
        match self.get_ref().and_then(|e| e.downcast_ref::<AppError>()) {
            Some(inner) => inner.code(),
            None => self.kind().error_code(),
        }
    }

    fn error_params(&self) -> Vec<(&'static str, String)> {
        match self.get_ref().and_then(|e| e.downcast_ref::<AppError>()) {
            Some(AppError::Coded { params, .. }) => {
                params.iter().map(|(k, v)| (*k, v.clone())).collect()
            }
            _ => Vec::new(),
        }
    }
}

impl Classify for crate::knock::KnockError {
    fn error_code(&self) -> Option<ErrorCode> {
        match self {
            crate::knock::KnockError::UdpViaProxy => Some(ErrorCode::KnockUdpViaProxy),
            crate::knock::KnockError::ViaProxyCommand => Some(ErrorCode::KnockViaProxyCommand),
            crate::knock::KnockError::Io(e) => e.error_code(),
        }
    }
}

impl Classify for russh::Error {
    fn error_code(&self) -> Option<ErrorCode> {
        match self {
            russh::Error::IO(io) => io.error_code(),
            russh::Error::ConnectionTimeout | russh::Error::Elapsed(_) => Some(ErrorCode::TimedOut),
            russh::Error::HUP | russh::Error::Disconnect | russh::Error::KeepaliveTimeout => {
                Some(ErrorCode::ConnectionLost)
            }
            russh::Error::NoCommonAlgo { kind, theirs, .. } => Some(
                if crate::ssh::client::legacy_algorithms_match(kind, theirs) {
                    ErrorCode::SshLegacyAlgorithmsRequired
                } else {
                    ErrorCode::SshNoCommonAlgorithm
                },
            ),
            russh::Error::KexInit => Some(ErrorCode::SshKeyExchangeFailed),
            _ => None,
        }
    }

    fn error_params(&self) -> Vec<(&'static str, String)> {
        match self {
            russh::Error::NoCommonAlgo { theirs, .. } => {
                vec![("offered", crate::ssh::client::offered_algorithms(theirs))]
            }
            russh::Error::IO(io) => io.error_params(),
            _ => Vec::new(),
        }
    }
}

/// The server's status, or the channel under the SFTP session.
impl Classify for russh_sftp::client::error::Error {
    fn error_code(&self) -> Option<ErrorCode> {
        use russh_sftp::client::error::Error as Sftp;
        use russh_sftp::protocol::StatusCode;
        match self {
            Sftp::Status(s) => match s.status_code {
                StatusCode::PermissionDenied if s.error_message == READ_ONLY_MESSAGE => {
                    Some(ErrorCode::DeviceReadOnly)
                }
                StatusCode::NoSuchFile => Some(ErrorCode::NotFound),
                StatusCode::PermissionDenied => Some(ErrorCode::PermissionDenied),
                StatusCode::NoConnection | StatusCode::ConnectionLost => {
                    Some(ErrorCode::ConnectionLost)
                }
                _ => None,
            },
            Sftp::Timeout => Some(ErrorCode::TimedOut),
            Sftp::IO(_) => Some(ErrorCode::ConnectionLost),
            _ => None,
        }
    }
}

/// A proxy's own verdicts (a refused CONNECT, a SOCKS reply) have no code;
/// failing to reach it, or it never answering, do, and name the proxy.
impl Classify for crate::proxy::ProxyError {
    fn error_code(&self) -> Option<ErrorCode> {
        use crate::proxy::ProxyError as P;
        match self {
            P::Direct(e) | P::Unreachable { source: e, .. } => e.error_code(),
            P::Timeout { .. } => Some(ErrorCode::TimedOut),
            P::CommandNotTrusted { .. } => Some(ErrorCode::ProxyCommandNotTrusted),
            P::Command(e) => Some(e.code()),
            P::Rejected { .. } | P::Socks { .. } | P::Protocol { .. } => None,
        }
    }

    fn error_params(&self) -> Vec<(&'static str, String)> {
        use crate::proxy::ProxyError as P;
        match self {
            P::Unreachable { proxy, .. } | P::Timeout { proxy } => vec![("proxy", proxy.clone())],
            P::CommandNotTrusted { command } => vec![("command", command.clone())],
            P::Command(e) => e.params(),
            _ => Vec::new(),
        }
    }
}

/// A host-key verdict is shown as is, so it has no code.
impl Classify for crate::ssh::client::HopError {
    fn error_code(&self) -> Option<ErrorCode> {
        use crate::ssh::client::HopError as H;
        match self {
            H::Knock(e) => e.error_code(),
            H::AfterKnock(e) => e.error_code(),
            H::Proxy(e) => e.error_code(),
            H::Ssh(e) => e.error_code(),
            H::Coded(e) => e.code(),
            H::HostKey(_) => None,
        }
    }

    fn error_params(&self) -> Vec<(&'static str, String)> {
        use crate::ssh::client::HopError as H;
        match self {
            H::AfterKnock(e) => e.error_params(),
            H::Proxy(e) => e.error_params(),
            H::Ssh(e) => e.error_params(),
            H::Knock(_) | H::HostKey(_) | H::Coded(_) => Vec::new(),
        }
    }
}

impl Classify for voltius_db::DbError {
    fn error_code(&self) -> Option<ErrorCode> {
        use voltius_db::DbErrorKind as K;
        if self.kept_table.is_some() {
            return Some(ErrorCode::DbCopyTableKept);
        }
        if self.copy_refused.is_some() {
            return Some(ErrorCode::DbCopyRefused);
        }
        match self.kind {
            K::Auth => Some(ErrorCode::LoginRejected),
            K::Timeout => Some(ErrorCode::TimedOut),
            K::Tls => Some(ErrorCode::DbTlsFailed),
            K::ReadOnly => Some(ErrorCode::DbReadOnly),
            K::Cancelled => Some(ErrorCode::DbCancelled),
            K::Closed => Some(ErrorCode::DbClosed),
            K::Conflict => Some(ErrorCode::DbConflict),
            K::NotExplainable => Some(ErrorCode::DbNotExplainable),
            K::Stale => Some(ErrorCode::DbDesignStale),
            K::Changed => Some(ErrorCode::DbDesignChanged),
            K::Blocked => Some(ErrorCode::DbDesignBlocked),
            K::Network | K::Syntax | K::NotFound | K::Unsupported | K::Other => None,
        }
    }

    fn error_params(&self) -> Vec<(&'static str, String)> {
        let row = self.row.iter().map(|row| ("row", row.clone()));
        let statement = self.statement.iter().map(|n| ("statement", n.to_string()));
        let kept = self.kept_table.iter();
        let kept =
            kept.flat_map(|table| [("table", table.clone()), ("details", self.message.clone())]);
        let refused = self.copy_refused.iter();
        let refused = refused.map(|r| ("refusal", serde_json::to_string(r).unwrap_or_default()));
        row.chain(statement).chain(kept).chain(refused).collect()
    }
}

#[derive(Debug, Error)]
pub enum AppError {
    #[error("{0}")]
    Io(#[from] std::io::Error),

    #[error("{0}")]
    Json(#[from] serde_json::Error),

    /// Catch-all for string-literal / formatted messages (e.g. "store is locked").
    /// Preserves the exact text callers used before the unified type existed.
    #[error("{0}")]
    Msg(String),

    /// A failure the frontend can name in the user's language. `message` is the
    /// English text logs and not-yet-migrated string callers see.
    #[error("{message}")]
    Coded {
        code: ErrorCode,
        message: String,
        params: BTreeMap<&'static str, String>,
    },
}

impl AppError {
    pub fn coded(code: ErrorCode, message: impl Into<String>) -> Self {
        AppError::Coded {
            code,
            message: message.into(),
            params: BTreeMap::new(),
        }
    }

    /// Adds a value the translation interpolates (`{{key}}`). No-op on an
    /// uncoded error, which has no translation to fill.
    pub fn with_param(mut self, key: &'static str, value: impl ToString) -> Self {
        if let AppError::Coded { params, .. } = &mut self {
            params.insert(key, value.to_string());
        }
        self
    }

    /// `"{context}: {cause}"` — the text such sites always built — coded after
    /// the cause when it has one.
    pub fn caused(context: impl Display, cause: &(impl Classify + Display)) -> Self {
        Self::maybe_coded(cause, format!("{context}: {cause}"))
    }

    /// `cause`'s own text, coded after it when it has a code.
    pub fn classified(cause: &(impl Classify + Display)) -> Self {
        Self::maybe_coded(cause, cause.to_string())
    }

    fn maybe_coded(cause: &impl Classify, message: String) -> Self {
        let Some(code) = cause.error_code() else {
            return AppError::Msg(message);
        };
        cause
            .error_params()
            .into_iter()
            .fold(AppError::coded(code, message), |err, (k, v)| {
                err.with_param(k, v)
            })
    }

    pub fn code(&self) -> Option<ErrorCode> {
        match self {
            AppError::Coded { code, .. } => Some(*code),
            AppError::Io(e) => e.error_code(),
            AppError::Json(_) | AppError::Msg(_) => None,
        }
    }
}

impl From<voltius_db::DbError> for AppError {
    fn from(e: voltius_db::DbError) -> Self {
        let message = e.message.clone();
        Self::maybe_coded(&e, message)
    }
}

impl From<voltius_desktop::DesktopError> for AppError {
    fn from(e: voltius_desktop::DesktopError) -> Self {
        match e {
            voltius_desktop::DesktopError::AuthFailed(ref reason) => {
                AppError::coded(ErrorCode::DesktopSignInRefused, e.to_string())
                    .with_param("reason", reason)
            }
            voltius_desktop::DesktopError::Gateway(ref gateway) => {
                use voltius_desktop::rdp::GatewayError as G;
                let (code, param) = match gateway {
                    G::SignInRefused => (ErrorCode::DesktopGatewaySignInRefused, None),
                    G::NotAllowed(host) => {
                        (ErrorCode::DesktopGatewayNotAllowed, Some(("host", host)))
                    }
                    G::Unreached(host) => {
                        (ErrorCode::DesktopGatewayUnreached, Some(("host", host)))
                    }
                    G::Failed(reason) => {
                        (ErrorCode::DesktopGatewayFailed, Some(("reason", reason)))
                    }
                };
                let coded = AppError::coded(code, e.to_string());
                match param {
                    Some((key, value)) => coded.with_param(key, value),
                    None => coded,
                }
            }
            _ => AppError::Msg(e.to_string()),
        }
    }
}

impl From<voltius_desktop::TransferError> for AppError {
    fn from(e: voltius_desktop::TransferError) -> Self {
        use voltius_desktop::TransferError as T;
        use ErrorCode as C;
        let message = e.to_string();
        let (code, param) = match &e {
            T::Cancelled | T::Protocol(_) => return AppError::Msg(message),
            T::Gone => (C::DesktopFilesGone, None),
            T::RemoteChanged => (C::DesktopRemoteClipboardChanged, None),
            T::Refused => (C::DesktopFilesRefused, None),
            T::RemoteUnreadable(name) => (C::DesktopRemoteUnreadable, Some(("name", name))),
            T::Save(error) => (C::DesktopSaveFailed, Some(("error", error))),
            T::NoFileCopy => (C::DesktopNoFileCopy, None),
            T::NotAccepted => (C::DesktopFilesNotAccepted, None),
            T::Replaced => (C::DesktopFilesReplaced, None),
            T::NewerOffer => (C::DesktopFilesNewerOffer, None),
            T::LocalCopy => (C::DesktopFilesLocalCopy, None),
            T::RemoteCopy => (C::DesktopFilesRemoteCopy, None),
            T::Unreadable(error) => (C::DesktopFilesUnreadable, Some(("error", error))),
            T::SessionEnded => (C::DesktopSessionEnded, None),
        };
        let coded = AppError::coded(code, message);
        match param {
            Some((key, value)) => coded.with_param(key, value),
            None => coded,
        }
    }
}

impl From<String> for AppError {
    fn from(s: String) -> Self {
        AppError::Msg(s)
    }
}

impl From<&str> for AppError {
    fn from(s: &str) -> Self {
        AppError::Msg(s.to_string())
    }
}

/// Lets not-yet-migrated `Result<T, String>` callers use `?` on a
/// `Result<T, AppError>` transparently during the incremental rollout.
impl From<AppError> for String {
    fn from(e: AppError) -> Self {
        e.to_string()
    }
}

/// A bare string for an uncoded error, so Tauri's IPC layer hands the frontend
/// the same value it always received from `Result<T, String>`; otherwise
/// `{ code, message, params? }`.
impl serde::Serialize for AppError {
    fn serialize<S>(&self, serializer: S) -> Result<S::Ok, S::Error>
    where
        S: serde::Serializer,
    {
        use serde::ser::SerializeMap;
        let Some(code) = self.code() else {
            return serializer.serialize_str(&self.to_string());
        };
        let mut map = serializer.serialize_map(None)?;
        map.serialize_entry("code", &code)?;
        map.serialize_entry("message", &self.to_string())?;
        if let AppError::Coded { params, .. } = self {
            if !params.is_empty() {
                map.serialize_entry("params", params)?;
            }
        }
        map.end()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn serializes_to_a_bare_json_string() {
        let err = AppError::from(std::io::Error::other("boom"));
        let json = serde_json::to_string(&err).unwrap();
        // A JSON string, not an object/tagged-enum — this is the IPC contract.
        assert!(json.starts_with('"') && json.ends_with('"'));
        assert_eq!(json, serde_json::to_string(&err.to_string()).unwrap());
    }

    #[test]
    fn msg_variant_preserves_exact_text() {
        let err: AppError = "Secrets store is locked".into();
        assert_eq!(err.to_string(), "Secrets store is locked");
        assert_eq!(
            serde_json::to_string(&err).unwrap(),
            "\"Secrets store is locked\""
        );
    }

    #[test]
    fn into_string_round_trips_for_incremental_callers() {
        let err = AppError::Msg("nope".into());
        let s: String = err.into();
        assert_eq!(s, "nope");
    }

    #[test]
    fn a_coded_error_carries_its_code_beside_the_english_message() {
        let err = AppError::coded(ErrorCode::VaultRoleReadOnly, "No write access (viewer)")
            .with_param("role", "viewer");
        assert_eq!(
            serde_json::to_value(&err).unwrap(),
            serde_json::json!({
                "code": "vault-role-read-only",
                "message": "No write access (viewer)",
                "params": { "role": "viewer" },
            })
        );
        // Callers still on `Result<T, String>` see the message alone.
        assert_eq!(String::from(err), "No write access (viewer)");
    }

    #[test]
    fn a_coded_error_without_params_omits_them() {
        let err = AppError::coded(ErrorCode::VaultLocked, "Secrets store is locked");
        assert_eq!(
            serde_json::to_value(&err).unwrap(),
            serde_json::json!({ "code": "vault-locked", "message": "Secrets store is locked" })
        );
    }

    #[test]
    fn an_io_error_with_a_known_kind_is_coded() {
        let err = AppError::from(std::io::Error::from(ErrorKind::PermissionDenied));
        let json = serde_json::to_value(&err).unwrap();
        assert_eq!(json["code"], "permission-denied");
        assert_eq!(json["message"], err.to_string());
    }

    #[test]
    fn params_are_ignored_on_an_uncoded_error() {
        let err = AppError::Msg("plain".into()).with_param("x", 1);
        assert_eq!(serde_json::to_string(&err).unwrap(), "\"plain\"");
    }

    #[test]
    fn caused_keeps_the_context_message_and_the_causes_code() {
        let denied = std::io::Error::from(ErrorKind::PermissionDenied);
        let err = AppError::caused("Read failed", &denied);
        assert_eq!(err.to_string(), format!("Read failed: {denied}"));
        assert_eq!(err.code(), Some(ErrorCode::PermissionDenied));

        let other = AppError::caused("Read failed", &std::io::Error::other("odd"));
        assert_eq!(other.code(), None);
        assert_eq!(
            serde_json::to_string(&other).unwrap(),
            "\"Read failed: odd\""
        );
    }

    #[test]
    fn io_kinds_map_to_codes() {
        use ErrorCode as C;
        for (kind, want) in [
            (ErrorKind::PermissionDenied, Some(C::PermissionDenied)),
            (ErrorKind::NotFound, Some(C::NotFound)),
            (ErrorKind::AlreadyExists, Some(C::AlreadyExists)),
            (ErrorKind::StorageFull, Some(C::StorageFull)),
            (ErrorKind::QuotaExceeded, Some(C::StorageFull)),
            (ErrorKind::ConnectionRefused, Some(C::ConnectionRefused)),
            (ErrorKind::NetworkUnreachable, Some(C::HostUnreachable)),
            (ErrorKind::TimedOut, Some(C::TimedOut)),
            (ErrorKind::BrokenPipe, Some(C::ConnectionLost)),
            (ErrorKind::AddrInUse, None),
            (ErrorKind::Other, None),
        ] {
            assert_eq!(kind.error_code(), want, "{kind:?}");
        }
    }

    #[test]
    fn ssh_errors_map_to_codes() {
        let refused = russh::Error::IO(std::io::Error::from(ErrorKind::ConnectionRefused));
        assert_eq!(refused.error_code(), Some(ErrorCode::ConnectionRefused));
        assert_eq!(
            russh::Error::ConnectionTimeout.error_code(),
            Some(ErrorCode::TimedOut)
        );
        assert_eq!(russh::Error::NotAuthenticated.error_code(), None);
    }

    #[test]
    fn an_unreachable_proxy_is_named_beside_the_hosts_code() {
        use crate::proxy::ProxyError;
        use crate::ssh::client::HopError;
        let refused = HopError::Proxy(ProxyError::Unreachable {
            proxy: "corp:3128".into(),
            source: std::io::Error::from(ErrorKind::ConnectionRefused),
        });
        let json = serde_json::to_value(AppError::caused("Connection failed", &refused)).unwrap();
        assert_eq!(json["code"], "connection-refused");
        assert_eq!(json["params"]["proxy"], "corp:3128");

        let target = HopError::Proxy(ProxyError::Direct(std::io::Error::from(
            ErrorKind::ConnectionRefused,
        )));
        let json = serde_json::to_value(AppError::caused("Connection failed", &target)).unwrap();
        assert_eq!(json["code"], "connection-refused");
        assert!(json.get("params").is_none());
    }

    #[test]
    fn sftp_statuses_map_to_codes() {
        use russh_sftp::client::error::Error as Sftp;
        use russh_sftp::protocol::{Status, StatusCode};
        let status = |status_code| {
            Sftp::Status(Status {
                id: 0,
                status_code,
                error_message: String::new(),
                language_tag: String::new(),
            })
        };
        for (code, want) in [
            (StatusCode::NoSuchFile, Some(ErrorCode::NotFound)),
            (
                StatusCode::PermissionDenied,
                Some(ErrorCode::PermissionDenied),
            ),
            (StatusCode::ConnectionLost, Some(ErrorCode::ConnectionLost)),
            (StatusCode::NoConnection, Some(ErrorCode::ConnectionLost)),
            // v3 servers answer "Failure" for a full disk, an existing
            // directory and most else: nothing to name.
            (StatusCode::Failure, None),
        ] {
            assert_eq!(status(code).error_code(), want, "{code:?}");
        }
        assert_eq!(Sftp::Timeout.error_code(), Some(ErrorCode::TimedOut));
    }

    #[test]
    fn a_gateway_failure_is_coded_by_what_went_wrong() {
        use voltius_desktop::rdp::GatewayError;
        let coded = |e: GatewayError| AppError::from(voltius_desktop::DesktopError::from(e)).code();
        let refused = coded(GatewayError::SignInRefused);
        assert_eq!(refused, Some(ErrorCode::DesktopGatewaySignInRefused));
        let denied = coded(GatewayError::NotAllowed("pc".into()));
        assert_eq!(denied, Some(ErrorCode::DesktopGatewayNotAllowed));
        let failed = coded(GatewayError::Failed("tls".into()));
        assert_eq!(failed, Some(ErrorCode::DesktopGatewayFailed));
    }

    #[test]
    fn a_refused_desktop_sign_in_is_coded_with_its_reason() {
        let e = AppError::from(voltius_desktop::DesktopError::AuthFailed(
            "bad password".into(),
        ));
        assert_eq!(e.code(), Some(ErrorCode::DesktopSignInRefused));
        assert_eq!(e.to_string(), "Authentication failed: bad password");
        let ended = AppError::from(voltius_desktop::DesktopError::Ended("bye".into()));
        assert_eq!(ended.code(), None);
    }

    #[test]
    fn file_copy_failures_are_coded_but_a_cancel_stays_plain() {
        use voltius_desktop::TransferError as T;
        let json = |e: T| serde_json::to_value(AppError::from(e)).unwrap();
        assert_eq!(json(T::Cancelled), "Cancelled");
        let gone = json(T::Gone);
        assert_eq!(gone["code"], "desktop-files-gone");
        assert_eq!(gone["message"], T::Gone.to_string());
        let unreadable = json(T::RemoteUnreadable("a.txt".into()));
        assert_eq!(unreadable["code"], "desktop-remote-unreadable");
        assert_eq!(unreadable["params"]["name"], "a.txt");
        let save = json(T::Save("disk full".into()));
        assert_eq!(save["params"]["error"], "disk full");
        assert_eq!(json(T::LocalCopy)["code"], "desktop-files-local-copy");
    }

    /// Every code the backend can send has an English translation; the locale
    /// parity test carries it to the other languages.
    #[test]
    fn every_code_has_an_english_translation() {
        let en: serde_json::Value =
            serde_json::from_str(include_str!("../../src/i18n/locales/en/errors.json")).unwrap();
        for code in ErrorCode::ALL {
            let key = serde_json::to_value(code).unwrap();
            let key = key.as_str().unwrap();
            assert!(
                en["errors"][key].is_string(),
                "errors.{key} is missing from en/errors.json"
            );
        }
    }
}
