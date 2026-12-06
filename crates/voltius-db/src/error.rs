use crate::copy::CopyRefusal;
use serde::Serialize;
use std::error::Error;
use std::fmt;
use std::io;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum DbErrorKind {
    Auth,
    Network,
    Tls,
    Timeout,
    Syntax,
    ReadOnly,
    Cancelled,
    Closed,
    Conflict,
    /// The table or view asked for is not there.
    NotFound,
    NotExplainable,
    Unsupported,
    /// The table changed since it was read.
    Stale,
    /// A plan made again no longer matches the one previewed.
    Changed,
    /// The plan's notes forbid running it.
    Blocked,
    Other,
}

#[derive(Debug, Clone, Serialize)]
pub struct DbError {
    pub kind: DbErrorKind,
    pub message: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub row: Option<String>,
    /// The script statement a restore stopped before.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub statement: Option<u32>,
    /// The table a failed copy created and could not drop again.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub kept_table: Option<String>,
    /// Why a copy's plan, made again as it runs, refuses it.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub copy_refused: Option<CopyRefusal>,
}

impl DbError {
    pub fn new(kind: DbErrorKind, message: impl Into<String>) -> Self {
        Self {
            kind,
            message: message.into(),
            row: None,
            statement: None,
            kept_table: None,
            copy_refused: None,
        }
    }

    pub(crate) fn conflict(row: String) -> Self {
        let message = format!("The row where {row} changed or was deleted since it was loaded");
        Self {
            row: Some(row),
            ..Self::new(DbErrorKind::Conflict, message)
        }
    }

    pub(crate) fn tls(e: impl fmt::Display) -> Self {
        Self::new(DbErrorKind::Tls, e.to_string())
    }

    pub(crate) fn other(e: impl fmt::Display) -> Self {
        Self::new(DbErrorKind::Other, e.to_string())
    }

    pub(crate) fn cancelled() -> Self {
        Self::new(DbErrorKind::Cancelled, "query cancelled")
    }

    pub(crate) fn from_chain(kind: DbErrorKind, err: &(dyn Error + 'static)) -> Self {
        let mut message = err.to_string();
        let mut source = err.source();
        while let Some(e) = source {
            let text = e.to_string();
            if !message.contains(&text) {
                message.push_str(": ");
                message.push_str(&text);
            }
            source = e.source();
        }
        Self::new(kind, message)
    }

    pub(crate) fn transport(err: &(dyn Error + 'static)) -> Self {
        Self::from_chain(transport_kind(err), err)
    }
}

impl fmt::Display for DbError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.message)
    }
}

impl Error for DbError {}

impl From<io::Error> for DbError {
    fn from(e: io::Error) -> Self {
        Self::transport(&e)
    }
}

pub(crate) fn transport_kind(err: &(dyn Error + 'static)) -> DbErrorKind {
    let mut current = Some(err);
    while let Some(e) = current {
        if e.is::<rustls::Error>() {
            return DbErrorKind::Tls;
        }
        if let Some(io) = e.downcast_ref::<io::Error>() {
            if io
                .get_ref()
                .is_some_and(|inner| inner.is::<rustls::Error>())
            {
                return DbErrorKind::Tls;
            }
            if io.kind() == io::ErrorKind::TimedOut {
                return DbErrorKind::Timeout;
            }
            return DbErrorKind::Network;
        }
        current = e.source();
    }
    DbErrorKind::Other
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn io_errors_map_to_transport_kinds() {
        let tls = io::Error::new(io::ErrorKind::InvalidData, rustls::Error::DecryptError);
        assert_eq!(DbError::from(tls).kind, DbErrorKind::Tls);
        let slow = io::Error::from(io::ErrorKind::TimedOut);
        assert_eq!(DbError::from(slow).kind, DbErrorKind::Timeout);
        let refused = io::Error::from(io::ErrorKind::ConnectionRefused);
        assert_eq!(DbError::from(refused).kind, DbErrorKind::Network);
    }

    #[test]
    fn serializes_snake_case_kind() {
        let err = DbError::new(DbErrorKind::ReadOnly, "no");
        let json = serde_json::to_value(err).unwrap();
        assert_eq!(json["kind"], "read_only");
    }
}
