use crate::{RemoteFile, TransferError};
use ironrdp_cliprdr::is_windows_device_name;
use ironrdp_cliprdr::pdu::{
    ClipboardFileAttributes, FileContentsFlags, FileContentsRequest, FileContentsResponse,
    FileDescriptor,
};
use std::collections::{HashMap, HashSet, VecDeque};
use std::fs::{self, File, OpenOptions};
use std::io::{self, Read, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
use std::sync::{Mutex, MutexGuard};
use std::time::{SystemTime, UNIX_EPOCH};

const CHUNK: u32 = 256 << 10;
const IN_FLIGHT: usize = 4;
const MOST_SERVED: u64 = 16 << 20;
const MAX_WIRE_NAME: usize = 259;
const FILETIME_TO_UNIX_SECS: u64 = 11_644_473_600;
// NAME_MAX is 255 bytes; the temp name adds ".", ".part" and the stem may get " (n)".
const MOST_NAME_BYTES: usize = 249;
const UNASKED: &str = "The remote desktop answered a request Voltius did not send";
const WRONG_AMOUNT: &str = "The remote desktop sent the wrong amount of file data";
static STREAM_IDS: AtomicU32 = AtomicU32::new(1);
static UNFINISHED: Mutex<Vec<PathBuf>> = Mutex::new(Vec::new());

fn unfinished() -> MutexGuard<'static, Vec<PathBuf>> {
    UNFINISHED.lock().unwrap_or_else(|e| e.into_inner())
}

fn forget_temp(temp: &Path) {
    unfinished().retain(|held| held != temp);
}

/// Removes the temp files of fetches still running, for an app that quits without dropping them.
pub fn remove_unfinished() {
    for temp in unfinished().drain(..) {
        let _ = fs::remove_file(temp);
    }
}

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
        path.push(windows_safe(clean));
    }
    (!path.as_os_str().is_empty()).then_some(path)
}

fn windows_safe(name: &str) -> String {
    let refused = |c: char| {
        c.is_control()
            || ['<', '>', ':', '"', '|', '?', '*', '\\', '/'].contains(&c)
            || ('\u{202a}'..='\u{202e}').contains(&c)
            || ('\u{2066}'..='\u{2069}').contains(&c)
    };
    name.chars()
        .map(|c| if refused(c) { '_' } else { c })
        .collect()
}

fn windows_name(name: &str) -> String {
    let safe = windows_safe(name.trim_end_matches(['.', ' ']));
    let (stem, rest) = safe.split_at(safe.find('.').unwrap_or(safe.len()));
    if safe.is_empty() {
        "_".to_owned()
    } else if is_windows_device_name(stem.trim_end()) {
        format!("{stem}_{rest}")
    } else {
        safe
    }
}

fn name_parts(name: &str) -> (&str, &str) {
    match name.rfind('.') {
        Some(at) if at > 0 && name.len() - at <= MOST_NAME_BYTES / 2 => name.split_at(at),
        _ => (name, ""),
    }
}

