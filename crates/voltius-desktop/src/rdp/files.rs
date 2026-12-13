use crate::{DesktopError, RemoteFile};
use ironrdp_cliprdr::is_windows_device_name;
use ironrdp_cliprdr::pdu::{
    ClipboardFileAttributes, FileContentsFlags, FileContentsRequest, FileContentsResponse,
    FileDescriptor,
};
use std::collections::{HashMap, HashSet, VecDeque};
use std::fs::{self, File};
use std::io::{self, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU32, Ordering};

const CHUNK: u32 = 1 << 20;
const IN_FLIGHT: usize = 4;
pub(crate) const GONE: &str = "These files are no longer on the remote clipboard";
const UNASKED: &str = "The remote desktop answered a request Voltius did not send";
const WRONG_AMOUNT: &str = "The remote desktop sent the wrong amount of file data";
static STREAM_IDS: AtomicU32 = AtomicU32::new(1);

pub(crate) fn safe_relative(remote: &str) -> Option<PathBuf> {
    if remote.contains('\0') {
        return None;
    }
    let mut path = PathBuf::new();
    for (position, part) in remote.split(['\\', '/']).enumerate() {
        let drive = position == 0 && part.as_bytes().get(1) == Some(&b':');
        if part.is_empty() || part == "." || part == ".." || drive {
            return None;
        }
        let clean = part.trim_end_matches(['.', ' ']);
        let stem = clean.split('.').next().unwrap_or("").trim_end();
        if clean.is_empty() || is_windows_device_name(stem) {
            return None;
        }
        path.push(clean.replace(['<', '>', ':', '"', '|', '?', '*'], "_"));
    }
    (!path.as_os_str().is_empty()).then_some(path)
}

