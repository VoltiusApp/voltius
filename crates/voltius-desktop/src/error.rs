#[derive(Debug, thiserror::Error)]
pub enum DesktopError {
    #[error("Connection to the remote desktop failed: {0}")]
    Io(#[from] std::io::Error),
    #[error("Remote desktop protocol error: {0}")]
    Protocol(String),
    #[error("Authentication failed: {0}")]
    AuthFailed(String),
    #[error("{0}")]
    Unsupported(String),
    #[error("{reason}")]
    VencryptUnusable { fallback: bool, reason: String },
    #[error("The remote desktop ended the session: {0}")]
    Ended(String),
    #[error("The remote desktop did not answer in time")]
    TimedOut,
    #[error("Cancelled")]
    Cancelled,
}
