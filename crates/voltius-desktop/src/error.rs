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
    Gateway(#[from] crate::rdp::GatewayError),
}

#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
pub enum TransferError {
    #[error("Cancelled")]
    Cancelled,
    #[error("These files are no longer on the remote clipboard")]
    Gone,
    #[error("The remote clipboard changed before the copy finished")]
    RemoteChanged,
    #[error("The remote desktop refused to send the files")]
    Refused,
    #[error("The remote desktop could not read {0}")]
    RemoteUnreadable(String),
    #[error("{0}")]
    Protocol(&'static str),
    #[error("Could not save the copied files: {0}")]
    Save(String),
    #[error("This server doesn't allow file copy")]
    NoFileCopy,
    #[error("The remote desktop did not accept the files")]
    NotAccepted,
    #[error("The clipboard changed before the remote desktop took all the files")]
    Replaced,
    #[error("Newer files were sent before these were pasted")]
    NewerOffer,
    #[error("Text was copied before the files were pasted")]
    LocalCopy,
    #[error("The remote clipboard changed before the files were pasted")]
    RemoteCopy,
    #[error("Could not read the files to send: {0}")]
    Unreadable(String),
    #[error("The remote desktop session ended before the copy finished")]
    SessionEnded,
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
