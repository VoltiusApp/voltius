use std::collections::HashMap;
use std::fs::{File, OpenOptions};
use std::io;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use sysinfo::Disks;
#[cfg(desktop)]
use tauri::WebviewWindow;
use tauri::{AppHandle, Emitter, State};
use tokio::sync::oneshot;
use tokio_util::sync::CancellationToken;
use voltius_desktop::rdp::selected;
use voltius_desktop::{Command, RemoteFile, TransferError};

use super::DesktopSessions;
use crate::commands::fs::copy_counted;
use crate::commands::sftp::TransferProgress;
use crate::error::{AppError, ErrorCode};
use crate::scratch::{app_scratch_dir, safe_file_name};
use crate::sftp::{SftpManager, TRANSFER_CANCELLED};

pub const CACHE_AREA: &str = "desktop-files";
#[cfg(desktop)]
const NOT_COPIED: &str = "Only files copied from the remote desktop can be dragged out";

#[derive(Clone)]
pub(super) struct Cache {
    root: PathBuf,
}

impl Cache {
    pub(super) fn in_dir(app_cache: &Path) -> Self {
        Self {
            root: app_cache.join(CACHE_AREA),
        }
    }

    pub(super) fn of(app: &AppHandle) -> Result<Self, AppError> {
        Ok(Self::in_dir(&app_scratch_dir(app)?))
    }

    fn session(&self, session_id: &str) -> PathBuf {
        self.root.join(safe_file_name(session_id))
    }

    fn list(&self, session_id: &str, list_id: u64) -> PathBuf {
        self.session(session_id).join(list_id.to_string())
    }

    pub(super) fn remove_session(&self, session_id: &str) {
        let _ = std::fs::remove_dir_all(self.session(session_id));
    }

    pub(super) fn remove_older(&self, session_id: &str, list_id: u64) {
        let Ok(lists) = std::fs::read_dir(self.session(session_id)) else {
            return;
        };
        let older = |name: &std::ffi::OsStr| {
            let id = name.to_str().and_then(|name| name.parse::<u64>().ok());
            id.is_some_and(|id| id < list_id)
        };
        for list in lists.flatten().filter(|list| older(&list.file_name())) {
            let _ = std::fs::remove_dir_all(list.path());
        }
    }
}

type Ended = Result<Vec<(u32, PathBuf)>, TransferError>;

#[derive(Default)]
struct Held {
    lists: HashMap<String, (u64, Vec<RemoteFile>)>,
    fetched: HashMap<String, (u64, HashMap<u32, PathBuf>)>,
    waiters: HashMap<String, (String, oneshot::Sender<Ended>)>,
}

#[derive(Default)]
pub(super) struct Fetches(Mutex<Held>);

impl Fetches {
    fn held(&self) -> std::sync::MutexGuard<'_, Held> {
        self.0.lock().unwrap_or_else(|e| e.into_inner())
    }

    pub(super) fn set_list(&self, session_id: &str, list_id: u64, files: Vec<RemoteFile>) {
        self.held()
            .lists
            .insert(session_id.to_owned(), (list_id, files));
    }

    pub(super) fn list(&self, session_id: &str, list_id: u64) -> Option<Vec<RemoteFile>> {
        match self.held().lists.get(session_id) {
            Some((current, files)) if *current == list_id => Some(files.clone()),
            _ => None,
        }
    }

    fn record(&self, session_id: &str, list_id: u64, paths: &[(u32, PathBuf)]) {
        let mut held = self.held();
        let fetched = held.fetched.entry(session_id.to_owned());
        let (current, written) = fetched.or_insert_with(|| (list_id, HashMap::new()));
        if list_id < *current {
            return;
        }
        if list_id > *current {
            *current = list_id;
            written.clear();
        }
        written.extend(paths.iter().cloned());
    }

    fn fetched(&self, session_id: &str, list_id: u64, index: u32) -> Option<PathBuf> {
        match self.held().fetched.get(session_id) {
            Some((current, written)) if *current == list_id => written.get(&index).cloned(),
            _ => None,
        }
    }

    pub(super) fn wait(&self, session_id: &str, transfer_id: &str) -> oneshot::Receiver<Ended> {
        let (sender, receiver) = oneshot::channel();
        let waiter = (session_id.to_owned(), sender);
        self.held().waiters.insert(transfer_id.to_owned(), waiter);
        receiver
    }

    pub(super) fn ended(&self, transfer_id: &str, outcome: Ended) {
        if let Some((_, sender)) = self.held().waiters.remove(transfer_id) {
            let _ = sender.send(outcome);
        }
    }

    fn forget(&self, transfer_id: &str) {
        self.held().waiters.remove(transfer_id);
    }

    pub(super) fn end_waiters(&self, session_id: &str) {
        let mut held = self.held();
        let ids: Vec<String> = held
            .waiters
            .iter()
            .filter(|(_, (owner, _))| owner == session_id)
            .map(|(id, _)| id.clone())
            .collect();
        for id in ids {
            if let Some((_, sender)) = held.waiters.remove(&id) {
                let _ = sender.send(Err(TransferError::SessionEnded));
            }
        }
    }

    pub(super) fn end_session(&self, session_id: &str) {
        self.end_waiters(session_id);
        let mut held = self.held();
        held.lists.remove(session_id);
        held.fetched.remove(session_id);
    }
}