pub(crate) fn remote_files(list: &[FileDescriptor]) -> Vec<RemoteFile> {
    list.iter()
        .enumerate()
        .filter_map(|(index, file)| {
            let wire = match &file.relative_path {
                Some(dir) => format!("{dir}\\{}", file.name),
                None => file.name.clone(),
            };
            let path = safe_relative(&wire)?;
            let path = path
                .components()
                .map(|part| part.as_os_str().to_string_lossy())
                .collect::<Vec<_>>()
                .join("/");
            let is_dir = file
                .attributes
                .is_some_and(|a| a.contains(ClipboardFileAttributes::DIRECTORY));
            Some(RemoteFile {
                index: index as u32,
                path,
                size: file.file_size,
                is_dir,
            })
        })
        .collect()
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Step {
    Progress(u64, u64),
    Done,
}

#[derive(Debug, Clone, Copy)]
enum Ask {
    Size,
    Range { position: u64, len: u32 },
}

struct Part {
    index: u32,
    path: PathBuf,
    temp: PathBuf,
    size: Option<u64>,
    sizing: bool,
    requested: u64,
    written: u64,
    file: Option<File>,
    done: bool,
}

impl Part {
    fn write(&mut self, position: u64, data: &[u8]) -> io::Result<()> {
        let file = match self.file.take() {
            Some(file) => file,
            None => File::create(&self.temp)?,
        };
        let file = self.file.insert(file);
        file.seek(SeekFrom::Start(position))?;
        file.write_all(data)?;
        self.written += data.len() as u64;
        Ok(())
    }

    fn finish(&mut self) -> io::Result<()> {
        match self.file.take() {
            Some(file) => {
                drop(file);
                fs::rename(&self.temp, &self.path)?;
            }
            None => drop(File::create(&self.path)?),
        }
        self.done = true;
        Ok(())
    }
}

pub(crate) struct Fetch {
    pub(crate) transfer_id: String,
    parts: Vec<Part>,
    cursor: usize,
    retry: VecDeque<(usize, Ask)>,
    asked: HashMap<u32, (usize, Ask)>,
    transferred: u64,
    total: u64,
}

impl Fetch {
    pub(crate) fn new(
        transfer_id: String,
        list: &[RemoteFile],
        indices: &[u32],
        dest: &Path,
    ) -> Result<Self, DesktopError> {
        let mut parts = Vec::new();
        let mut dirs: HashMap<&str, PathBuf> = HashMap::new();
        let mut claimed = HashSet::new();
        for file in selected(list, indices)? {
            let remote = file.path.as_str();
            let (parent, name) = remote.rsplit_once('/').unwrap_or(("", remote));
            let base = match dirs.get(parent) {
                Some(dir) => dir.clone(),
                None => parent
                    .split('/')
                    .filter(|part| !part.is_empty())
                    .fold(dest.to_path_buf(), |path, part| path.join(part)),
            };
            fs::create_dir_all(&base).map_err(saving)?;
            let path = unclaimed(&base, name, &mut claimed);
            if file.is_dir {
                fs::create_dir(&path).map_err(saving)?;
                dirs.insert(remote, path);
            } else if file.size == Some(0) {
                File::create(&path).map_err(saving)?;
            } else {
                parts.push(Part {
                    index: file.index,
                    temp: temp_of(&path),
                    path,
                    size: file.size,
                    sizing: false,
                    requested: 0,
                    written: 0,
                    file: None,
                    done: false,
                });
            }
        }
        let total = parts.iter().filter_map(|part| part.size).sum();
        Ok(Self {
            transfer_id,
            parts,
            cursor: 0,
            retry: VecDeque::new(),
            asked: HashMap::new(),
            transferred: 0,
            total,
        })
    }

    pub(crate) fn owns(&self, stream_id: u32) -> bool {
        self.asked.contains_key(&stream_id)
    }

    pub(crate) fn finished(&self) -> bool {
        self.parts.iter().all(|part| part.done)
    }

    pub(crate) fn next_requests(&mut self) -> Vec<FileContentsRequest> {
        let mut requests = Vec::new();
        while self.asked.len() < IN_FLIGHT {
            let Some((at, ask)) = self.next_ask() else {
                break;
            };
            let stream_id = STREAM_IDS.fetch_add(1, Ordering::Relaxed);
            let (flags, position, requested_size) = match ask {
                Ask::Size => (FileContentsFlags::SIZE, 0, 8),
                Ask::Range { position, len } => (FileContentsFlags::RANGE, position, len),
            };
            requests.push(FileContentsRequest {
                stream_id,
                index: i32::try_from(self.parts[at].index).unwrap_or(i32::MAX),
                flags,
                position,
                requested_size,
                data_id: None,
            });
            self.asked.insert(stream_id, (at, ask));
        }
        requests
    }

    fn next_ask(&mut self) -> Option<(usize, Ask)> {
        if let Some(retry) = self.retry.pop_front() {
            return Some(retry);
        }
        while let Some(part) = self.parts.get_mut(self.cursor) {
            let ask = match part.size {
                None if part.sizing => return None,
                None => {
                    part.sizing = true;
                    Ask::Size
                }
                Some(size) if part.requested < size => {
                    let len = (size - part.requested).min(u64::from(CHUNK)) as u32;
                    let ask = Ask::Range {
                        position: part.requested,
                        len,
                    };
                    part.requested += u64::from(len);
                    ask
                }
                Some(_) => {
                    self.cursor += 1;
                    continue;
                }
            };
            return Some((self.cursor, ask));
        }
        None
    }

    pub(crate) fn on_response(
        &mut self,
        response: &FileContentsResponse<'_>,
    ) -> Result<Step, DesktopError> {
        let (at, ask) = self
            .asked
            .remove(&response.stream_id())
            .ok_or_else(|| transfer(UNASKED))?;
        let part = &mut self.parts[at];
        if response.is_error() {
            let name = file_name(&part.path);
            return Err(transfer(format!(
                "The remote desktop could not read {name}"
            )));
        }
        match ask {
            Ask::Size => {
                let size = response.data_as_size().map_err(transfer)?;
                part.size = Some(size);
                self.total = self.total.saturating_add(size);
            }
            Ask::Range { position, len } => {
                let data = response.data();
                let got = u32::try_from(data.len())
                    .ok()
                    .filter(|got| (1..=len).contains(got))
                    .ok_or_else(|| transfer(WRONG_AMOUNT))?;
                part.write(position, data).map_err(saving)?;
                self.transferred += u64::from(got);
                if got < len {
                    let rest = Ask::Range {
                        position: position + u64::from(got),
                        len: len - got,
                    };
                    self.retry.push_back((at, rest));
                }
            }
        }
        if part.size == Some(part.written) {
            part.finish().map_err(saving)?;
        }
        Ok(match self.finished() {
            true => Step::Done,
            false => Step::Progress(self.transferred, self.total),
        })
    }
}

impl Drop for Fetch {
    fn drop(&mut self) {
        for part in self.parts.iter_mut().filter(|part| !part.done) {
            drop(part.file.take());
            let _ = fs::remove_file(&part.temp);
        }
    }
}

fn selected<'a>(
    list: &'a [RemoteFile],
    indices: &[u32],
) -> Result<Vec<&'a RemoteFile>, DesktopError> {
    let mut picked = Vec::new();
    for index in indices {
        let file = list.iter().find(|file| file.index == *index);
        picked.push(file.ok_or_else(|| transfer(GONE))?);
    }
    let wanted = |file: &&RemoteFile| picked.iter().any(|pick| covers(pick, file));
    Ok(list.iter().filter(wanted).collect())
}

