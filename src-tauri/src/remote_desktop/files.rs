use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use sysinfo::Disks;
use tauri::{AppHandle, State};
use tokio::sync::oneshot;
use tokio_util::sync::CancellationToken;
use voltius_desktop::rdp::selected;
use voltius_desktop::{Command, RemoteFile};

use super::DesktopSessions;
use crate::error::{AppError, ErrorCode};
use crate::scratch::{app_scratch_dir, safe_file_name};
use crate::sftp::SftpManager;

const CACHE_AREA: &str = "desktop-files";
const SESSION_GONE: &str = "The remote desktop session ended before the copy finished";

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

    pub(super) fn keep_only(&self, session_id: &str, list_id: u64) {
        let keep = list_id.to_string();
        let Ok(lists) = std::fs::read_dir(self.session(session_id)) else {
            return;
        };
        for list in lists.flatten().filter(|list| list.file_name() != *keep) {
            let _ = std::fs::remove_dir_all(list.path());
        }
    }

    fn clear(&self) {
        let _ = std::fs::remove_dir_all(&self.root);
    }
}

pub fn clear_cache(app: &AppHandle) {
    if let Ok(cache) = Cache::of(app) {
        cache.clear();
    }
}

type Ended = Option<String>;

#[derive(Default)]
struct Held {
    lists: HashMap<String, (u64, Vec<RemoteFile>)>,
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

    pub(super) fn wait(&self, session_id: &str, transfer_id: &str) -> oneshot::Receiver<Ended> {
        let (sender, receiver) = oneshot::channel();
        let waiter = (session_id.to_owned(), sender);
        self.held().waiters.insert(transfer_id.to_owned(), waiter);
        receiver
    }

    pub(super) fn ended(&self, transfer_id: &str, error: Ended) {
        if let Some((_, sender)) = self.held().waiters.remove(transfer_id) {
            let _ = sender.send(error);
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
                let _ = sender.send(Some(SESSION_GONE.to_owned()));
            }
        }
    }

    pub(super) fn end_session(&self, session_id: &str) {
        self.end_waiters(session_id);
        self.held().lists.remove(session_id);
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
    disks
        .into_iter()
        .filter(|(mount, _)| dest.starts_with(mount))
        .max_by_key(|(mount, _)| mount.components().count())
        .map(|(_, free)| free)
}

fn existing_ancestor(dest: &Path) -> PathBuf {
    let near = dest.ancestors().find(|dir| dir.exists());
    near.and_then(|dir| dir.canonicalize().ok())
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

fn top_level(dest: &Path, files: &[&RemoteFile], indices: &[u32]) -> Vec<String> {
    let mut paths: Vec<String> = Vec::new();
    for file in files.iter().filter(|file| indices.contains(&file.index)) {
        let first = file.path.split('/').next().unwrap_or(&file.path);
        let path = dest.join(first).to_string_lossy().into_owned();
        if !paths.contains(&path) {
            paths.push(path);
        }
    }
    paths
}

pub(super) async fn settle(
    sessions: &DesktopSessions,
    session_id: &str,
    transfer_id: &str,
    mut ended: oneshot::Receiver<Ended>,
    token: CancellationToken,
) -> Result<(), AppError> {
    let mut cancelled = false;
    loop {
        tokio::select! {
            result = &mut ended => {
                return match result {
                    Ok(None) => Ok(()),
                    Ok(Some(error)) => Err(AppError::from(error)),
                    Err(_) => Err(AppError::from(SESSION_GONE)),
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
) -> Result<Vec<String>, AppError> {
    let dest = match dest {
        Some(dest) => PathBuf::from(dest),
        None => Cache::of(&app)?.list(&session_id, list_id),
    };
    let list = sessions
        .fetches
        .list(&session_id, list_id)
        .ok_or_else(|| AppError::from("These files are no longer on the remote clipboard"))?;
    let picked = selected(&list, &indices)?;
    let needed = picked.iter().filter_map(|file| file.size).sum();
    needed_space_check(&dest, needed)?;
    let paths = top_level(&dest, &picked, &indices);
    let ended = sessions.fetches.wait(&session_id, &transfer_id);
    let token = sftp.register_transfer(&transfer_id).await;
    let fetch = Command::FetchFiles {
        transfer_id: transfer_id.clone(),
        list_id,
        indices,
        dest,
    };
    let sent = sessions.send(&session_id, fetch).await;
    let result = match sent {
        Ok(()) => settle(&sessions, &session_id, &transfer_id, ended, token).await,
        Err(e) => Err(e),
    };
    sftp.finish_transfer(&transfer_id).await;
    sessions.fetches.forget(&transfer_id);
    result.map(|()| paths)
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
        cache.clear();
        assert!(!other.exists());
    }

    #[test]
    fn a_new_list_removes_the_older_lists_of_that_session_only() {
        let root = tempfile::tempdir().unwrap();
        let cache = Cache::in_dir(root.path());
        for (session, list) in [("s1", 1), ("s1", 2), ("s2", 1)] {
            std::fs::create_dir_all(cache.list(session, list)).unwrap();
        }
        cache.keep_only("s1", 2);
        assert!(!cache.list("s1", 1).exists());
        assert!(cache.list("s1", 2).exists());
        assert!(cache.list("s2", 1).exists());
        cache.keep_only("absent", 1);
    }

    #[test]
    fn the_waiter_resolves_with_the_end_event_and_with_the_session_gone() {
        let fetches = Fetches::default();
        let mut done = fetches.wait("s", "a");
        let mut failed = fetches.wait("s", "b");
        let mut other = fetches.wait("other", "c");
        fetches.ended("a", None);
        fetches.ended("b", Some("boom".into()));
        assert_eq!(done.try_recv().unwrap(), None);
        assert_eq!(failed.try_recv().unwrap(), Some("boom".into()));
        fetches.end_session("s");
        assert!(other.try_recv().is_err());
        fetches.end_session("other");
        assert_eq!(other.try_recv().unwrap(), Some(SESSION_GONE.into()));
    }

    #[test]
    fn a_list_is_only_offered_for_its_own_id() {
        let fetches = Fetches::default();
        let file = RemoteFile {
            index: 0,
            path: "a".into(),
            size: Some(1),
            is_dir: false,
        };
        fetches.set_list("s", 2, vec![file]);
        assert!(fetches.list("s", 2).is_some());
        assert!(fetches.list("s", 1).is_none());
        fetches.end_session("s");
        assert!(fetches.list("s", 2).is_none());
    }

    #[test]
    fn top_level_paths_name_each_picked_root_once() {
        let file = |index, path: &str| RemoteFile {
            index,
            path: path.into(),
            size: None,
            is_dir: false,
        };
        let list = [file(0, "d"), file(1, "d/a.txt"), file(2, "b.txt")];
        let all: Vec<&RemoteFile> = list.iter().collect();
        let paths = top_level(Path::new("/out"), &all, &[0, 2]);
        let want = [at("/out/d"), at("/out/b.txt")];
        assert_eq!(paths, want.map(|p| p.to_string_lossy().into_owned()));
    }
}