fn size(bytes: u64) -> String {
    match bytes {
        0..=1023 => format!("{bytes} B"),
        1024..=1_048_575 => format!("{:.1} KB", bytes as f64 / 1024.0),
        1_048_576..=1_073_741_823 => format!("{:.1} MB", bytes as f64 / 1_048_576.0),
        _ => format!("{:.2} GB", bytes as f64 / 1_073_741_824.0),
    }
}

fn enough(needed: u64, free: u64) -> Result<(), AppError> {
    if needed <= free {
        return Ok(());
    }
    let (needed, free) = (size(needed), size(free));
    let message = format!("Not enough space: needs {needed}, {free} free");
    Err(AppError::coded(ErrorCode::DesktopNotEnoughSpace, message)
        .with_param("needed", needed)
        .with_param("free", free))
}

fn free_on<'a>(dest: &Path, disks: impl IntoIterator<Item = (&'a Path, u64)>) -> Option<u64> {
    let dest = dunce::simplified(dest);
    disks
        .into_iter()
        .filter(|(mount, _)| dest.starts_with(dunce::simplified(mount)))
        .max_by_key(|(mount, _)| mount.components().count())
        .map(|(_, free)| free)
}

fn existing_ancestor(dest: &Path) -> PathBuf {
    let near = dest.ancestors().find(|dir| dir.exists());
    near.and_then(|dir| dunce::canonicalize(dir).ok())
        .unwrap_or_else(|| dest.to_path_buf())
}

pub(super) fn needed_space_check(dest: &Path, bytes: u64) -> Result<(), AppError> {
    if bytes == 0 {
        return Ok(());
    }
    let Ok(disks) = Disks::new_with_refreshed_list() else {
        return Ok(());
    };
    let mounts = disks
        .iter()
        .map(|disk| (disk.mount_point(), disk.available_space()));
    match free_on(&existing_ancestor(dest), mounts) {
        Some(free) => enough(bytes, free),
        None => Ok(()),
    }
}

pub(super) async fn settle(
    sessions: &DesktopSessions,
    session_id: &str,
    transfer_id: &str,
    mut ended: oneshot::Receiver<Ended>,
    token: CancellationToken,
) -> Result<Vec<(u32, PathBuf)>, AppError> {
    let mut cancelled = false;
    loop {
        tokio::select! {
            result = &mut ended => {
                return match result {
                    Ok(Ok(paths)) => Ok(paths),
                    Ok(Err(error)) => Err(AppError::from(error)),
                    Err(_) => Err(AppError::from(TransferError::SessionEnded)),
                };
            }
            () = token.cancelled(), if !cancelled => {
                cancelled = true;
                let cancel = Command::CancelTransfer { transfer_id: transfer_id.to_owned() };
                let _ = sessions.send(session_id, cancel).await;
            }
        }
    }
}

