use super::files::{remote_files, Fetch, Step, GONE};
use super::protocol;
use crate::{clipboard_too_large, transfer_ended, DesktopError, RemoteFile, ServerEvent};
use ironrdp_cliprdr::backend::CliprdrBackend;
use ironrdp_cliprdr::pdu::{
    ClipboardFormat, ClipboardFormatId, ClipboardFormatName, ClipboardGeneralCapabilityFlags,
    FileContentsRequest, FileContentsResponse, FileDescriptor, FormatDataRequest,
    FormatDataResponse, LockDataId, OwnedFileContentsResponse, OwnedFormatDataResponse,
};
use ironrdp_cliprdr::Client;
use ironrdp_cliprdr::{CliprdrClient, CliprdrSvcMessages};
use ironrdp_core::IntoOwned;
use ironrdp_session::ActiveStage;
use std::path::Path;
use std::sync::mpsc::{channel, Receiver, Sender};
use std::time::{Duration, Instant};

const TEXT: ClipboardFormatId = ClipboardFormatId::CF_UNICODETEXT;
const PROGRESS_EVERY: Duration = Duration::from_millis(100);
const REPLACED: &str = "The remote clipboard changed before the copy finished";
const REFUSED: &str = "The remote desktop refused to send the files";
pub(super) const SESSION_ENDED: &str = "The remote desktop session ended before the copy finished";

#[derive(Debug, PartialEq, Eq)]
enum Event {
    FormatsWanted,
    RemoteCopied,
    TextWanted(ClipboardFormatId),
    FilesSupported,
    RemoteFileFormat(ClipboardFormatId),
    RemoteFileList(Vec<FileDescriptor>, Option<u32>),
    FileContents(OwnedFileContentsResponse),
    Remote(ServerEvent),
}

#[derive(Debug)]
pub(super) struct Backend {
    events: Sender<Event>,
    files_supported: bool,
}

ironrdp_core::impl_as_any!(Backend);

impl Backend {
    fn send(&self, event: Event) {
        let _ = self.events.send(event);
    }
}

impl CliprdrBackend for Backend {
    fn temporary_directory(&self) -> &str {
        ""
    }

    fn client_capabilities(&self) -> ClipboardGeneralCapabilityFlags {
        ClipboardGeneralCapabilityFlags::STREAM_FILECLIP_ENABLED
            | ClipboardGeneralCapabilityFlags::FILECLIP_NO_FILE_PATHS
            | ClipboardGeneralCapabilityFlags::CAN_LOCK_CLIPDATA
            | ClipboardGeneralCapabilityFlags::HUGE_FILE_SUPPORT_ENABLED
            | ClipboardGeneralCapabilityFlags::USE_LONG_FORMAT_NAMES
    }

    fn on_ready(&mut self) {
        self.send(Event::FormatsWanted);
    }

    fn on_request_format_list(&mut self) {
        self.send(Event::FormatsWanted);
    }

    fn on_process_negotiated_capabilities(&mut self, flags: ClipboardGeneralCapabilityFlags) {
        if flags.contains(ClipboardGeneralCapabilityFlags::STREAM_FILECLIP_ENABLED) {
            self.files_supported = true;
            self.send(Event::FilesSupported);
        }
    }

    fn on_remote_copy(&mut self, formats: &[ClipboardFormat]) {
        if formats.iter().any(|format| format.id() == TEXT) {
            self.send(Event::RemoteCopied);
        }
        let file_list = formats.iter().find(|format| {
            format
                .name()
                .is_some_and(|name| name.value() == ClipboardFormatName::FILE_LIST.value())
        });
        if let Some(format) = file_list.filter(|_| self.files_supported) {
            self.send(Event::RemoteFileFormat(format.id()));
        }
    }

    fn on_format_data_request(&mut self, request: FormatDataRequest) {
        self.send(Event::TextWanted(request.format));
    }

    fn on_format_data_response(&mut self, response: FormatDataResponse<'_>) {
        if response.is_error() {
            return;
        }
        // Each UTF-16 unit but the terminator is at least one UTF-8 byte: rejects without decoding.
        let units = response.data().len() / 2;
        let event = match clipboard_too_large(units.saturating_sub(1)) {
            Some(event) => event,
            None => match response.to_unicode_string() {
                Ok(text) => {
                    let text = from_remote(&text);
                    match clipboard_too_large(text.len()) {
                        Some(event) => event,
                        None => ServerEvent::Clipboard(text),
                    }
                }
                Err(_) => return,
            },
        };
        self.send(Event::Remote(event));
    }

