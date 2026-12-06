use super::resume::copy_tree;
use super::{backend_transfer_command, get_endpoint, with_transfer};
use crate::error::AppError;
use crate::sftp::SftpManager;
use tauri::{AppHandle, State};

// ── Directory transfer ────────────────────────────────────────────────────────

backend_transfer_command!(sftp_upload_dir, upload_dir, local_path, remote_path);

backend_transfer_command!(sftp_download_dir, download_dir, remote_path, local_path);

/// Transfer a directory recursively between two remote sessions.
#[tauri::command]
pub async fn sftp_transfer_dir(
    app: AppHandle,
    sftp_state: State<'_, SftpManager>,
    src_sftp_id: String,
    src_path: String,
    dst_sftp_id: String,
    dst_path: String,
    transfer_id: String,
) -> Result<(), AppError> {
    let src = get_endpoint(&sftp_state, &src_sftp_id).await?;
    let dst = get_endpoint(&sftp_state, &dst_sftp_id).await?;
    with_transfer(&sftp_state, &transfer_id.clone(), |token| async move {
        copy_tree(
            &app,
            &*src,
            &src_path,
            &*dst,
            &dst_path,
            &transfer_id,
            &token,
        )
        .await
    })
    .await
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use crate::commands::sftp::resume::{endpoint::LocalFs, sftp_fs::SftpFs, walk};
    use crate::device_files::server::ok;
    use crate::sftp::backend::test_tree::{assert_downloaded, children, lookup, Recorder, ROOT};
    use crate::sftp::link::{start_session, Sftp};
    use russh_sftp::protocol::{
        Attrs, Data, File, FileAttributes, Handle, Name, OpenFlags, SftpHandle, Status, StatusCode,
    };
    use std::collections::HashSet;
    use std::sync::Arc;
    use tokio::sync::Mutex;
    use tokio_util::sync::CancellationToken;

    /// Serves `test_tree` over SFTP; `listed` ends each directory listing after one batch.
    #[derive(Default)]
    pub(crate) struct TreeServer {
        listed: HashSet<String>,
    }

    fn attrs(content: Option<&str>) -> FileAttributes {
        let mut attrs = FileAttributes::empty();
        match content {
            Some(c) => {
                attrs.set_regular(true);
                attrs.size = Some(c.len() as u64);
            }
            None => attrs.set_dir(true),
        }
        attrs
    }

    /// Handles name the opened path, so the path is read back from the handle's bytes.
    pub(crate) fn handle_path(handle: &SftpHandle) -> &str {
        std::str::from_utf8(handle.as_bytes()).expect("handles are paths")
    }

    /// Up to `len` bytes of `content` from `offset`, or `Eof` past its end.
    pub(crate) fn read_at(
        id: u32,
        content: &[u8],
        offset: u64,
        len: usize,
    ) -> Result<Data, StatusCode> {
        let start = usize::try_from(offset).map_err(|_| StatusCode::Eof)?;
        if start >= content.len() {
            return Err(StatusCode::Eof);
        }
        let end = content.len().min(start.saturating_add(len));
        Ok(Data {
            id,
            data: content[start..end].to_vec(),
        })
    }

    impl russh_sftp::server::Handler for TreeServer {
        type Error = StatusCode;

        fn unimplemented(&self) -> StatusCode {
            StatusCode::OpUnsupported
        }

        async fn opendir(&mut self, id: u32, path: String) -> Result<Handle, StatusCode> {
            self.listed.remove(&path);
            Ok(Handle {
                id,
                handle: path.into(),
            })
        }

        async fn readdir(&mut self, id: u32, handle: SftpHandle) -> Result<Name, StatusCode> {
            let path = handle_path(&handle);
            if !self.listed.insert(path.to_owned()) {
                return Err(StatusCode::Eof);
            }
            let files = children(path)
                .map(|(name, content)| File::new(name, attrs(content)))
                .collect();
            Ok(Name { id, files })
        }

        async fn stat(&mut self, id: u32, path: String) -> Result<Attrs, StatusCode> {
            let content = lookup(&path).ok_or(StatusCode::NoSuchFile)?;
            Ok(Attrs {
                id,
                attrs: attrs(content),
            })
        }

        async fn open(
            &mut self,
            id: u32,
            filename: String,
            _: OpenFlags,
            _: FileAttributes,
        ) -> Result<Handle, StatusCode> {
            lookup(&filename).flatten().ok_or(StatusCode::NoSuchFile)?;
            Ok(Handle {
                id,
                handle: filename.into(),
            })
        }

        async fn read(
            &mut self,
            id: u32,
            handle: SftpHandle,
            offset: u64,
            len: u32,
        ) -> Result<Data, StatusCode> {
            let content = lookup(handle_path(&handle))
                .flatten()
                .ok_or(StatusCode::NoSuchFile)?;
            read_at(id, content.as_bytes(), offset, len as usize)
        }

        async fn close(&mut self, id: u32, _: SftpHandle) -> Result<Status, StatusCode> {
            Ok(ok(id))
        }
    }

    /// A session talking to `handler` over an in-memory pipe.
    pub(crate) async fn session_with<H>(handler: H) -> Sftp
    where
        H: russh_sftp::server::Handler + Send + 'static,
    {
        let (client, server) = tokio::io::duplex(1 << 16);
        russh_sftp::server::run(server, handler).await;
        start_session(client).await.unwrap()
    }

    async fn serve_tree() -> Arc<Mutex<Sftp>> {
        Arc::new(Mutex::new(session_with(TreeServer::default()).await))
    }

    #[tokio::test]
    async fn sftp_folder_download_skips_and_reports_names_this_system_cannot_hold() {
        let session = serve_tree().await;
        let events = Recorder::default();
        let tmp = tempfile::tempdir().unwrap();
        let dst = tmp.path().join("dst");

        copy_tree(
            &events,
            &SftpFs::detached(session),
            ROOT,
            &LocalFs,
            &dst.to_string_lossy(),
            "t-sftp",
            &CancellationToken::new(),
        )
        .await
        .unwrap();

        assert_downloaded(&dst, events.skipped("t-sftp"));
    }

    #[tokio::test]
    async fn server_to_server_walk_keeps_names_only_the_local_system_refuses() {
        let session = serve_tree().await;
        let events = Recorder::default();
        let (dirs, files) = walk(&events, "t-rr", &SftpFs::detached(session), ROOT, false)
            .await
            .unwrap();

        let mut rels: Vec<&str> = files.iter().map(|f| f.rel.as_str()).collect();
        rels.sort();
        assert_eq!(rels, ["10:30.log", "a\\b", "ok.txt", "sub/inner.txt"]);
        assert_eq!(dirs, ["sub"]);
        assert_eq!(events.skipped("t-rr"), ["/src/../escape"]);
    }
}