#[tauri::command]
pub async fn desktop_files_fetch(
    app: AppHandle,
    sessions: State<'_, DesktopSessions>,
    sftp: State<'_, SftpManager>,
    session_id: String,
    transfer_id: String,
    list_id: u64,
    indices: Vec<u32>,
    dest: Option<String>,
) -> Result<Vec<FetchedPath>, AppError> {
    let dest = match dest {
        Some(dest) => PathBuf::from(dest),
        None => Cache::of(&app)?.list(&session_id, list_id),
    };
    let list = sessions
        .fetches
        .list(&session_id, list_id)
        .ok_or(TransferError::Gone)?;
    let picked = selected(&list, &indices)?;
    let needed = picked.iter().filter_map(|file| file.size).sum();
    needed_space_check(&dest, needed)?;
    let fetch = Command::FetchFiles {
        transfer_id: transfer_id.clone(),
        list_id,
        indices,
        dest,
    };
    let paths = run_transfer(&sessions, &sftp, &session_id, &transfer_id, fetch).await?;
    sessions.fetches.record(&session_id, list_id, &paths);
    Ok(paths.into_iter().map(FetchedPath::from).collect())
}

#[tauri::command]
pub async fn desktop_files_offer(
    sessions: State<'_, DesktopSessions>,
    sftp: State<'_, SftpManager>,
    session_id: String,
    transfer_id: String,
    paths: Vec<String>,
    paste_at: Option<[u16; 2]>,
) -> Result<(), AppError> {
    let offer = Command::OfferFiles {
        transfer_id: transfer_id.clone(),
        paths: existing_paths(paths, || {
            let message = "These files are no longer available to send";
            AppError::coded(ErrorCode::DesktopFilesUnavailable, message)
        })?,
        paste_at: paste_at.map(|[x, y]| (x, y)),
    };
    run_transfer(&sessions, &sftp, &session_id, &transfer_id, offer).await?;
    Ok(())
}

#[tauri::command]
pub async fn desktop_files_zip(
    app: AppHandle,
    sessions: State<'_, DesktopSessions>,
    sftp: State<'_, SftpManager>,
    session_id: String,
    transfer_id: String,
    list_id: u64,
    index: u32,
) -> Result<String, AppError> {
    let list = sessions
        .fetches
        .list(&session_id, list_id)
        .ok_or(TransferError::Gone)?;
    let written = sessions
        .fetches
        .fetched(&session_id, list_id, index)
        .ok_or_else(not_fetched)?;
    let folder = fetched_folder(&list, index, &written, &app_scratch_dir(&app)?)?;
    let token = sftp.register_transfer(&transfer_id).await;
    let event = format!("sftp-progress-{transfer_id}");
    let zipping = tauri::async_runtime::spawn_blocking(move || {
        let emit = |transferred: u64, total: u64| {
            let _ = app.emit(&event, TransferProgress { transferred, total });
        };
        zip_folder(&folder, &token, &emit)
    })
    .await;
    sftp.finish_transfer(&transfer_id).await;
    let zipped = zipping.map_err(|e| AppError::from(e.to_string()))??;
    Ok(zipped.to_string_lossy().into_owned())
}

fn fetched_folder(
    list: &[RemoteFile],
    index: u32,
    written: &Path,
    cache: &Path,
) -> Result<PathBuf, AppError> {
    let entry = list
        .iter()
        .find(|file| file.index == index)
        .ok_or_else(not_fetched)?;
    let levels = entry.path.split('/').count();
    let folder = written
        .ancestors()
        .nth(levels - 1)
        .ok_or_else(not_fetched)?;
    inside(folder, cache)
        .filter(|folder| folder.is_dir())
        .ok_or_else(not_fetched)
}

fn inside(path: &Path, root: &Path) -> Option<PathBuf> {
    let path = dunce::canonicalize(path).ok()?;
    let root = dunce::canonicalize(root).ok()?;
    (path != root && path.starts_with(&root)).then_some(path)
}

fn not_fetched() -> AppError {
    let message = "This folder is no longer available to share";
    AppError::coded(ErrorCode::DesktopNotFetched, message)
}