    fn on_file_contents_request(&mut self, _: FileContentsRequest) {}

    fn on_file_contents_response(&mut self, response: FileContentsResponse<'_>) {
        self.send(Event::FileContents(response.into_owned()));
    }

    fn on_remote_file_list(&mut self, files: &[FileDescriptor], lock: Option<u32>) {
        self.send(Event::RemoteFileList(files.to_vec(), lock));
    }

    fn on_lock(&mut self, _: LockDataId) {}

    fn on_unlock(&mut self, _: LockDataId) {}
}

struct Active {
    fetch: Fetch,
    last: Option<Instant>,
}

impl Active {
    fn progress_due(&mut self) -> bool {
        let due = self.last.is_none_or(|at| at.elapsed() >= PROGRESS_EVERY);
        if due {
            self.last = Some(Instant::now());
        }
        due
    }
}

pub(super) struct Clipboard {
    events: Receiver<Event>,
    local: Option<String>,
    list_id: u64,
    files: Vec<RemoteFile>,
    lock: Option<u32>,
    fetches: Vec<Active>,
}

impl Clipboard {
    pub(super) fn new() -> (Self, Backend) {
        let (sender, events) = channel();
        (
            Self {
                events,
                local: None,
                list_id: 0,
                files: Vec::new(),
                lock: None,
                fetches: Vec::new(),
            },
            Backend {
                events: sender,
                files_supported: false,
            },
        )
    }

    pub(super) fn copy(
        &mut self,
        stage: &mut ActiveStage,
        text: String,
        out: &mut Vec<u8>,
    ) -> Result<(), DesktopError> {
        self.local = Some(text);
        let Some(cliprdr) = stage.get_svc_processor_mut::<CliprdrClient>() else {
            return Ok(());
        };
        if !cliprdr.is_ready() {
            return Ok(());
        }
        let messages = cliprdr.initiate_copy(&self.formats()).map_err(protocol)?;
        send(stage, messages, out)
    }

    pub(super) fn drain(
        &mut self,
        stage: &mut ActiveStage,
        mut emit: impl FnMut(ServerEvent),
        out: &mut Vec<u8>,
    ) -> Result<(), DesktopError> {
        while let Ok(event) = self.events.try_recv() {
            let Some(event) = self.handle(event, &mut emit) else {
                continue;
            };
            let Some(cliprdr) = stage.get_svc_processor_mut::<CliprdrClient>() else {
                return Ok(());
            };
            let messages = match event {
                Event::FormatsWanted => cliprdr.initiate_copy(&self.formats()),
                Event::RemoteCopied => cliprdr.initiate_paste(TEXT),
                Event::TextWanted(format) => cliprdr.submit_format_data(self.answer(format)),
                Event::RemoteFileFormat(format) => cliprdr.initiate_paste(format),
                Event::Remote(_)
                | Event::FilesSupported
                | Event::RemoteFileList(..)
                | Event::FileContents(_) => continue,
            }
            .map_err(protocol)?;
            send(stage, messages, out)?;
        }
        self.pump(stage, &mut emit, out)
    }

    pub(super) fn tick(
        &mut self,
        stage: &mut ActiveStage,
        emit: impl FnMut(ServerEvent),
        out: &mut Vec<u8>,
    ) -> Result<(), DesktopError> {
        if let Some(cliprdr) = stage.get_svc_processor_mut::<CliprdrClient>() {
            let messages = cliprdr.drive_timeouts().map_err(protocol)?;
            send(stage, messages, out)?;
        }
        self.drain(stage, emit, out)
    }

    fn handle(&mut self, event: Event, mut emit: impl FnMut(ServerEvent)) -> Option<Event> {
        match event {
            Event::Remote(event) => emit(event),
            Event::FilesSupported => emit(ServerEvent::FileCopySupported),
            Event::RemoteFileList(list, lock) => self.on_file_list(&list, lock, emit),
            Event::FileContents(response) => self.on_file_contents(&response, emit),
            event => return Some(event),
        }
        None
    }

    fn on_file_list(
        &mut self,
        list: &[FileDescriptor],
        lock: Option<u32>,
        mut emit: impl FnMut(ServerEvent),
    ) {
        self.end_fetches(REPLACED, &mut emit);
        self.list_id += 1;
        self.lock = lock;
        self.files = remote_files(list);
        emit(ServerEvent::RemoteFiles {
            list_id: self.list_id,
            files: self.files.clone(),
        });
    }

