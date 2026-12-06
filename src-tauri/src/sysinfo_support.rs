/// A sysinfo list the platform can't read (`Networks` and `Users` on iOS) counts as empty
/// instead of failing the stream that wants it. Every other error still fails.
pub fn unless_unsupported<T>(list: Result<T, sysinfo::Error>) -> Result<Option<T>, sysinfo::Error> {
    match list {
        Ok(list) => Ok(Some(list)),
        Err(sysinfo::Error::Unsupported) => Ok(None),
        Err(e) => Err(e),
    }
}

/// The local stream's sysinfo state, or a logged warning and no stream when the platform
/// refuses it. Built inside the stream's task so a slow refresh doesn't hold up the reply.
pub fn or_warn<T>(state: Result<T, sysinfo::Error>, what: &str) -> Option<T> {
    state
        .inspect_err(|e| log::warn!("local {what} unavailable: {e}"))
        .ok()
}

#[cfg(test)]
mod tests {
    use super::unless_unsupported;

    #[test]
    fn unsupported_is_an_empty_list_and_other_errors_still_fail() {
        assert_eq!(
            unless_unsupported(Ok::<_, sysinfo::Error>(3)).unwrap(),
            Some(3)
        );
        assert_eq!(
            unless_unsupported::<u8>(Err(sysinfo::Error::Unsupported)).unwrap(),
            None
        );
        let io = sysinfo::Error::Io(std::io::Error::other("denied"));
        assert!(unless_unsupported::<u8>(Err(io)).is_err());
    }
}