struct Entry {
    name: String,
    path: PathBuf,
    size: Option<u64>,
}

fn entry_name(base: &Path, path: &Path) -> String {
    let relative = path.strip_prefix(base).unwrap_or(path).components();
    let parts: Vec<_> = relative
        .map(|part| part.as_os_str().to_string_lossy())
        .collect();
    parts.join("/")
}

fn walk(base: &Path, dir: &Path, out: &mut Vec<Entry>) -> io::Result<()> {
    out.push(Entry {
        name: entry_name(base, dir),
        path: dir.to_path_buf(),
        size: None,
    });
    let mut children = std::fs::read_dir(dir)?.collect::<io::Result<Vec<_>>>()?;
    children.sort_by_key(|child| child.file_name());
    for child in children {
        let path = child.path();
        let meta = std::fs::symlink_metadata(&path)?;
        if meta.is_dir() {
            walk(base, &path, out)?;
        } else if meta.is_file() {
            out.push(Entry {
                name: entry_name(base, &path),
                path,
                size: Some(meta.len()),
            });
        }
    }
    Ok(())
}

fn create_zip(dir: &Path, stem: &str) -> io::Result<(PathBuf, File)> {
    let mut copy = 1;
    loop {
        let name = match copy {
            1 => format!("{stem}.zip"),
            _ => format!("{stem} ({copy}).zip"),
        };
        let path = dir.join(name);
        match OpenOptions::new().write(true).create_new(true).open(&path) {
            Ok(file) => return Ok((path, file)),
            Err(e) if e.kind() == io::ErrorKind::AlreadyExists => copy += 1,
            Err(e) => return Err(e),
        }
    }
}

fn write_zip(
    file: File,
    entries: &[Entry],
    token: &CancellationToken,
    emit: &dyn Fn(u64),
) -> zip::result::ZipResult<()> {
    let mut zip = zip::ZipWriter::new(io::BufWriter::new(file));
    let stored =
        zip::write::SimpleFileOptions::default().compression_method(zip::CompressionMethod::Stored);
    let mut done = 0;
    for entry in entries {
        match entry.size {
            None => zip.add_directory(entry.name.as_str(), stored)?,
            Some(size) => {
                let options = stored.large_file(size >= u64::from(u32::MAX));
                zip.start_file(entry.name.as_str(), options)?;
                let mut source = File::open(&entry.path)?;
                copy_counted(&mut source, &mut zip, &mut done, token, emit)?;
            }
        }
    }
    zip.finish()?;
    Ok(())
}

fn zip_folder(
    folder: &Path,
    token: &CancellationToken,
    emit: &dyn Fn(u64, u64),
) -> Result<PathBuf, AppError> {
    let failed = |e: io::Error| {
        let message = format!("Could not zip the folder: {e}");
        AppError::coded(ErrorCode::DesktopZipFailed, message).with_param("error", e)
    };
    let (Some(parent), Some(stem)) = (folder.parent(), folder.file_name()) else {
        return Err(not_fetched());
    };
    let mut entries = Vec::new();
    walk(parent, folder, &mut entries).map_err(failed)?;
    let bytes = entries.iter().filter_map(|entry| entry.size).sum();
    needed_space_check(parent, bytes)?;
    let stem = stem.to_string_lossy();
    let (out, file) = create_zip(parent, &stem).map_err(failed)?;
    emit(0, bytes);
    write_zip(file, &entries, token, &|done| emit(done, bytes)).map_err(|e| {
        let _ = std::fs::remove_file(&out);
        if token.is_cancelled() {
            AppError::from(TRANSFER_CANCELLED)
        } else {
            failed(e.into())
        }
    })?;
    Ok(out)
}

async fn run_transfer(
    sessions: &DesktopSessions,
    sftp: &SftpManager,
    session_id: &str,
    transfer_id: &str,
    command: Command,
) -> Result<Vec<(u32, PathBuf)>, AppError> {
    let ended = sessions.fetches.wait(session_id, transfer_id);
    let token = sftp.register_transfer(transfer_id).await;
    let result = match sessions.send(session_id, command).await {
        Ok(()) => settle(sessions, session_id, transfer_id, ended, token).await,
        Err(e) => Err(e),
    };
    sftp.finish_transfer(transfer_id).await;
    sessions.fetches.forget(transfer_id);
    result
}