    pub(super) fn fetch(
        &mut self,
        transfer_id: String,
        list_id: u64,
        indices: &[u32],
        dest: &Path,
        mut emit: impl FnMut(ServerEvent),
    ) {
        let started = match list_id == self.list_id {
            true => Fetch::new(transfer_id.clone(), &self.files, indices, dest),
            false => Err(DesktopError::Transfer(GONE.to_owned())),
        };
        match started {
            Ok(fetch) => self.fetches.push(Active { fetch, last: None }),
            Err(e) => emit(transfer_ended(transfer_id, Some(e.to_string()))),
        }
    }

    pub(super) fn cancel(&mut self, transfer_id: &str, mut emit: impl FnMut(ServerEvent)) {
        if let Some(at) = self.position(|fetch| fetch.transfer_id == transfer_id) {
            self.end(at, Some(DesktopError::Cancelled.to_string()), &mut emit);
        }
    }

    pub(super) fn end_fetches(&mut self, reason: &str, mut emit: impl FnMut(ServerEvent)) {
        while !self.fetches.is_empty() {
            self.end(0, Some(reason.to_owned()), &mut emit);
        }
    }

    fn position(&self, test: impl Fn(&Fetch) -> bool) -> Option<usize> {
        self.fetches.iter().position(|active| test(&active.fetch))
    }

    fn end(&mut self, at: usize, error: Option<String>, mut emit: impl FnMut(ServerEvent)) {
        let active = self.fetches.remove(at);
        let paths = match error {
            None => active.fetch.roots(),
            Some(_) => Vec::new(),
        };
        emit(ServerEvent::TransferEnded {
            transfer_id: active.fetch.transfer_id.clone(),
            error,
            paths,
        });
    }

    fn on_file_contents(
        &mut self,
        response: &FileContentsResponse<'_>,
        mut emit: impl FnMut(ServerEvent),
    ) {
        let Some(at) = self.position(|fetch| fetch.owns(response.stream_id())) else {
            return;
        };
        let active = &mut self.fetches[at];
        match active.fetch.on_response(response) {
            Ok(Step::Progress(transferred, total)) => {
                if active.progress_due() {
                    emit(ServerEvent::TransferProgress {
                        transfer_id: active.fetch.transfer_id.clone(),
                        transferred,
                        total,
                    });
                }
            }
            Ok(Step::Done) => {}
            Err(e) => self.end(at, Some(e.to_string()), emit),
        }
    }

    fn pump(
        &mut self,
        stage: &mut ActiveStage,
        mut emit: impl FnMut(ServerEvent),
        out: &mut Vec<u8>,
    ) -> Result<(), DesktopError> {
        let mut at = 0;
        while at < self.fetches.len() {
            let requests = self.fetches[at].fetch.next_requests();
            if !self.request(stage, requests, out)? {
                self.end(at, Some(REFUSED.to_owned()), &mut emit);
            } else if self.fetches[at].fetch.finished() {
                self.end(at, None, &mut emit);
            } else {
                at += 1;
            }
        }
        Ok(())
    }

    fn request(
        &self,
        stage: &mut ActiveStage,
        requests: Vec<FileContentsRequest>,
        out: &mut Vec<u8>,
    ) -> Result<bool, DesktopError> {
        for mut request in requests {
            request.data_id = self.lock;
            let Some(cliprdr) = stage.get_svc_processor_mut::<CliprdrClient>() else {
                return Ok(false);
            };
            match cliprdr.request_file_contents(request) {
                Ok(messages) => send(stage, messages, out)?,
                Err(_) => return Ok(false),
            }
        }
        Ok(true)
    }

    fn formats(&self) -> Vec<ClipboardFormat> {
        self.local
            .iter()
            .map(|_| ClipboardFormat::new(TEXT))
            .collect()
    }

    fn answer(&self, format: ClipboardFormatId) -> OwnedFormatDataResponse {
        match &self.local {
            Some(text) if format == TEXT => {
                OwnedFormatDataResponse::new_unicode_string(&to_remote(text))
            }
            _ => OwnedFormatDataResponse::new_error(),
        }
    }
}

fn send(
    stage: &ActiveStage,
    messages: CliprdrSvcMessages<Client>,
    out: &mut Vec<u8>,
) -> Result<(), DesktopError> {
    let encoded = stage
        .process_svc_processor_messages(messages)
        .map_err(protocol)?;
    out.extend_from_slice(&encoded);
    Ok(())
}

fn to_remote(text: &str) -> String {
    from_remote(text).replace('\n', "\r\n")
}

