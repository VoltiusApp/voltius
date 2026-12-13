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
    #[error("{0}")]
    Transfer(String),
}

impl DesktopError {
    /// The link went away, as opposed to the server ending the session or refusing it.
    pub fn dropped(&self) -> bool {
        matches!(self, Self::Io(_) | Self::TimedOut)
    }
}

#[cfg(test)]
mod tests {
    use super::DesktopError;
    use std::io::{Error, ErrorKind};

    #[test]
    fn only_a_lost_link_counts_as_dropped() {
        assert!(DesktopError::Io(Error::from(ErrorKind::ConnectionReset)).dropped());
        assert!(DesktopError::Io(Error::from(ErrorKind::UnexpectedEof)).dropped());
        assert!(DesktopError::TimedOut.dropped());
        assert!(!DesktopError::Ended("logged off".into()).dropped());
        assert!(!DesktopError::AuthFailed("wrong password".into()).dropped());
        assert!(!DesktopError::Protocol("bad message".into()).dropped());
        assert!(!DesktopError::Unsupported("no".into()).dropped());
        assert!(!DesktopError::Cancelled.dropped());
    }
}