fn existing_paths(
    paths: Vec<String>,
    unavailable: impl FnOnce() -> AppError,
) -> Result<Vec<PathBuf>, AppError> {
    let paths: Vec<PathBuf> = paths.into_iter().map(PathBuf::from).collect();
    if paths.is_empty()
        || paths
            .iter()
            .any(|path| !path.is_absolute() || !path.exists())
    {
        return Err(unavailable());
    }
    Ok(paths)
}

#[cfg(desktop)]
fn drag_paths(paths: Vec<String>, cache: &Path) -> Result<Vec<PathBuf>, AppError> {
    let paths = existing_paths(paths, || {
        AppError::from("These files are no longer available to drag")
    })?;
    let copied: Option<Vec<_>> = paths.iter().map(|path| inside(path, cache)).collect();
    copied.ok_or_else(|| AppError::from(NOT_COPIED))
}

#[cfg(desktop)]
#[tauri::command]
pub async fn desktop_drag_out(
    app: AppHandle,
    window: WebviewWindow,
    paths: Vec<String>,
) -> Result<(), AppError> {
    let paths = drag_paths(paths, &Cache::of(&app)?.root)?;
    let failed = |e: String| AppError::from(format!("Could not start the drag: {e}"));
    let (tx, rx) = std::sync::mpsc::channel();
    let target = window.clone();
    window
        .run_on_main_thread(move || {
            #[cfg(target_os = "linux")]
            let host = target.gtk_window().map_err(|e| e.to_string());
            #[cfg(not(target_os = "linux"))]
            let host = Ok::<_, String>(target);
            let started = host.and_then(|host| {
                let item = drag::DragItem::Files(paths);
                let image = drag::Image::Raw(include_bytes!("../../icons/drag-file.png").to_vec());
                drag::start_drag(&host, item, image, |_, _| {}, drag::Options::default())
                    .map_err(|e| e.to_string())
            });
            let _ = tx.send(started);
        })
        .map_err(|e| failed(e.to_string()))?;
    rx.recv()
        .map_err(|e| failed(e.to_string()))?
        .map_err(failed)
}

#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FetchedPath {
    index: u32,
    path: String,
}