fn numbered_name(name: &str, n: u32) -> String {
    let (stem, ext) = name_parts(name);
    let tag = match n {
        1 => String::new(),
        _ => format!(" ({n})"),
    };
    let room = MOST_NAME_BYTES.saturating_sub(tag.len() + ext.len());
    let cut = (0..=room.min(stem.len()))
        .rev()
        .find(|at| stem.is_char_boundary(*at))
        .unwrap_or(0);
    format!("{}{tag}{ext}", &stem[..cut])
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

pub(crate) struct Offer {
    files: Vec<(FileDescriptor, PathBuf)>,
    skipped: Vec<String>,
    taken: HashSet<String>,
    stopped: AtomicBool,
}

impl Offer {
    pub(crate) fn build(paths: &[PathBuf]) -> io::Result<Offer> {
        let mut offer = Offer {
            files: Vec::new(),
            skipped: Vec::new(),
            taken: HashSet::new(),
            stopped: AtomicBool::new(false),
        };
        for path in paths {
            let Some(name) = path.file_name() else {
                return Err(invalid("a path has no file name"));
            };
            offer.add(path, None, &name.to_string_lossy())?;
        }
        if offer.files.is_empty() {
            return Err(invalid("nothing to send"));
        }
        Ok(offer)
    }

    fn add(&mut self, path: &Path, parent: Option<&str>, name: &str) -> io::Result<()> {
        let (name, wire) = self.wire_name(parent, &windows_name(name));
        // IronRDP drops longer names from the list it sends, which would shift every later index.
        if wire.encode_utf16().count() > MAX_WIRE_NAME {
            self.skipped.push(path.to_string_lossy().into_owned());
            return Ok(());
        }
        let meta = fs::metadata(path)?;
        let is_dir = meta.is_dir();
        if !is_dir && !meta.is_file() {
            return Ok(());
        }
        let mut file = FileDescriptor::new(name);
        file.relative_path = parent.map(str::to_owned);
        file.last_write_time = meta.modified().ok().and_then(filetime);
        file.attributes = Some(match is_dir {
            true => ClipboardFileAttributes::DIRECTORY,
            false => ClipboardFileAttributes::NORMAL,
        });
        file.file_size = (!is_dir).then_some(meta.len());
        self.files.push((file, path.to_path_buf()));
        if !is_dir {
            return Ok(());
        }
        let mut children = fs::read_dir(path)?.flatten().collect::<Vec<_>>();
        children.sort_by_key(|child| child.file_name());
        for child in children {
            if child.file_type().is_ok_and(|kind| kind.is_symlink()) {
                continue;
            }
            let name = child.file_name().to_string_lossy().into_owned();
            let child = child.path();
            if self.add(&child, Some(&wire), &name).is_err() {
                self.skipped.push(child.to_string_lossy().into_owned());
            }
        }
        Ok(())
    }

    // Windows names are case-insensitive, so "A.txt" and "a.txt" would land on one file.
    fn wire_name(&mut self, parent: Option<&str>, name: &str) -> (String, String) {
        let mut n = 1;
        loop {
            let name = numbered_name(name, n);
            let wire = match parent {
                Some(parent) => format!("{parent}\\{name}"),
                None => name.clone(),
            };
            if self.taken.insert(wire.to_lowercase()) {
                return (name, wire);
            }
            n += 1;
        }
    }

    pub(crate) fn descriptors(&self) -> Vec<FileDescriptor> {
        self.files.iter().map(|(file, _)| file.clone()).collect()
    }

    pub(crate) fn count(&self) -> usize {
        self.files.len()
    }

    pub(crate) fn skipped(&self) -> &[String] {
        &self.skipped
    }

    pub(crate) fn stop(&self) {
        self.stopped.store(true, Ordering::Relaxed);
    }

    pub(crate) fn size(&self, index: u32) -> Option<u64> {
        self.files.get(index as usize)?.0.file_size
    }

    pub(crate) fn span(&self, index: u32, offset: u64, len: u32) -> Option<u64> {
        let size = self.size(index)?;
        if offset > size {
            return None;
        }
        Some((size - offset).min(u64::from(len)).min(MOST_SERVED))
    }

    pub(crate) fn read(&self, index: u32, offset: u64, len: u32) -> io::Result<Vec<u8>> {
        if self.stopped.load(Ordering::Relaxed) {
            return Err(io::Error::from(io::ErrorKind::Interrupted));
        }
        let Some(len) = self.span(index, offset, len) else {
            return Err(invalid("outside the offered files"));
        };
        let (file, local) = &self.files[index as usize];
        let named = |e: io::Error| io::Error::new(e.kind(), format!("{}: {e}", file.name));
        let mut opened = File::open(local).map_err(named)?;
        opened.seek(SeekFrom::Start(offset)).map_err(named)?;
        let mut data = Vec::with_capacity(len as usize);
        opened.take(len).read_to_end(&mut data).map_err(named)?;
        Ok(data)
    }
}

fn invalid(message: &str) -> io::Error {
    io::Error::new(io::ErrorKind::InvalidInput, message)
}

fn filetime(time: SystemTime) -> Option<u64> {
    let since = time.duration_since(UNIX_EPOCH).ok()?;
    let secs = since.as_secs().checked_add(FILETIME_TO_UNIX_SECS)?;
    let ticks = secs.checked_mul(10_000_000)?;
    ticks.checked_add(u64::from(since.subsec_nanos() / 100))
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
        if self.done {
            return Err(io::Error::other("the file was already finished"));
        }
        let file = match &mut self.file {
            Some(file) => file,
            slot => slot.insert(OpenOptions::new().write(true).open(&self.temp)?),
        };
        file.seek(SeekFrom::Start(position))?;
        file.write_all(data)?;
        self.written += data.len() as u64;
        Ok(())
    }

    fn finish(&mut self) -> io::Result<()> {
        drop(self.file.take());
        if fs::symlink_metadata(&self.path).is_ok() {
            self.path = renumbered(&self.path);
        }
        fs::rename(&self.temp, &self.path)?;
        forget_temp(&self.temp);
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
    made_dirs: Vec<PathBuf>,
    made_files: Vec<PathBuf>,
    picked: Vec<u32>,
    locals: HashMap<u32, PathBuf>,
    built: bool,
}

impl Fetch {
    pub(crate) fn new(
        transfer_id: String,
        list: &[RemoteFile],
        indices: &[u32],
        dest: &Path,
    ) -> Result<Self, TransferError> {
        let mut fetch = Self {
            transfer_id,
            parts: Vec::new(),
            cursor: 0,
            retry: VecDeque::new(),
            asked: HashMap::new(),
            transferred: 0,
            total: 0,
            made_dirs: Vec::new(),
            made_files: Vec::new(),
            picked: indices.to_vec(),
            locals: HashMap::new(),
            built: false,
        };
        let picked = selected(list, indices)?;
        fetch.make_dirs(dest)?;
        let mut dirs = Dirs {
            dest,
            made: HashMap::new(),
            claimed: HashSet::new(),
        };
        for file in picked {
            let remote = file.path.as_str();
            if file.is_dir {
                let path = dirs.resolve(remote, &mut fetch.made_dirs)?;
                fetch.locals.insert(file.index, path);
                continue;
            }
            let (parent, name) = split(remote);
            let base = dirs.resolve(parent, &mut fetch.made_dirs)?;
            let claimed = &mut dirs.claimed;
            if file.size == Some(0) {
                let (path, _) = claim(&base, name, claimed, false, create_new).map_err(saving)?;
                fetch.locals.insert(file.index, path.clone());
                fetch.made_files.push(path);
            } else {
                let (path, _) = claim(&base, name, claimed, true, create_new).map_err(saving)?;
                let temp = temp_of(&path);
                unfinished().push(temp.clone());
                fetch.parts.push(Part {
                    index: file.index,
                    temp,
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
        fetch.total = fetch.parts.iter().filter_map(|part| part.size).sum();
        fetch.built = true;
        Ok(fetch)
    }

    fn make_dirs(&mut self, base: &Path) -> Result<(), TransferError> {
        let missing: Vec<PathBuf> = base
            .ancestors()
            .take_while(|dir| !dir.exists())
            .map(Path::to_path_buf)
            .collect();
        self.made_dirs.extend(missing.into_iter().rev());
        fs::create_dir_all(base).map_err(saving)
    }

    #[cfg(test)]
    fn open_files(&self) -> usize {
        self.parts.iter().filter(|part| part.file.is_some()).count()
    }

    pub(crate) fn roots(&self) -> Vec<(u32, PathBuf)> {
        let mut roots: Vec<(u32, PathBuf)> = Vec::new();
        for index in &self.picked {
            let part = self.parts.iter().find(|part| part.index == *index);
            let local = self.locals.get(index).or(part.map(|part| &part.path));
            if let Some(path) = local.filter(|_| !roots.iter().any(|(seen, _)| seen == index)) {
                roots.push((*index, path.clone()));
            }
        }
        roots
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
    ) -> Result<Step, TransferError> {
        let (at, ask) = self
            .asked
            .remove(&response.stream_id())
            .ok_or(TransferError::Protocol(UNASKED))?;
        let part = &mut self.parts[at];
        if response.is_error() {
            let name = file_name(&part.path).into_owned();
            return Err(TransferError::RemoteUnreadable(name));
        }
        match ask {
            Ask::Size => {
                let size = response
                    .data_as_size()
                    .map_err(|_| TransferError::Protocol(WRONG_AMOUNT))?;
                part.size = Some(size);
                self.total = self.total.saturating_add(size);
            }
            Ask::Range { position, len } => {
                let data = response.data();
                let got = u32::try_from(data.len())
                    .ok()
                    .filter(|got| (1..=len).contains(got))
                    .ok_or(TransferError::Protocol(WRONG_AMOUNT))?;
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
        } else if !self.asked.values().any(|(asked, _)| *asked == at) {
            drop(part.file.take());
        }
        Ok(match self.finished() {
            true => Step::Done,
            false => Step::Progress(self.transferred, self.total),
        })
    }
}

impl Drop for Fetch {
    fn drop(&mut self) {
        if self.built && self.finished() {
            return;
        }
        for part in self.parts.iter_mut().filter(|part| !part.done) {
            drop(part.file.take());
            let _ = fs::remove_file(&part.temp);
            forget_temp(&part.temp);
        }
        for file in &self.made_files {
            if fs::metadata(file).is_ok_and(|meta| meta.len() == 0) {
                let _ = fs::remove_file(file);
            }
        }
        for dir in self.made_dirs.iter().rev() {
            let _ = fs::remove_dir(dir);
        }
    }
}

struct Dirs<'a, 'd> {
    dest: &'d Path,
    made: HashMap<&'a str, PathBuf>,
    claimed: HashSet<String>,
}

impl<'a> Dirs<'a, '_> {
    fn resolve(
        &mut self,
        remote: &'a str,
        made_dirs: &mut Vec<PathBuf>,
    ) -> Result<PathBuf, TransferError> {
        if remote.is_empty() {
            return Ok(self.dest.to_path_buf());
        }
        if let Some(dir) = self.made.get(remote) {
            return Ok(dir.clone());
        }
        let (parent, name) = split(remote);
        let base = self.resolve(parent, made_dirs)?;
        let (path, ()) =
            claim(&base, name, &mut self.claimed, false, create_dir).map_err(saving)?;
        made_dirs.push(path.clone());
        self.made.insert(remote, path.clone());
        Ok(path)
    }
}

fn split(remote: &str) -> (&str, &str) {
    remote.rsplit_once('/').unwrap_or(("", remote))
}

pub fn selected<'a>(
    list: &'a [RemoteFile],
    indices: &[u32],
) -> Result<Vec<&'a RemoteFile>, TransferError> {
    let mut picked = Vec::new();
    for index in indices {
        let file = list.iter().find(|file| file.index == *index);
        picked.push(file.ok_or(TransferError::Gone)?);
    }
    let wanted = |file: &&RemoteFile| picked.iter().any(|pick| covers(pick, file));
    Ok(list.iter().filter(wanted).collect())
}

fn covers(pick: &RemoteFile, file: &RemoteFile) -> bool {
    let rest = file.path.strip_prefix(pick.path.as_str());
    pick.index == file.index || (pick.is_dir && rest.is_some_and(|rest| rest.starts_with('/')))
}

fn create_dir(path: &Path) -> io::Result<()> {
    fs::create_dir(path)
}

fn create_new(path: &Path) -> io::Result<File> {
    OpenOptions::new().write(true).create_new(true).open(path)
}

// `create` is the atomic claim: AlreadyExists means another fetch got the name first.
fn claim<T>(
    dir: &Path,
    name: &str,
    claimed: &mut HashSet<String>,
    as_temp: bool,
    create: impl Fn(&Path) -> io::Result<T>,
) -> io::Result<(PathBuf, T)> {
    let mut n = 1;
    loop {
        let candidate = numbered(dir, name, n);
        n += 1;
        let temp = temp_of(&candidate);
        let taken = claimed.contains(&key(&candidate)) || claimed.contains(&key(&temp));
        if taken || !vacant(&candidate) {
            continue;
        }
        match create(if as_temp { &temp } else { &candidate }) {
            Ok(made) => {
                claimed.insert(key(&temp));
                claimed.insert(key(&candidate));
                return Ok((candidate, made));
            }
            Err(e) if e.kind() == io::ErrorKind::AlreadyExists => {}
            Err(e) => return Err(e),
        }
    }
}

fn numbered(dir: &Path, name: &str, n: u32) -> PathBuf {
    dir.join(numbered_name(name, n))
}

fn renumbered(path: &Path) -> PathBuf {
    let dir = path.parent().unwrap_or(Path::new(""));
    let name = file_name(path);
    (2..)
        .map(|n| numbered(dir, &name, n))
        .find(|candidate| vacant(candidate))
        .unwrap_or_else(|| path.to_path_buf())
}

fn vacant(path: &Path) -> bool {
    fs::symlink_metadata(path).is_err() && fs::symlink_metadata(temp_of(path)).is_err()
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

fn saving(e: io::Error) -> TransferError {
    TransferError::Save(e.to_string())
}

#[cfg(test)]
pub(crate) fn tree_with_a_name_too_long(root: &Path) -> PathBuf {
    let top = root.join("top");
    let deep = top.join("d".repeat(200));
    fs::create_dir_all(&deep).unwrap();
    fs::write(deep.join("e".repeat(100)), b"x").unwrap();
    fs::write(deep.join("ok.txt"), b"y").unwrap();
    top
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
                assert!(fetch.open_files() <= IN_FLIGHT);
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
        let big = pattern(CHUNK as usize * 3 / 2);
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
    fn a_fetch_of_many_files_keeps_only_the_files_in_flight_open() {
        let dest = tempfile::tempdir().unwrap();
        let sizes = |i: u32| 1 + (i % 3) as usize * CHUNK as usize;
        let list: Vec<RemoteFile> = (0..50)
            .map(|i| entry(i, &format!("f{i}.bin"), Some(sizes(i) as u64)))
            .collect();
        let contents: HashMap<i32, Vec<u8>> =
            (0..50).map(|i| (i as i32, pattern(sizes(i)))).collect();
        let indices: Vec<u32> = (0..50).collect();
        let mut fetch = Fetch::new("t".into(), &list, &indices, dest.path()).unwrap();
        assert_eq!(fetch.open_files(), 0);
        let steps = run(&mut fetch, &contents, CHUNK as usize / 3);
        assert_eq!(steps.last(), Some(&Step::Done));
        assert_eq!(fetch.open_files(), 0);
        assert_eq!(names(dest.path()).len(), 50);
        assert_eq!(read(dest.path(), "f2.bin"), pattern(sizes(2)));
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
    fn a_missing_parent_never_merges_into_an_existing_local_folder() {
        let dest = tempfile::tempdir().unwrap();
        fs::create_dir_all(dest.path().join("AppData").join("x")).unwrap();
        let list = [entry(0, "AppData/x/y.txt", Some(1))];
        let mut fetch = Fetch::new("t".into(), &list, &[0], dest.path()).unwrap();
        run(&mut fetch, &HashMap::from([(0, b"y".to_vec())]), usize::MAX);
        let fresh = dest.path().join("AppData (2)").join("x");
        assert_eq!(read(&fresh, "y.txt"), b"y");
        assert!(names(&dest.path().join("AppData").join("x")).is_empty());
        assert_eq!(fetch.roots(), [(0, fresh.join("y.txt"))]);
    }

    #[test]
    fn a_folder_listed_after_its_children_reuses_their_folder() {
        let dest = tempfile::tempdir().unwrap();
        let list = [entry(0, "d/a.txt", Some(1)), folder(1, "d")];
        let mut fetch = Fetch::new("t".into(), &list, &[0, 1], dest.path()).unwrap();
        run(&mut fetch, &HashMap::from([(0, b"a".to_vec())]), usize::MAX);
        let d = dest.path().join("d");
        assert_eq!(names(dest.path()), ["d"]);
        assert_eq!(read(&d, "a.txt"), b"a");
        assert_eq!(fetch.roots(), [(0, d.join("a.txt")), (1, d)]);
    }

    #[test]
    fn two_fetches_into_the_same_folder_never_share_a_file() {
        let dest = tempfile::tempdir().unwrap();
        let list = [entry(0, "x.txt", Some(1))];
        let mut first = Fetch::new("a".into(), &list, &[0], dest.path()).unwrap();
        let mut second = Fetch::new("b".into(), &list, &[0], dest.path()).unwrap();
        run(&mut first, &HashMap::from([(0, b"1".to_vec())]), usize::MAX);
        run(
            &mut second,
            &HashMap::from([(0, b"2".to_vec())]),
            usize::MAX,
        );
        assert_eq!(read(dest.path(), "x.txt"), b"1");
        assert_eq!(read(dest.path(), "x (2).txt"), b"2");
        assert_eq!(first.roots(), [(0, dest.path().join("x.txt"))]);
        assert_eq!(second.roots(), [(0, dest.path().join("x (2).txt"))]);
    }

    #[test]
    fn a_file_that_appears_before_the_rename_is_not_overwritten() {
        let dest = tempfile::tempdir().unwrap();
        let list = [entry(0, "x.txt", Some(1))];
        let mut fetch = Fetch::new("a".into(), &list, &[0], dest.path()).unwrap();
        fs::write(dest.path().join("x.txt"), b"mine").unwrap();
        run(&mut fetch, &HashMap::from([(0, b"1".to_vec())]), usize::MAX);
        assert_eq!(read(dest.path(), "x.txt"), b"mine");
        assert_eq!(read(dest.path(), "x (2).txt"), b"1");
        assert_eq!(names(dest.path()), ["x (2).txt", "x.txt"]);
    }

    #[test]
    fn roots_are_the_paths_as_claimed_and_renumbered() {
        let dest = tempfile::tempdir().unwrap();
        fs::write(dest.path().join("report.pdf"), b"old").unwrap();
        let list = [
            folder(0, "d"),
            entry(1, "d/a.txt", Some(1)),
            entry(2, "report.pdf", Some(1)),
            entry(3, "e/n.txt", Some(1)),
        ];
        let contents: HashMap<i32, Vec<u8>> = (0..4).map(|i| (i, vec![b'x'])).collect();
        let mut fetch = Fetch::new("t".into(), &list, &[0, 2, 3], dest.path()).unwrap();
        run(&mut fetch, &contents, usize::MAX);
        let roots = fetch.roots();
        let want = [
            (0, dest.path().join("d")),
            (2, dest.path().join("report (2).pdf")),
            (3, dest.path().join("e").join("n.txt")),
        ];
        assert_eq!(roots, want);
        assert!(roots.iter().all(|(_, path)| path.exists()));
        assert_eq!(read(dest.path(), "report.pdf"), b"old");
    }

    #[test]
    fn roots_keep_each_index_apart_when_names_collide() {
        let dest = tempfile::tempdir().unwrap();
        let list = [
            entry(0, "a.txt", Some(1)),
            entry(1, "d/a.txt", Some(1)),
            entry(2, "d/b.txt", Some(1)),
        ];
        let contents: HashMap<i32, Vec<u8>> = (0..3).map(|i| (i, vec![b'x'])).collect();
        let mut fetch = Fetch::new("t".into(), &list, &[2, 0, 1, 0], dest.path()).unwrap();
        run(&mut fetch, &contents, usize::MAX);
        assert_eq!(
            fetch.roots(),
            [
                (2, dest.path().join("d").join("b.txt")),
                (0, dest.path().join("a.txt")),
                (1, dest.path().join("d").join("a.txt")),
            ]
        );
    }

    #[test]
    fn an_abandoned_fetch_removes_the_folders_and_empty_files_it_created() {
        let dest = tempfile::tempdir().unwrap();
        fs::create_dir(dest.path().join("old")).unwrap();
        let list = [
            folder(0, "d"),
            folder(1, "d/s"),
            entry(2, "d/s/a.txt", Some(5)),
            entry(3, "d/empty.txt", Some(0)),
            entry(4, "d/s/b.txt", Some(5)),
        ];
        let fetch = Fetch::new("t".into(), &list, &[0], dest.path()).unwrap();
        assert_eq!(names(&dest.path().join("d")), ["empty.txt", "s"]);
        drop(fetch);
        assert_eq!(names(dest.path()), ["old"]);
    }

    #[test]
    fn an_abandoned_fetch_keeps_a_folder_that_holds_a_finished_file() {
        let dest = tempfile::tempdir().unwrap();
        let list = [
            folder(0, "d"),
            entry(1, "d/a.txt", Some(1)),
            entry(2, "d/b.txt", Some(5)),
        ];
        let mut fetch = Fetch::new("t".into(), &list, &[0], dest.path()).unwrap();
        let window = fetch.next_requests();
        let contents = HashMap::from([(1, b"a".to_vec()), (2, b"bbbbb".to_vec())]);
        let first = window.iter().find(|r| r.index == 1).unwrap();
        let response = serve(first, &contents, usize::MAX);
        fetch.on_response(&response).unwrap();
        drop(fetch);
        assert_eq!(names(&dest.path().join("d")), ["a.txt"]);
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

    #[test]
    fn offer_walks_folders_with_backslash_relative_paths() {
        let root = tempfile::tempdir().unwrap();
        let top = root.path().join("top");
        fs::create_dir_all(top.join("sub").join("empty")).unwrap();
        fs::write(top.join("a.txt"), b"abc").unwrap();
        fs::write(top.join("sub").join("b.bin"), b"12345").unwrap();
        let loose = root.path().join("c.txt");
        fs::write(&loose, b"xy").unwrap();
        let offer = Offer::build(&[top, loose]).unwrap();
        let files = offer.descriptors();
        let shape: Vec<_> = files
            .iter()
            .map(|f| {
                let is_dir = f.attributes == Some(ClipboardFileAttributes::DIRECTORY);
                let path = f.relative_path.as_deref();
                (f.name.as_str(), path, is_dir, f.file_size)
            })
            .collect();
        assert_eq!(
            shape,
            [
                ("top", None, true, None),
                ("a.txt", Some("top"), false, Some(3)),
                ("sub", Some("top"), true, None),
                ("b.bin", Some("top\\sub"), false, Some(5)),
                ("empty", Some("top\\sub"), true, None),
                ("c.txt", None, false, Some(2)),
            ]
        );
        assert_eq!(offer.count(), 6);
        assert!(files.iter().all(|f| f.last_write_time.is_some()));
        assert_eq!(offer.read(1, 1, 10).unwrap(), b"bc");
        assert_eq!(offer.read(3, 0, 2).unwrap(), b"12");
        assert_eq!(offer.size(3), Some(5));
        assert_eq!(offer.size(0), None);
        assert!(offer.read(0, 0, 1).is_err());
        assert!(offer.read(1, 4, 1).is_err());
        assert!(offer.read(6, 0, 1).is_err());
        assert_eq!(windows_safe("a\\b:c"), "a_b_c");
        assert!(Offer::build(&[]).is_err());
    }

    #[cfg(unix)]
    #[test]
    fn offer_skips_symlinks_inside_a_folder() {
        let root = tempfile::tempdir().unwrap();
        let top = root.path().join("top");
        fs::create_dir(&top).unwrap();
        fs::write(top.join("a.txt"), b"abc").unwrap();
        let secret = root.path().join("secret");
        fs::write(&secret, b"key").unwrap();
        std::os::unix::fs::symlink(&secret, top.join("linked")).unwrap();
        std::os::unix::fs::symlink(root.path().join("gone"), top.join("dangling")).unwrap();
        let offer = Offer::build(&[top]).unwrap();
        assert_eq!((offer.count(), offer.skipped().len()), (2, 0));
        let missing = root.path().join("gone");
        assert!(Offer::build(&[missing]).is_err());
    }

    #[test]
    fn offer_counts_entries_left_out_for_a_name_too_long() {
        let root = tempfile::tempdir().unwrap();
        let top = tree_with_a_name_too_long(root.path());
        fs::write(top.join("a.txt"), b"abc").unwrap();
        let offer = Offer::build(&[top]).unwrap();
        assert_eq!((offer.count(), offer.skipped().len()), (4, 1));
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn offered_names_are_ones_windows_accepts_and_never_collide() {
        let root = tempfile::tempdir().unwrap();
        let top = root.path().join("top");
        fs::create_dir(&top).unwrap();
        let names = [
            "CON", "aux.c", "trail.", "nul .txt", "a:b", "a_b", "Same.txt", "same.TXT",
        ];
        for name in names {
            fs::write(top.join(name), b"x").unwrap();
        }
        let other = root.path().join("other");
        fs::create_dir(&other).unwrap();
        fs::write(other.join("top"), b"y").unwrap();
        let offer = Offer::build(&[top, other.join("top")]).unwrap();
        let wire: Vec<String> = offer
            .descriptors()
            .iter()
            .map(|f| match &f.relative_path {
                Some(dir) => format!("{dir}\\{}", f.name),
                None => f.name.clone(),
            })
            .collect();
        let want = [
            "top",
            "top\\CON_",
            "top\\Same.txt",
            "top\\a_b",
            "top\\a_b (2)",
            "top\\aux_.c",
            "top\\nul _.txt",
            "top\\same (2).TXT",
            "top\\trail",
            "top (2)",
        ];
        assert_eq!(wire, want);
        let lowered: HashSet<String> = wire.iter().map(|w| w.to_lowercase()).collect();
        assert_eq!(lowered.len(), wire.len());
    }

    #[test]
    fn hostile_remote_names_are_neutralised() {
        let shown = |remote: &str| safe_relative(remote).map(|p| p.to_string_lossy().into_owned());
        assert_eq!(
            shown("a\u{1b}[31mred\n.txt").as_deref(),
            Some("a_[31mred_.txt")
        );
        assert_eq!(
            shown("invoice\u{202e}fdp.exe").as_deref(),
            Some("invoice_fdp.exe")
        );
        assert_eq!(shown("x\u{2066}y").as_deref(), Some("x_y"));
    }

    #[test]
    fn long_names_are_shortened_to_fit_with_their_temp_and_copy_number() {
        let long = format!("{}.txt", "é".repeat(200));
        let first = numbered_name(&long, 1);
        let tenth = numbered_name(&long, 10);
        for name in [&first, &tenth] {
            assert!(name.len() <= MOST_NAME_BYTES, "{}", name.len());
            assert!(format!(".{name}.part").len() <= 255);
        }
        assert!(first.ends_with(".txt") && tenth.ends_with(" (10).txt"));
        assert_eq!(numbered_name("short.txt", 2), "short (2).txt");
        assert_eq!(numbered_name(".bashrc", 2), ".bashrc (2)");
        let odd_ext = format!("a.{}", "x".repeat(300));
        assert_eq!(numbered_name(&odd_ext, 1).len(), MOST_NAME_BYTES);
    }

    #[test]
    fn a_remote_file_with_a_name_at_the_limit_is_fetched_under_a_shorter_name() {
        let dest = tempfile::tempdir().unwrap();
        let long = format!("{}.bin", "n".repeat(251));
        let list = [entry(0, &long, Some(1)), entry(1, &long, Some(1))];
        let contents = HashMap::from([(0, b"a".to_vec()), (1, b"b".to_vec())]);
        let mut fetch = Fetch::new("t".into(), &list, &[0, 1], dest.path()).unwrap();
        let steps = run(&mut fetch, &contents, usize::MAX);
        assert_eq!(steps.last(), Some(&Step::Done));
        let saved = names(dest.path());
        assert_eq!(saved.len(), 2);
        assert!(saved
            .iter()
            .all(|name| name.len() <= MOST_NAME_BYTES && name.ends_with(".bin")));
        assert!(saved.iter().any(|name| name.ends_with(" (2).bin")));
    }

    #[test]
    fn an_empty_pick_is_finished_at_once_and_writes_nothing() {
        let dest = tempfile::tempdir().unwrap();
        let list = [entry(0, "a.txt", Some(1))];
        let mut fetch = Fetch::new("t".into(), &list, &[], dest.path()).unwrap();
        assert!(fetch.finished());
        assert!(fetch.next_requests().is_empty());
        assert!(fetch.roots().is_empty());
        assert!(names(dest.path()).is_empty());
    }

    #[test]
    fn temp_files_stay_registered_only_while_their_fetch_runs() {
        let dest = tempfile::tempdir().unwrap();
        let list = [entry(0, "a.bin", Some(2)), entry(1, "b.bin", Some(2))];
        let temps = |fetch: &Fetch| -> Vec<PathBuf> {
            fetch.parts.iter().map(|part| part.temp.clone()).collect()
        };
        let held = |temps: &[PathBuf]| temps.iter().filter(|t| unfinished().contains(t)).count();
        let mut done = Fetch::new("a".into(), &list, &[0], dest.path()).unwrap();
        let dropped = Fetch::new("b".into(), &list, &[1], dest.path()).unwrap();
        let (finished, abandoned) = (temps(&done), temps(&dropped));
        assert_eq!((held(&finished), held(&abandoned)), (1, 1));
        run(&mut done, &HashMap::from([(0, b"aa".to_vec())]), usize::MAX);
        assert_eq!(held(&finished), 0);
        drop(dropped);
        assert_eq!(held(&abandoned), 0);
        assert!(!abandoned[0].exists());
    }
}