fn from_remote(text: &str) -> String {
    text.replace("\r\n", "\n")
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    #[test]
    fn line_endings_become_crlf_remotely_and_lf_locally() {
        assert_eq!(to_remote("a\nb\r\nc"), "a\r\nb\r\nc");
        assert_eq!(from_remote("a\r\nb\nc"), "a\nb\nc");
        assert_eq!(from_remote(&to_remote("x\n\ny")), "x\n\ny");
    }

    #[test]
    fn the_backend_reports_text_copies_and_decodes_pasted_utf16() {
        let (clipboard, mut backend) = Clipboard::new();
        backend.on_remote_copy(&[ClipboardFormat::new(ClipboardFormatId::CF_TEXT)]);
        backend.on_remote_copy(&[ClipboardFormat::new(TEXT)]);
        let pasted = OwnedFormatDataResponse::new_unicode_string("é\r\n€");
        backend.on_format_data_response(pasted);
        backend.on_format_data_response(OwnedFormatDataResponse::new_error());
        backend.on_request_format_list();
        let events: Vec<Event> = clipboard.events.try_iter().collect();
        assert_eq!(
            events,
            [
                Event::RemoteCopied,
                Event::Remote(ServerEvent::Clipboard("é\n€".to_owned())),
                Event::FormatsWanted,
            ]
        );
    }

    #[test]
    fn file_copy_is_announced_only_when_the_server_negotiates_it() {
        let (clipboard, mut backend) = Clipboard::new();
        let caps = backend.client_capabilities();
        for flag in [
            ClipboardGeneralCapabilityFlags::STREAM_FILECLIP_ENABLED,
            ClipboardGeneralCapabilityFlags::FILECLIP_NO_FILE_PATHS,
            ClipboardGeneralCapabilityFlags::CAN_LOCK_CLIPDATA,
            ClipboardGeneralCapabilityFlags::HUGE_FILE_SUPPORT_ENABLED,
            ClipboardGeneralCapabilityFlags::USE_LONG_FORMAT_NAMES,
        ] {
            assert!(caps.contains(flag), "{flag:?}");
        }
        backend.on_process_negotiated_capabilities(
            ClipboardGeneralCapabilityFlags::USE_LONG_FORMAT_NAMES,
        );
        assert_eq!(clipboard.events.try_iter().count(), 0);
        backend.on_process_negotiated_capabilities(caps);
        let events: Vec<Event> = clipboard.events.try_iter().collect();
        assert_eq!(events, [Event::FilesSupported]);
    }

    #[test]
    fn a_remote_file_offer_queues_a_paste_and_each_list_gets_a_newer_id() {
        let (mut clipboard, mut backend) = Clipboard::new();
        let id = ClipboardFormatId::new(0xC123);
        backend.on_process_negotiated_capabilities(backend.client_capabilities());
        backend
            .on_remote_copy(&[ClipboardFormat::new(id).with_name(ClipboardFormatName::FILE_LIST)]);
        backend.on_remote_file_list(&[FileDescriptor::new("a.txt")], None);
        backend.on_remote_file_list(&[FileDescriptor::new("b.txt")], Some(4));
        let events: Vec<Event> = clipboard.events.try_iter().collect();
        assert_eq!(events.len(), 4);
        assert_eq!(events[0], Event::FilesSupported);
        assert_eq!(events[1], Event::RemoteFileFormat(id));
        let last = Event::RemoteFileList(vec![FileDescriptor::new("b.txt")], Some(4));
        assert_eq!(events[3], last);
        let mut emitted = Vec::new();
        for event in events.into_iter().skip(2) {
            assert!(clipboard.handle(event, |e| emitted.push(e)).is_none());
        }
        let ids: Vec<u64> = emitted
            .iter()
            .map(|event| {
                let ServerEvent::RemoteFiles { list_id, files } = event else {
                    panic!("{event:?}");
                };
                assert_eq!(files.len(), 1);
                *list_id
            })
            .collect();
        assert!(ids[1] > ids[0]);
        assert_eq!(clipboard.lock, Some(4));
    }

    #[test]
    fn a_new_remote_file_list_ends_a_running_fetch_and_removes_its_partial_file() {
        let dest = tempfile::tempdir().unwrap();
        let (mut clipboard, _backend) = Clipboard::new();
        let mut events = Vec::new();
        let big = FileDescriptor::new("a.txt").with_file_size(3 << 20);
        clipboard.on_file_list(&[big], Some(7), |e| events.push(e));
        clipboard.fetch("t".into(), 1, &[0], dest.path(), |e| events.push(e));
        let request = clipboard.fetches[0].fetch.next_requests().remove(0);
        assert_eq!(request.index, 0);
        let response = FileContentsResponse::new_data_response(request.stream_id, vec![1; 10]);
        clipboard.on_file_contents(&response, |e| events.push(e));
        assert_eq!(fs::read_dir(dest.path()).unwrap().count(), 1);
        clipboard.on_file_list(&[FileDescriptor::new("b.txt")], None, |e| events.push(e));
        clipboard.fetch("late".into(), 1, &[0], dest.path(), |e| events.push(e));
        let [first, progress, replaced, second, late] = events.as_slice() else {
            panic!("{events:?}");
        };
        assert!(matches!(first, ServerEvent::RemoteFiles { list_id: 1, .. }));
        let expected = ServerEvent::TransferProgress {
            transfer_id: "t".into(),
            transferred: 10,
            total: 3 << 20,
        };
        assert_eq!(*progress, expected);
        assert_eq!(
            *replaced,
            transfer_ended("t".into(), Some(REPLACED.to_owned()))
        );
        assert!(matches!(
            second,
            ServerEvent::RemoteFiles { list_id: 2, .. }
        ));
        assert_eq!(*late, transfer_ended("late".into(), Some(GONE.to_owned())));
        assert_eq!(fs::read_dir(dest.path()).unwrap().count(), 0);
        assert!(clipboard.fetches.is_empty());
    }

    #[test]
    fn a_cancelled_fetch_ends_with_an_error_and_only_once() {
        let dest = tempfile::tempdir().unwrap();
        let (mut clipboard, _backend) = Clipboard::new();
        let mut events = Vec::new();
        let file = FileDescriptor::new("a.txt").with_file_size(5);
        clipboard.on_file_list(&[file], None, |e| events.push(e));
        clipboard.fetch("t".into(), 1, &[0], dest.path(), |e| events.push(e));
        clipboard.cancel("t", |e| events.push(e));
        clipboard.cancel("t", |e| events.push(e));
        clipboard.end_fetches(SESSION_ENDED, |e| events.push(e));
        let cancelled = transfer_ended("t".into(), Some(DesktopError::Cancelled.to_string()));
        assert_eq!(events[1..], [cancelled]);
    }

    #[test]
    fn a_file_offer_without_the_capability_queues_no_file_paste() {
        let (clipboard, mut backend) = Clipboard::new();
        backend.on_remote_copy(&[
            ClipboardFormat::new(TEXT),
            ClipboardFormat::new(ClipboardFormatId::new(0xC123))
                .with_name(ClipboardFormatName::FILE_LIST),
        ]);
        let events: Vec<Event> = clipboard.events.try_iter().collect();
        assert_eq!(events, [Event::RemoteCopied]);
    }

    #[test]
    fn remote_text_over_the_cap_is_reported_instead_of_forwarded() {
        let (clipboard, mut backend) = Clipboard::new();
        let fits = "a".repeat(crate::MAX_CLIPBOARD_BYTES);
        backend.on_format_data_response(OwnedFormatDataResponse::new_unicode_string(&fits));
        let over = format!("{fits}\n");
        backend.on_format_data_response(OwnedFormatDataResponse::new_unicode_string(&over));
        let wide = "é".repeat(crate::MAX_CLIPBOARD_BYTES / 2 + 1);
        backend.on_format_data_response(OwnedFormatDataResponse::new_unicode_string(&wide));
        let events: Vec<Event> = clipboard.events.try_iter().collect();
        assert_eq!(events.len(), 3);
        assert_eq!(events[0], Event::Remote(ServerEvent::Clipboard(fits)));
        let Event::Remote(ServerEvent::ClipboardTooLarge { bytes }) = &events[1] else {
            panic!("{:?}", events[1]);
        };
        assert!(*bytes > crate::MAX_CLIPBOARD_BYTES);
        let bytes = crate::MAX_CLIPBOARD_BYTES + 2;
        let wide_event = Event::Remote(ServerEvent::ClipboardTooLarge { bytes });
        assert_eq!(events[2], wide_event);
    }

    #[test]
    fn local_text_is_offered_and_answered_as_unicode_text_only() {
        let (mut clipboard, _backend) = Clipboard::new();
        assert!(clipboard.formats().is_empty());
        assert!(clipboard.answer(TEXT).is_error());
        clipboard.local = Some("hi\nyou".to_owned());
        assert_eq!(clipboard.formats(), [ClipboardFormat::new(TEXT)]);
        assert!(clipboard.answer(ClipboardFormatId::CF_TEXT).is_error());
        let answer = clipboard.answer(TEXT);
        assert_eq!(answer.to_unicode_string().unwrap(), "hi\r\nyou");
    }
}