impl From<(u32, PathBuf)> for FetchedPath {
    fn from((index, path): (u32, PathBuf)) -> Self {
        Self {
            index,
            path: path.to_string_lossy().into_owned(),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn at(path: &str) -> PathBuf {
        PathBuf::from(path)
    }

    #[test]
    fn cache_dir_is_under_app_cache_and_per_list() {
        let cache = Cache::in_dir(&at("/cache"));
        assert_eq!(
            cache.list("s1", 3),
            at("/cache").join("desktop-files").join("s1").join("3")
        );
        assert_ne!(cache.list("s1", 3), cache.list("s1", 4));
        assert_eq!(cache.session("../x"), at("/cache/desktop-files/.._x"));
    }

    #[test]
    fn space_check_refuses_when_needed_exceeds_free() {
        assert!(enough(100, 100).is_ok());
        let refused = enough(3 << 20, 1 << 20).unwrap_err();
        assert_eq!(refused.code(), Some(ErrorCode::DesktopNotEnoughSpace));
        assert_eq!(
            refused.to_string(),
            "Not enough space: needs 3.0 MB, 1.0 MB free"
        );
        let json = serde_json::to_value(&refused).unwrap();
        assert_eq!(json["code"], "desktop-not-enough-space");
        assert_eq!(json["params"]["needed"], "3.0 MB");
        assert_eq!(json["params"]["free"], "1.0 MB");
    }

    #[test]
    fn sizes_read_like_the_tray_formatter() {
        assert_eq!(size(0), "0 B");
        assert_eq!(size(1023), "1023 B");
        assert_eq!(size(1024), "1.0 KB");
        assert_eq!(size(1_048_575), "1024.0 KB");
        assert_eq!(size(1_048_576), "1.0 MB");
        assert_eq!(size(1_073_741_823), "1024.0 MB");
        assert_eq!(size(1_073_741_824), "1.00 GB");
        assert_eq!(size(30_497_000_000), "28.40 GB");
    }

    #[test]
    fn a_fetched_path_serializes_with_its_index() {
        let json = serde_json::to_value(FetchedPath::from((3, at("/out/a (2).txt")))).unwrap();
        assert_eq!(
            json,
            serde_json::json!({ "index": 3, "path": "/out/a (2).txt" })
        );
    }

    #[test]
    fn nothing_to_fetch_never_refuses() {
        assert!(needed_space_check(Path::new("/definitely/not/here"), 0).is_ok());
    }

    #[test]
    fn the_disk_with_the_longest_matching_mount_point_decides() {
        let disks = [(at("/"), 10), (at("/home"), 20), (at("/home/x/mnt"), 30)];
        let free = |dest| {
            free_on(
                Path::new(dest),
                disks.iter().map(|(m, f)| (m.as_path(), *f)),
            )
        };
        assert_eq!(free("/home/ana/f"), Some(20));
        assert_eq!(free("/home/x/mnt/d"), Some(30));
        assert_eq!(free("/srv"), Some(10));
        assert_eq!(free("relative"), None);
    }

    #[cfg(windows)]
    #[test]
    fn a_verbatim_destination_matches_a_plain_mount_point() {
        let mounts = [(at(r"C:\"), 5), (at(r"D:\"), 9)];
        let free = |dest| {
            free_on(
                Path::new(dest),
                mounts.iter().map(|(m, f)| (m.as_path(), *f)),
            )
        };
        assert_eq!(free(r"\\?\C:\Users\a\out"), Some(5));
        assert_eq!(free(r"\\?\D:\x"), Some(9));
    }

    #[test]
    fn closing_a_session_removes_its_cache_dir() {
        let root = tempfile::tempdir().unwrap();
        let cache = Cache::in_dir(root.path());
        let mine = cache.list("s1", 1);
        let other = cache.list("s2", 1);
        for dir in [&mine, &other] {
            std::fs::create_dir_all(dir).unwrap();
            std::fs::write(dir.join("f.txt"), b"x").unwrap();
        }
        cache.remove_session("s1");
        assert!(!cache.session("s1").exists());
        assert!(other.exists());
    }

    #[test]
    fn a_new_list_removes_the_older_lists_of_that_session_only() {
        let root = tempfile::tempdir().unwrap();
        let cache = Cache::in_dir(root.path());
        for (session, list) in [("s1", 1), ("s1", 2), ("s1", 3), ("s2", 1)] {
            std::fs::create_dir_all(cache.list(session, list)).unwrap();
        }
        let other = cache.session("s1").join("notes");
        std::fs::create_dir_all(&other).unwrap();
        cache.remove_older("s1", 2);
        assert!(!cache.list("s1", 1).exists());
        assert!(cache.list("s1", 2).exists());
        assert!(cache.list("s1", 3).exists());
        assert!(other.exists());
        assert!(cache.list("s2", 1).exists());
        cache.remove_older("absent", 1);
    }

    #[test]
    fn a_late_cleanup_for_an_older_list_keeps_the_newer_list() {
        let root = tempfile::tempdir().unwrap();
        let cache = Cache::in_dir(root.path());
        std::fs::create_dir_all(cache.list("s", 1)).unwrap();
        std::fs::create_dir_all(cache.list("s", 2)).unwrap();
        cache.remove_older("s", 2);
        cache.remove_older("s", 1);
        assert!(!cache.list("s", 1).exists());
        assert!(cache.list("s", 2).exists());
    }

    #[test]
    fn the_waiter_resolves_with_the_end_event_and_with_the_session_gone() {
        let fetches = Fetches::default();
        let mut done = fetches.wait("s", "a");
        let mut failed = fetches.wait("s", "b");
        let mut other = fetches.wait("other", "c");
        fetches.ended("a", Ok(vec![(2, at("/o/a"))]));
        fetches.ended("b", Err(TransferError::Refused));
        assert_eq!(done.try_recv().unwrap(), Ok(vec![(2, at("/o/a"))]));
        assert_eq!(failed.try_recv().unwrap(), Err(TransferError::Refused));
        fetches.end_session("s");
        assert!(other.try_recv().is_err());
        fetches.end_session("other");
        assert_eq!(other.try_recv().unwrap(), Err(TransferError::SessionEnded));
    }

    fn remote(index: u32, path: &str, is_dir: bool) -> RemoteFile {
        RemoteFile {
            index,
            path: path.into(),
            size: Some(1),
            is_dir,
        }
    }

    #[test]
    fn a_list_is_only_offered_for_its_own_id() {
        let fetches = Fetches::default();
        fetches.set_list("s", 2, vec![remote(0, "a", false)]);
        assert!(fetches.list("s", 2).is_some());
        assert!(fetches.list("s", 1).is_none());
        fetches.end_session("s");
        assert!(fetches.list("s", 2).is_none());
    }

    #[test]
    fn fetched_paths_are_kept_per_list_and_dropped_with_the_session() {
        let fetches = Fetches::default();
        fetches.record("s", 2, &[(0, at("/c/2/a")), (1, at("/c/2/d/x"))]);
        fetches.record("s", 1, &[(0, at("/c/1/old"))]);
        assert_eq!(fetches.fetched("s", 2, 1), Some(at("/c/2/d/x")));
        assert_eq!(fetches.fetched("s", 1, 0), None);
        fetches.record("s", 3, &[(5, at("/c/3/n"))]);
        assert_eq!(fetches.fetched("s", 2, 0), None);
        assert_eq!(fetches.fetched("s", 3, 5), Some(at("/c/3/n")));
        fetches.end_session("s");
        assert_eq!(fetches.fetched("s", 3, 5), None);
    }

    fn sample_folder(root: &Path) -> PathBuf {
        let folder = root.join("d");
        std::fs::create_dir_all(folder.join("sub")).unwrap();
        std::fs::create_dir_all(folder.join("empty")).unwrap();
        std::fs::write(folder.join("a.txt"), b"alpha").unwrap();
        std::fs::write(folder.join("sub").join("b.txt"), b"beta").unwrap();
        folder
    }

    fn zip_quietly(folder: &Path) -> Result<PathBuf, AppError> {
        zip_folder(folder, &CancellationToken::new(), &|_, _| {})
    }

    #[test]
    fn a_zipped_folder_holds_every_entry_under_it_by_relative_name() {
        let root = tempfile::tempdir().unwrap();
        let folder = sample_folder(root.path());
        let zipped = zip_quietly(&folder).unwrap();
        assert_eq!(zipped, root.path().join("d.zip"));
        let mut archive = zip::ZipArchive::new(File::open(&zipped).unwrap()).unwrap();
        let mut names: Vec<String> = archive
            .file_names()
            .map(|name| name.unwrap().into_owned())
            .collect();
        names.sort();
        let want = ["d/", "d/a.txt", "d/empty/", "d/sub/", "d/sub/b.txt"];
        assert_eq!(names, want);
        let mut entry = archive.by_name("d/sub/b.txt").unwrap();
        assert_eq!(entry.compression(), zip::CompressionMethod::Stored);
        let mut body = String::new();
        io::Read::read_to_string(&mut entry, &mut body).unwrap();
        assert_eq!(body, "beta");
        assert_eq!(zip_quietly(&folder).unwrap(), root.path().join("d (2).zip"));
    }

    #[test]
    fn zipping_reports_bytes_of_the_files_against_their_total() {
        let root = tempfile::tempdir().unwrap();
        let folder = sample_folder(root.path());
        let seen = Mutex::new(Vec::new());
        let emit = |done: u64, total: u64| seen.lock().unwrap().push((done, total));
        zip_folder(&folder, &CancellationToken::new(), &emit).unwrap();
        let seen = seen.into_inner().unwrap();
        assert_eq!(seen.first(), Some(&(0, 9)));
        assert_eq!(seen.last(), Some(&(9, 9)));
        assert!(seen.windows(2).all(|pair| pair[0].0 <= pair[1].0));
    }

    #[test]
    fn a_cancelled_zip_removes_its_partial_archive() {
        let root = tempfile::tempdir().unwrap();
        let folder = sample_folder(root.path());
        let token = CancellationToken::new();
        let emit = |done: u64, _: u64| {
            if done > 0 {
                token.cancel();
            }
        };
        let error = zip_folder(&folder, &token, &emit).unwrap_err();
        assert_eq!(error.to_string(), TRANSFER_CANCELLED);
        let left: Vec<_> = std::fs::read_dir(root.path())
            .unwrap()
            .map(|entry| entry.unwrap().file_name().to_string_lossy().into_owned())
            .collect();
        assert_eq!(left, ["d"]);
    }

    #[test]
    fn only_a_fetched_folder_inside_the_cache_is_zipped() {
        let root = tempfile::tempdir().unwrap();
        let cache = root.path().join("cache");
        let outside = root.path().join("outside");
        let list = [
            remote(0, "d", true),
            remote(1, "d/a", false),
            remote(2, "f", false),
        ];
        for dir in [cache.join("l/d"), outside.join("d")] {
            std::fs::create_dir_all(&dir).unwrap();
            std::fs::write(dir.join("a"), b"x").unwrap();
        }
        std::fs::write(cache.join("l/f"), b"x").unwrap();
        let folder = |index, written: PathBuf| fetched_folder(&list, index, &written, &cache);
        let real = dunce::canonicalize(cache.join("l/d")).unwrap();
        assert_eq!(folder(1, cache.join("l/d/a")).unwrap(), real);
        assert_eq!(folder(0, cache.join("l/d")).unwrap(), real);
        assert!(folder(1, outside.join("d/a")).is_err());
        assert!(folder(2, cache.join("l/f")).is_err());
        assert!(folder(0, cache.clone()).is_err());
        assert!(folder(1, cache.join("a")).is_err());
        assert!(folder(9, cache.join("l/d")).is_err());
    }

    #[cfg(desktop)]
    #[test]
    fn only_paths_inside_the_desktop_cache_are_dragged_out() {
        let root = tempfile::tempdir().unwrap();
        let cache = root.path().join(CACHE_AREA);
        let list = cache.join("s").join("1");
        let outside = root.path().join("outside");
        std::fs::create_dir_all(list.join("d")).unwrap();
        std::fs::create_dir_all(&outside).unwrap();
        std::fs::write(list.join("a b#.txt"), b"x").unwrap();
        std::fs::write(outside.join("secret"), b"x").unwrap();
        let drag = |paths: &[PathBuf]| {
            let paths = paths.iter().map(|p| p.to_string_lossy().into_owned());
            drag_paths(paths.collect(), &cache)
        };
        let refused = |paths: &[PathBuf]| drag(paths).unwrap_err().to_string();
        let real = |path: PathBuf| dunce::canonicalize(path).unwrap();

        let (file, dir) = (list.join("a b#.txt"), list.join("d"));
        let dragged = drag(&[file.clone(), dir.clone()]).unwrap();
        assert_eq!(dragged, [real(file.clone()), real(dir)]);
        assert_eq!(refused(&[outside.join("secret")]), NOT_COPIED);
        assert_eq!(refused(&[file, outside.join("secret")]), NOT_COPIED);
        let escape = list.join("..").join("..").join("..").join("outside");
        assert_eq!(refused(&[escape.join("secret")]), NOT_COPIED);
        assert_eq!(refused(std::slice::from_ref(&cache)), NOT_COPIED);
        assert_ne!(refused(&[list.join("gone.txt")]), NOT_COPIED);
        assert!(drag(&[]).is_err());

        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(outside.join("secret"), list.join("link")).unwrap();
            std::os::unix::fs::symlink(&outside, list.join("out")).unwrap();
            assert_eq!(refused(&[list.join("link")]), NOT_COPIED);
            assert_eq!(refused(&[list.join("out").join("secret")]), NOT_COPIED);
        }
    }
}