fn covers(pick: &RemoteFile, file: &RemoteFile) -> bool {
    let rest = file.path.strip_prefix(pick.path.as_str());
    pick.index == file.index || (pick.is_dir && rest.is_some_and(|rest| rest.starts_with('/')))
}

fn unclaimed(dir: &Path, name: &str, claimed: &mut HashSet<String>) -> PathBuf {
    let (stem, ext) = match name.rsplit_once('.') {
        Some((stem, ext)) if !stem.is_empty() => (stem, format!(".{ext}")),
        _ => (name, String::new()),
    };
    let mut n = 1u32;
    loop {
        let candidate = match n {
            1 => dir.join(name),
            _ => dir.join(format!("{stem} ({n}){ext}")),
        };
        let temp = temp_of(&candidate);
        if free(&candidate, claimed) && free(&temp, claimed) {
            claimed.insert(key(&temp));
            claimed.insert(key(&candidate));
            return candidate;
        }
        n += 1;
    }
}

fn free(path: &Path, claimed: &HashSet<String>) -> bool {
    !claimed.contains(&key(path)) && fs::symlink_metadata(path).is_err()
}

// Case-folded so names differing only in case never share a file on Windows or macOS.
fn key(path: &Path) -> String {
    path.to_string_lossy().to_lowercase()
}

fn temp_of(path: &Path) -> PathBuf {
    path.with_file_name(format!(".{}.part", file_name(path)))
}

fn file_name(path: &Path) -> std::borrow::Cow<'_, str> {
    path.file_name().unwrap_or_default().to_string_lossy()
}

fn transfer(reason: impl std::fmt::Display) -> DesktopError {
    DesktopError::Transfer(reason.to_string())
}

fn saving(e: io::Error) -> DesktopError {
    transfer(format!("Could not save the copied files: {e}"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use ironrdp_cliprdr::pdu::OwnedFileContentsResponse;

    fn entry(index: u32, path: &str, size: Option<u64>) -> RemoteFile {
        RemoteFile {
            index,
            path: path.to_owned(),
            size,
            is_dir: false,
        }
    }

    fn folder(index: u32, path: &str) -> RemoteFile {
        RemoteFile {
            is_dir: true,
            ..entry(index, path, None)
        }
    }

    fn serve(
        request: &FileContentsRequest,
        contents: &HashMap<i32, Vec<u8>>,
        most: usize,
    ) -> OwnedFileContentsResponse {
        let data = &contents[&request.index];
        if request.flags.contains(FileContentsFlags::SIZE) {
            return FileContentsResponse::new_size_response(request.stream_id, data.len() as u64);
        }
        let start = request.position as usize;
        let len = (request.requested_size as usize).min(most);
        let end = (start + len).min(data.len());
        FileContentsResponse::new_data_response(request.stream_id, data[start..end].to_vec())
    }

    fn run(fetch: &mut Fetch, contents: &HashMap<i32, Vec<u8>>, most: usize) -> Vec<Step> {
        let mut steps = Vec::new();
        loop {
            let window = fetch.next_requests();
            if window.is_empty() {
                return steps;
            }
            for request in window.iter().rev() {
                let response = serve(request, contents, most);
                steps.push(fetch.on_response(&response).unwrap());
            }
        }
    }

    fn names(dir: &Path) -> Vec<String> {
        let mut names: Vec<String> = fs::read_dir(dir)
            .unwrap()
            .map(|entry| entry.unwrap().file_name().to_string_lossy().into_owned())
            .collect();
        names.sort();
        names
    }

    fn read(dir: &Path, name: &str) -> Vec<u8> {
        fs::read(dir.join(name)).unwrap()
    }

    fn pattern(len: usize) -> Vec<u8> {
        (0..len).map(|i| (i % 251) as u8).collect()
    }

    #[test]
    fn fetch_writes_ranges_in_order_even_when_responses_arrive_out_of_order() {
        let dest = tempfile::tempdir().unwrap();
        let big = pattern(3 << 19);
        let small = b"0123456789".to_vec();
        let list = [
            entry(0, "big.bin", Some(big.len() as u64)),
            entry(1, "small.txt", Some(10)),
        ];
        let contents = HashMap::from([(0, big.clone()), (1, small.clone())]);
        let mut fetch = Fetch::new("t".into(), &list, &[0, 1], dest.path()).unwrap();
        let steps = run(&mut fetch, &contents, usize::MAX);
        assert_eq!(steps.last(), Some(&Step::Done));
        assert!(fetch.finished());
        assert_eq!(read(dest.path(), "big.bin"), big);
        assert_eq!(read(dest.path(), "small.txt"), small);
        assert_eq!(names(dest.path()), ["big.bin", "small.txt"]);
    }

    #[test]
    fn fetch_of_a_folder_index_includes_its_children() {
        let dest = tempfile::tempdir().unwrap();
        let list = [
            folder(0, "d"),
            entry(1, "d/a.txt", Some(1)),
            folder(2, "d/s"),
            entry(3, "d/s/b.txt", None),
            entry(4, "d/empty.txt", Some(0)),
            entry(5, "d2.txt", Some(1)),
            entry(6, "other.txt", Some(1)),
        ];
        let contents = HashMap::from([(1, b"a".to_vec()), (3, b"bb".to_vec())]);
        let mut fetch = Fetch::new("t".into(), &list, &[0], dest.path()).unwrap();
        let steps = run(&mut fetch, &contents, usize::MAX);
        assert_eq!(steps.last(), Some(&Step::Done));
        assert_eq!(names(dest.path()), ["d"]);
        let d = dest.path().join("d");
        assert_eq!(names(&d), ["a.txt", "empty.txt", "s"]);
        assert_eq!(read(&d, "a.txt"), b"a");
        assert_eq!(read(&d.join("s"), "b.txt"), b"bb");
        assert!(read(&d, "empty.txt").is_empty());
    }

    #[test]
    fn an_error_response_ends_the_fetch_and_removes_partial_files() {
        let dest = tempfile::tempdir().unwrap();
        let big = pattern(3 << 19);
        let list = [entry(0, "big.bin", Some(big.len() as u64))];
        let contents = HashMap::from([(0, big)]);
        let mut fetch = Fetch::new("t".into(), &list, &[0], dest.path()).unwrap();
        let window = fetch.next_requests();
        assert_eq!(window.len(), 2);
        let first = serve(&window[0], &contents, usize::MAX);
        assert!(matches!(fetch.on_response(&first), Ok(Step::Progress(..))));
        assert_eq!(names(dest.path()), [".big.bin.part"]);
        let failed = FileContentsResponse::new_error(window[1].stream_id);
        assert!(fetch.on_response(&failed).is_err());
        drop(fetch);
        assert!(names(dest.path()).is_empty());
    }

    #[test]
    fn progress_never_exceeds_total() {
        let dest = tempfile::tempdir().unwrap();
        let list = [
            entry(0, "known.bin", Some(5000)),
            entry(1, "unknown.bin", None),
        ];
        let contents = HashMap::from([(0, pattern(5000)), (1, pattern(3000))]);
        let mut fetch = Fetch::new("t".into(), &list, &[0, 1], dest.path()).unwrap();
        let steps = run(&mut fetch, &contents, 700);
        assert_eq!(steps.last(), Some(&Step::Done));
        for step in &steps {
            if let Step::Progress(transferred, total) = step {
                assert!(transferred <= total, "{step:?}");
            }
        }
        assert_eq!(read(dest.path(), "known.bin"), pattern(5000));
        assert_eq!(read(dest.path(), "unknown.bin"), pattern(3000));
    }

    #[test]
    fn colliding_names_are_numbered_instead_of_overwritten() {
        let dest = tempfile::tempdir().unwrap();
        fs::write(dest.path().join("keep.txt"), b"mine").unwrap();
        let list = [
            entry(0, "a_b.txt", Some(1)),
            entry(1, "a_b.txt", Some(1)),
            entry(2, "A_B.txt", Some(1)),
            entry(3, "keep.txt", Some(1)),
            entry(4, "a", Some(1)),
            folder(5, "a"),
            entry(6, "a/in.txt", Some(1)),
        ];
        let contents: HashMap<i32, Vec<u8>> = (0..7).map(|i| (i, vec![b'0' + i as u8])).collect();
        let indices: Vec<u32> = (0..7).collect();
        let mut fetch = Fetch::new("t".into(), &list, &indices, dest.path()).unwrap();
        run(&mut fetch, &contents, usize::MAX);
        let root = dest.path();
        assert_eq!(read(root, "a_b.txt"), b"0");
        assert_eq!(read(root, "a_b (2).txt"), b"1");
        assert_eq!(read(root, "A_B (3).txt"), b"2");
        assert_eq!(read(root, "keep.txt"), b"mine");
        assert_eq!(read(root, "keep (2).txt"), b"3");
        assert_eq!(read(root, "a"), b"4");
        assert_eq!(read(&root.join("a (2)"), "in.txt"), b"6");
    }

    #[test]
    fn unsafe_remote_paths_are_rejected() {
        for bad in [
            "..\\x",
            "a\\..\\b",
            "C:\\x",
            "\\\\srv\\x",
            "/etc/passwd",
            "",
            "CON",
            "dir\\nul.txt",
            "CON ",
            "nul .",
            "NUL .txt",
            "a\0b",
        ] {
            assert_eq!(safe_relative(bad), None, "{bad:?}");
        }
        assert_eq!(
            safe_relative("dir\\sub\\f.txt"),
            Some(PathBuf::from("dir").join("sub").join("f.txt"))
        );
        assert_eq!(safe_relative("a?b.txt. "), Some(PathBuf::from("a_b.txt")));
    }

    #[test]
    fn remote_files_keep_indices_and_drop_unsafe_entries() {
        let list = [
            FileDescriptor::new("a.txt").with_file_size(3),
            FileDescriptor::new("x").with_relative_path(".."),
            FileDescriptor::new("d").with_attributes(ClipboardFileAttributes::DIRECTORY),
            FileDescriptor::new("b").with_relative_path("d"),
        ];
        let files = remote_files(&list);
        assert_eq!(files.iter().map(|f| f.index).collect::<Vec<_>>(), [0, 2, 3]);
        assert_eq!(
            files.iter().map(|f| f.path.as_str()).collect::<Vec<_>>(),
            ["a.txt", "d", "d/b"]
        );
        assert_eq!(
            files.iter().map(|f| f.is_dir).collect::<Vec<_>>(),
            [false, true, false]
        );
        assert_eq!(files[0].size, Some(3));
    }
}
