use super::files::{remote_files, Fetch, Offer, Step};
use super::protocol;
use crate::{
    clipboard_too_large, transfer_ended, DesktopError, Input, RemoteFile, ServerEvent,
    TransferError,
};
use ironrdp_cliprdr::backend::CliprdrBackend;
use ironrdp_cliprdr::pdu::{
    ClipboardFormat, ClipboardFormatId, ClipboardFormatName, ClipboardGeneralCapabilityFlags,
    FileContentsFlags, FileContentsRequest, FileContentsResponse, FileDescriptor,
    FormatDataRequest, FormatDataResponse, LockDataId, OwnedFileContentsResponse,
    OwnedFormatDataResponse,
};
use ironrdp_cliprdr::Client;
use ironrdp_cliprdr::{CliprdrClient, CliprdrSvcMessages};
use ironrdp_core::IntoOwned;
use ironrdp_pdu::PduResult;
use ironrdp_session::ActiveStage;
use std::collections::VecDeque;
use std::io;
use std::mem;
use std::path::{Path, PathBuf};
use std::sync::mpsc::{channel, Receiver, Sender};
use std::sync::Arc;
use std::time::{Duration, Instant};
use tokio::sync::mpsc::{unbounded_channel, UnboundedReceiver, UnboundedSender};

const TEXT: ClipboardFormatId = ClipboardFormatId::CF_UNICODETEXT;
const PROGRESS_EVERY: Duration = Duration::from_millis(100);
const MOST_READS: usize = 8;

#[derive(Debug, PartialEq, Eq)]
enum Event {
    FormatsWanted,
    RemoteCopied,
    RemoteOwned,
    TextWanted(ClipboardFormatId),
    FilesSupported,
    FormatListAnswered(bool),
    RemoteFileFormat(ClipboardFormatId),
    RemoteFileList(Vec<FileDescriptor>, Option<u32>),
    FileContents(OwnedFileContentsResponse),
    ContentsWanted(FileContentsRequest),
    Lock(u32),
    Unlock(u32),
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

    fn on_format_list_response(&mut self, ok: bool) {
        self.send(Event::FormatListAnswered(ok));
    }

    fn on_process_negotiated_capabilities(&mut self, flags: ClipboardGeneralCapabilityFlags) {
        if flags.contains(ClipboardGeneralCapabilityFlags::STREAM_FILECLIP_ENABLED) {
            self.files_supported = true;
            self.send(Event::FilesSupported);
        }
    }

    fn on_remote_copy(&mut self, formats: &[ClipboardFormat]) {
        self.send(Event::RemoteOwned);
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

    fn on_file_contents_request(&mut self, request: FileContentsRequest) {
        self.send(Event::ContentsWanted(request));
    }

    fn on_file_contents_response(&mut self, response: FileContentsResponse<'_>) {
        self.send(Event::FileContents(response.into_owned()));
    }

    fn on_remote_file_list(&mut self, files: &[FileDescriptor], lock: Option<u32>) {
        self.send(Event::RemoteFileList(files.to_vec(), lock));
    }

    fn on_lock(&mut self, id: LockDataId) {
        self.send(Event::Lock(id.0));
    }

    fn on_unlock(&mut self, id: LockDataId) {
        self.send(Event::Unlock(id.0));
    }
}

#[derive(Default)]
struct Throttle(Option<Instant>);

impl Throttle {
    fn progress(
        &mut self,
        transfer_id: &str,
        transferred: u64,
        total: u64,
        mut emit: impl FnMut(ServerEvent),
    ) {
        if self.0.is_some_and(|at| at.elapsed() < PROGRESS_EVERY) {
            return;
        }
        self.0 = Some(Instant::now());
        emit(ServerEvent::TransferProgress {
            transfer_id: transfer_id.to_owned(),
            transferred,
            total,
        });
    }
}

struct Active {
    fetch: Fetch,
    throttle: Throttle,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Serving {
    Running,
    Done,
    Stopped,
}

struct Offered {
    serial: u64,
    transfer_id: String,
    offer: Arc<Offer>,
    paste_at: Option<(u16, u16)>,
    locks: Vec<u32>,
    state: Serving,
    reached: Vec<u64>,
    transferred: u64,
    total: u64,
    remaining: usize,
    throttle: Throttle,
}

impl Offered {
    fn new(serial: u64, transfer_id: String, offer: Offer, paste_at: Option<(u16, u16)>) -> Self {
        let sizes: Vec<u64> = (0..offer.count() as u32)
            .filter_map(|index| offer.size(index))
            .collect();
        Self {
            serial,
            transfer_id,
            reached: vec![0; offer.count()],
            offer: Arc::new(offer),
            paste_at,
            locks: Vec::new(),
            state: Serving::Running,
            transferred: 0,
            total: sizes.iter().sum(),
            remaining: sizes.iter().filter(|size| **size > 0).count(),
            throttle: Throttle::default(),
        }
    }

    fn reach(&mut self, index: u32, end: u64) -> Step {
        let size = self.offer.size(index).unwrap_or(0);
        let reached = &mut self.reached[index as usize];
        let end = end.min(size);
        if end > *reached {
            self.transferred += end - *reached;
            if end == size {
                self.remaining -= 1;
            }
            *reached = end;
        }
        match self.remaining {
            0 => Step::Done,
            _ => Step::Progress(self.transferred, self.total),
        }
    }

    fn settle(&mut self, error: Option<TransferError>, mut emit: impl FnMut(ServerEvent)) {
        if self.state != Serving::Running {
            return;
        }
        self.state = match error {
            Some(_) => {
                self.offer.stop();
                Serving::Stopped
            }
            None => Serving::Done,
        };
        emit(transfer_ended(self.transfer_id.clone(), error));
    }
}

pub(super) struct Read {
    serial: u64,
    offer: Arc<Offer>,
    stream_id: u32,
    index: u32,
    position: u64,
    wanted: u64,
}

impl Read {
    fn run(self) -> Work {
        let len = u32::try_from(self.wanted).unwrap_or(u32::MAX);
        let result = self.offer.read(self.index, self.position, len);
        Work::Read(self, result)
    }
}

enum Answer {
    Now(OwnedFileContentsResponse),
    Read(Read),
}

pub(super) enum Work {
    Built {
        transfer_id: String,
        paste_at: Option<(u16, u16)>,
        built: io::Result<Offer>,
    },
    Read(Read, io::Result<Vec<u8>>),
}

pub(super) struct Clipboard {
    events: Receiver<Event>,
    local: Option<String>,
    list_id: u64,
    files: Vec<RemoteFile>,
    lock: Option<u32>,
    fetches: Vec<Active>,
    files_supported: bool,
    building: Vec<String>,
    offers: Vec<Offered>,
    current: Option<u64>,
    serial: u64,
    answers: VecDeque<Option<u64>>,
    paste: Vec<Input>,
    reading: usize,
    queued_reads: VecDeque<Read>,
    work: UnboundedSender<Work>,
    done: UnboundedReceiver<Work>,
}

impl Clipboard {
    pub(super) fn new() -> (Self, Backend) {
        let (sender, events) = channel();
        let (work, done) = unbounded_channel();
        (
            Self {
                events,
                local: None,
                list_id: 0,
                files: Vec::new(),
                lock: None,
                fetches: Vec::new(),
                files_supported: false,
                building: Vec::new(),
                offers: Vec::new(),
                current: None,
                serial: 0,
                answers: VecDeque::new(),
                paste: Vec::new(),
                reading: 0,
                queued_reads: VecDeque::new(),
                work,
                done,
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
        emit: impl FnMut(ServerEvent),
        out: &mut Vec<u8>,
    ) -> Result<(), DesktopError> {
        self.local = Some(text);
        let Some(cliprdr) = stage.get_svc_processor_mut::<CliprdrClient>() else {
            return Ok(());
        };
        if !cliprdr.is_ready() {
            return Ok(());
        }
        let messages = self
            .announce_text(cliprdr, TransferError::LocalCopy, emit)
            .map_err(protocol)?;
        send(stage, messages, out)
    }

    fn announce_text(
        &mut self,
        cliprdr: &mut CliprdrClient,
        reason: TransferError,
        emit: impl FnMut(ServerEvent),
    ) -> PduResult<CliprdrSvcMessages<Client>> {
        self.retire(reason, emit);
        let messages = cliprdr.initiate_copy(&self.formats())?;
        self.answers.push_back(None);
        Ok(messages)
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
                Event::FormatsWanted => {
                    self.announce_text(cliprdr, TransferError::Replaced, &mut emit)
                }
                Event::RemoteCopied => cliprdr.initiate_paste(TEXT),
                Event::TextWanted(format) => cliprdr.submit_format_data(self.answer(format)),
                Event::RemoteFileFormat(format) => cliprdr.initiate_paste(format),
                Event::ContentsWanted(request) => match self.contents(&request) {
                    Answer::Now(response) => cliprdr.submit_file_contents(response),
                    Answer::Read(read) => {
                        if let Some(read) = self.admit(read) {
                            self.spawn(move || read.run());
                        }
                        continue;
                    }
                },
                _ => continue,
            }
            .map_err(protocol)?;
            send(stage, messages, out)?;
        }
        self.pump(stage, &mut emit, out)
    }

    pub(super) fn tick(
        &mut self,
        stage: &mut ActiveStage,
        out: &mut Vec<u8>,
    ) -> Result<(), DesktopError> {
        if let Some(cliprdr) = stage.get_svc_processor_mut::<CliprdrClient>() {
            let messages = cliprdr.drive_timeouts().map_err(protocol)?;
            send(stage, messages, out)?;
        }
        Ok(())
    }

    fn handle(&mut self, event: Event, mut emit: impl FnMut(ServerEvent)) -> Option<Event> {
        match event {
            Event::Remote(event) => emit(event),
            Event::FilesSupported => {
                self.files_supported = true;
                emit(ServerEvent::FileCopySupported);
            }
            Event::RemoteFileList(list, lock) => self.on_file_list(&list, lock, emit),
            Event::FileContents(response) => self.on_file_contents(&response, emit),
            Event::RemoteOwned => self.retire(TransferError::RemoteCopy, emit),
            Event::FormatListAnswered(ok) => self.on_answer(ok, emit),
            Event::Lock(id) => self.on_lock(id, emit),
            Event::Unlock(id) => self.on_unlock(id, emit),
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
        self.end_fetches(TransferError::RemoteChanged, &mut emit);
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
            false => Err(TransferError::Gone),
        };
        match started {
            Ok(fetch) => self.fetches.push(Active {
                fetch,
                throttle: Throttle::default(),
            }),
            Err(e) => emit(transfer_ended(transfer_id, Some(e))),
        }
    }

    pub(super) fn offer(
        &mut self,
        transfer_id: String,
        paths: Vec<PathBuf>,
        paste_at: Option<(u16, u16)>,
        mut emit: impl FnMut(ServerEvent),
    ) {
        if !self.files_supported {
            emit(transfer_ended(transfer_id, Some(TransferError::NoFileCopy)));
            return;
        }
        for earlier in self.building.drain(..) {
            emit(transfer_ended(earlier, Some(TransferError::NewerOffer)));
        }
        self.building.push(transfer_id.clone());
        self.spawn(move || Work::Built {
            transfer_id,
            paste_at,
            built: Offer::build(&paths),
        });
    }

    fn admit(&mut self, read: Read) -> Option<Read> {
        if self.reading >= MOST_READS {
            self.queued_reads.push_back(read);
            return None;
        }
        self.reading += 1;
        Some(read)
    }

    fn release(&mut self) -> Option<Read> {
        self.reading = self.reading.saturating_sub(1);
        let next = self.queued_reads.pop_front()?;
        self.admit(next)
    }

    fn spawn(&self, job: impl FnOnce() -> Work + Send + 'static) {
        let work = self.work.clone();
        tokio::task::spawn_blocking(move || {
            let _ = work.send(job());
        });
    }

    pub(super) async fn work(&mut self) -> Work {
        match self.done.recv().await {
            Some(work) => work,
            None => std::future::pending().await,
        }
    }

    pub(super) fn finish(
        &mut self,
        stage: &mut ActiveStage,
        work: Work,
        mut emit: impl FnMut(ServerEvent),
        out: &mut Vec<u8>,
    ) -> Result<(), DesktopError> {
        let messages = match work {
            Work::Built {
                transfer_id,
                paste_at,
                built,
            } => {
                let Some(at) = self.building.iter().position(|id| *id == transfer_id) else {
                    return Ok(());
                };
                self.building.remove(at);
                let offer = match built {
                    Ok(offer) => offer,
                    Err(e) => {
                        let error = TransferError::Unreadable(e.to_string());
                        emit(transfer_ended(transfer_id, Some(error)));
                        return Ok(());
                    }
                };
                let descriptors = self.install(transfer_id, offer, paste_at, &mut emit);
                let cliprdr = stage.get_svc_processor_mut::<CliprdrClient>();
                match cliprdr.map(|cliprdr| cliprdr.initiate_file_copy(descriptors)) {
                    Some(Ok(messages)) => messages,
                    _ => {
                        self.answers.pop_back();
                        if let Some(serial) = self.current {
                            self.drop_offer(serial, TransferError::NotAccepted, emit);
                        }
                        return Ok(());
                    }
                }
            }
            Work::Read(read, result) => {
                if let Some(next) = self.release() {
                    self.spawn(move || next.run());
                }
                let response = self.served(read, result, emit);
                let cliprdr = stage.get_svc_processor_mut::<CliprdrClient>();
                match cliprdr.map(|cliprdr| cliprdr.submit_file_contents(response)) {
                    Some(Ok(messages)) => messages,
                    _ => return Ok(()),
                }
            }
        };
        send(stage, messages, out)
    }

    fn install(
        &mut self,
        transfer_id: String,
        offer: Offer,
        paste_at: Option<(u16, u16)>,
        mut emit: impl FnMut(ServerEvent),
    ) -> Vec<FileDescriptor> {
        self.retire(TransferError::NewerOffer, &mut emit);
        if !offer.skipped().is_empty() {
            emit(ServerEvent::OfferSkipped {
                transfer_id: transfer_id.clone(),
                paths: offer.skipped().to_vec(),
            });
        }
        self.serial += 1;
        let descriptors = offer.descriptors();
        let offered = Offered::new(self.serial, transfer_id, offer, paste_at);
        self.offers.push(offered);
        self.current = Some(self.serial);
        self.answers.push_back(Some(self.serial));
        descriptors
    }

    fn offered(&mut self, serial: u64) -> Option<&mut Offered> {
        self.offers.iter_mut().find(|o| o.serial == serial)
    }

    fn retire(&mut self, reason: TransferError, emit: impl FnMut(ServerEvent)) {
        let Some(serial) = self.current.take() else {
            return;
        };
        if self.offered(serial).is_some_and(|o| o.locks.is_empty()) {
            self.drop_offer(serial, reason, emit);
        }
    }

    fn drop_offer(&mut self, serial: u64, error: TransferError, emit: impl FnMut(ServerEvent)) {
        if self.current == Some(serial) {
            self.current = None;
        }
        let Some(at) = self.offers.iter().position(|o| o.serial == serial) else {
            return;
        };
        self.offers.remove(at).settle(Some(error), emit);
    }

    fn on_answer(&mut self, ok: bool, emit: impl FnMut(ServerEvent)) {
        let Some(Some(serial)) = self.answers.pop_front() else {
            return;
        };
        if !ok {
            self.drop_offer(serial, TransferError::NotAccepted, emit);
            return;
        }
        if self.current != Some(serial) {
            return;
        }
        let serving = self.offered(serial);
        let Some(offered) = serving.filter(|offered| offered.state == Serving::Running) else {
            return;
        };
        let paste = offered.paste_at.take();
        if offered.remaining == 0 {
            offered.settle(None, emit);
        }
        if let Some((x, y)) = paste {
            self.paste.extend(click_and_paste(x, y));
        }
    }

    pub(super) fn take_paste(&mut self) -> Vec<Input> {
        mem::take(&mut self.paste)
    }

    fn on_lock(&mut self, id: u32, mut emit: impl FnMut(ServerEvent)) {
        for offered in &mut self.offers {
            offered.locks.retain(|lock| *lock != id);
        }
        let idle: Vec<u64> = self
            .offers
            .iter()
            .filter(|o| o.locks.is_empty() && self.current != Some(o.serial))
            .map(|o| o.serial)
            .collect();
        for serial in idle {
            self.drop_offer(serial, TransferError::Replaced, &mut emit);
        }
        let Some(serial) = self.current else {
            return;
        };
        if let Some(offered) = self.offered(serial) {
            offered.locks.push(id);
        }
    }

    fn on_unlock(&mut self, id: u32, emit: impl FnMut(ServerEvent)) {
        let Some(offered) = self.offers.iter_mut().find(|o| o.locks.contains(&id)) else {
            return;
        };
        offered.locks.retain(|lock| *lock != id);
        let serial = offered.serial;
        if offered.locks.is_empty() && self.current != Some(serial) {
            self.drop_offer(serial, TransferError::Replaced, emit);
        }
    }

    fn contents(&self, request: &FileContentsRequest) -> Answer {
        let stream_id = request.stream_id;
        let refused = Answer::Now(FileContentsResponse::new_error(stream_id));
        let serving = match request.data_id {
            Some(id) => self.offers.iter().find(|o| o.locks.contains(&id)),
            None => self.offers.iter().find(|o| Some(o.serial) == self.current),
        };
        let serving = serving.filter(|offered| offered.state != Serving::Stopped);
        let (Some(offered), Ok(index)) = (serving, u32::try_from(request.index)) else {
            return refused;
        };
        if request.flags.contains(FileContentsFlags::SIZE) {
            let Some(size) = offered.offer.size(index) else {
                return refused;
            };
            return Answer::Now(FileContentsResponse::new_size_response(stream_id, size));
        }
        let len = request.requested_size;
        let Some(wanted) = offered.offer.span(index, request.position, len) else {
            return refused;
        };
        Answer::Read(Read {
            serial: offered.serial,
            offer: Arc::clone(&offered.offer),
            stream_id,
            index,
            position: request.position,
            wanted,
        })
    }

    fn served(
        &mut self,
        read: Read,
        result: io::Result<Vec<u8>>,
        mut emit: impl FnMut(ServerEvent),
    ) -> OwnedFileContentsResponse {
        let refused = FileContentsResponse::new_error(read.stream_id);
        let serving = self.offered(read.serial);
        let Some(offered) = serving.filter(|offered| offered.state != Serving::Stopped) else {
            return refused;
        };
        let data = match result {
            Ok(data) => data,
            Err(e) => {
                offered.settle(Some(TransferError::Unreadable(e.to_string())), emit);
                return refused;
            }
        };
        let got = data.len() as u64;
        let end = match got < read.wanted {
            true => u64::MAX,
            false => read.position + got,
        };
        let step = offered.reach(read.index, end);
        if offered.state == Serving::Running {
            match step {
                Step::Progress(transferred, total) => {
                    let id = &offered.transfer_id;
                    offered.throttle.progress(id, transferred, total, &mut emit);
                }
                Step::Done => offered.settle(None, &mut emit),
            }
        }
        FileContentsResponse::new_data_response(read.stream_id, data)
    }

    pub(super) fn cancel(&mut self, transfer_id: &str, mut emit: impl FnMut(ServerEvent)) {
        if let Some(at) = self.position(|fetch| fetch.transfer_id == transfer_id) {
            self.end(at, cancelled(), &mut emit);
        }
        if let Some(at) = self.building.iter().position(|id| id == transfer_id) {
            emit(transfer_ended(self.building.remove(at), cancelled()));
        }
        for offered in &mut self.offers {
            if offered.transfer_id == transfer_id {
                offered.settle(cancelled(), &mut emit);
            }
        }
    }

    pub(super) fn end_fetches(&mut self, reason: TransferError, mut emit: impl FnMut(ServerEvent)) {
        while !self.fetches.is_empty() {
            self.end(0, Some(reason.clone()), &mut emit);
        }
    }

    pub(super) fn end_transfers(
        &mut self,
        reason: TransferError,
        mut emit: impl FnMut(ServerEvent),
    ) {
        self.end_fetches(reason.clone(), &mut emit);
        for transfer_id in self.building.drain(..) {
            emit(transfer_ended(transfer_id, Some(reason.clone())));
        }
        for offered in &mut self.offers {
            offered.settle(Some(reason.clone()), &mut emit);
        }
    }

    fn position(&self, test: impl Fn(&Fetch) -> bool) -> Option<usize> {
        self.fetches.iter().position(|active| test(&active.fetch))
    }

    fn end(&mut self, at: usize, error: Option<TransferError>, mut emit: impl FnMut(ServerEvent)) {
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
        emit: impl FnMut(ServerEvent),
    ) {
        let Some(at) = self.position(|fetch| fetch.owns(response.stream_id())) else {
            return;
        };
        let active = &mut self.fetches[at];
        match active.fetch.on_response(response) {
            Ok(Step::Progress(transferred, total)) => {
                let id = &active.fetch.transfer_id;
                active.throttle.progress(id, transferred, total, emit);
            }
            Ok(Step::Done) => {}
            Err(e) => self.end(at, Some(e), emit),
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
                self.end(at, Some(TransferError::Refused), &mut emit);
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

fn cancelled() -> Option<TransferError> {
    Some(TransferError::Cancelled)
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

fn click_and_paste(x: u16, y: u16) -> [Input; 7] {
    let pointer = |buttons| Input::Pointer { x, y, buttons };
    let key = |code: &str, key: &str, down| Input::Key {
        code: code.to_owned(),
        key: key.to_owned(),
        down,
    };
    [
        pointer(0),
        pointer(1),
        pointer(0),
        key("ControlLeft", "Control", true),
        key("KeyV", "v", true),
        key("KeyV", "v", false),
        key("ControlLeft", "Control", false),
    ]
}

#[cfg(test)]
mod tests {
    use super::super::files::tree_with_a_name_too_long;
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
                Event::RemoteOwned,
                Event::RemoteOwned,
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
        assert_eq!(events.len(), 5);
        assert_eq!(events[0], Event::FilesSupported);
        assert_eq!(events[1], Event::RemoteOwned);
        assert_eq!(events[2], Event::RemoteFileFormat(id));
        let last = Event::RemoteFileList(vec![FileDescriptor::new("b.txt")], Some(4));
        assert_eq!(events[4], last);
        let mut emitted = Vec::new();
        for event in events.into_iter().skip(3) {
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
            transfer_ended("t".into(), Some(TransferError::RemoteChanged))
        );
        assert!(matches!(
            second,
            ServerEvent::RemoteFiles { list_id: 2, .. }
        ));
        assert_eq!(
            *late,
            transfer_ended("late".into(), Some(TransferError::Gone))
        );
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
        clipboard.end_fetches(TransferError::SessionEnded, |e| events.push(e));
        assert_eq!(events[1..], [transfer_ended("t".into(), cancelled())]);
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
        assert_eq!(events, [Event::RemoteOwned, Event::RemoteCopied]);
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

    fn supported() -> Clipboard {
        let (mut clipboard, _backend) = Clipboard::new();
        clipboard.files_supported = true;
        clipboard
    }

    fn offer_of(dir: &Path, files: &[(&str, &str)]) -> Offer {
        let paths: Vec<PathBuf> = files
            .iter()
            .map(|(name, data)| {
                let path = dir.join(name);
                fs::write(&path, data).unwrap();
                path
            })
            .collect();
        Offer::build(&paths).unwrap()
    }

    fn range(stream_id: u32, index: i32, position: u64, len: u32) -> FileContentsRequest {
        FileContentsRequest {
            stream_id,
            index,
            flags: FileContentsFlags::RANGE,
            position,
            requested_size: len,
            data_id: None,
        }
    }

    fn locked(request: FileContentsRequest, id: u32) -> FileContentsRequest {
        FileContentsRequest {
            data_id: Some(id),
            ..request
        }
    }

    fn sized(request: FileContentsRequest) -> FileContentsRequest {
        FileContentsRequest {
            flags: FileContentsFlags::SIZE,
            ..request
        }
    }

    fn refused(answer: Answer) -> bool {
        matches!(answer, Answer::Now(response) if response.is_error())
    }

    fn read_of(answer: Answer) -> Read {
        let Answer::Read(read) = answer else {
            panic!("answered without reading");
        };
        read
    }

    fn serve(
        clipboard: &mut Clipboard,
        answer: Answer,
        events: &mut Vec<ServerEvent>,
    ) -> OwnedFileContentsResponse {
        let Work::Read(read, result) = read_of(answer).run() else {
            panic!("not a read");
        };
        clipboard.served(read, result, |e| events.push(e))
    }

    #[test]
    fn requests_outside_the_offer_get_an_error_response() {
        let dir = tempfile::tempdir().unwrap();
        let mut clipboard = supported();
        assert!(refused(clipboard.contents(&range(1, 0, 0, 4))));
        let folder = dir.path().join("d");
        fs::create_dir(&folder).unwrap();
        fs::write(folder.join("x.txt"), "abc").unwrap();
        let offer = Offer::build(&[folder]).unwrap();
        clipboard.install("t".into(), offer, None, |_| {});
        let Answer::Now(size) = clipboard.contents(&sized(range(2, 1, 0, 8))) else {
            panic!("a size request needs no read");
        };
        assert_eq!(size.data_as_size().unwrap(), 3);
        let outside = [
            range(3, 2, 0, 4),
            range(4, 0, 0, 4),
            range(5, 1, 4, 4),
            range(6, -1, 0, 4),
            locked(range(7, 1, 0, 4), 9),
            sized(range(8, 0, 0, 8)),
        ];
        for request in outside {
            assert!(refused(clipboard.contents(&request)), "{request:?}");
        }
        let read = read_of(clipboard.contents(&range(9, 1, 1, 100)));
        assert_eq!((read.index, read.position, read.wanted), (1, 1, 2));
    }

    #[test]
    fn a_replaced_offer_is_still_served_while_locked_and_dropped_after_unlock() {
        let dir = tempfile::tempdir().unwrap();
        let mut clipboard = supported();
        let mut events = Vec::new();
        let first = offer_of(dir.path(), &[("a.txt", "aaaa")]);
        clipboard.install("a".into(), first, None, |e| events.push(e));
        clipboard.on_answer(true, |e| events.push(e));
        clipboard.on_lock(7, |e| events.push(e));
        let second = offer_of(dir.path(), &[("b.txt", "bbb")]);
        clipboard.install("b".into(), second, None, |e| events.push(e));
        assert!(events.is_empty());
        let answer = clipboard.contents(&locked(range(1, 0, 0, 2), 7));
        let response = serve(&mut clipboard, answer, &mut events);
        assert_eq!(response.data(), b"aa");
        assert_eq!(read_of(clipboard.contents(&range(2, 0, 0, 10))).wanted, 3);
        clipboard.on_unlock(7, |e| events.push(e));
        let progress = ServerEvent::TransferProgress {
            transfer_id: "a".into(),
            transferred: 2,
            total: 4,
        };
        let dropped = transfer_ended("a".into(), Some(TransferError::Replaced));
        assert_eq!(events, [progress, dropped]);
        assert!(refused(clipboard.contents(&locked(range(3, 0, 0, 2), 7))));
        let third = offer_of(dir.path(), &[("c.txt", "c")]);
        clipboard.install("c".into(), third, None, |e| events.push(e));
        let replaced = transfer_ended("b".into(), Some(TransferError::NewerOffer));
        assert_eq!(events.last(), Some(&replaced));
        assert_eq!(read_of(clipboard.contents(&range(4, 0, 0, 10))).wanted, 1);
    }

    #[test]
    fn an_offer_reports_the_entries_it_left_out() {
        let dir = tempfile::tempdir().unwrap();
        let mut clipboard = supported();
        let mut events = Vec::new();
        let top = tree_with_a_name_too_long(dir.path());
        let offer = Offer::build(std::slice::from_ref(&top)).unwrap();
        clipboard.install("t".into(), offer, None, |e| events.push(e));
        let long = top.join("d".repeat(200)).join("e".repeat(100));
        let expected = ServerEvent::OfferSkipped {
            transfer_id: "t".into(),
            paths: vec![long.to_string_lossy().into_owned()],
        };
        assert_eq!(events, [expected]);
    }

    #[test]
    fn a_cancelled_offer_ends_once_and_is_no_longer_served() {
        let dir = tempfile::tempdir().unwrap();
        let mut clipboard = supported();
        let mut events = Vec::new();
        let offer = offer_of(dir.path(), &[("a.txt", "abc")]);
        clipboard.install("t".into(), offer, None, |e| events.push(e));
        clipboard.on_answer(true, |e| events.push(e));
        clipboard.on_lock(3, |e| events.push(e));
        clipboard.cancel("t", |e| events.push(e));
        clipboard.cancel("t", |e| events.push(e));
        assert_eq!(events, [transfer_ended("t".into(), cancelled())]);
        assert!(refused(clipboard.contents(&range(1, 0, 0, 3))));
        assert!(refused(clipboard.contents(&locked(range(2, 0, 0, 3), 3))));
    }

    #[tokio::test]
    async fn a_newer_offer_cancels_an_earlier_one_still_being_built() {
        let dir = tempfile::tempdir().unwrap();
        let mut clipboard = supported();
        let mut events = Vec::new();
        let path = dir.path().join("a.txt");
        fs::write(&path, "a").unwrap();
        clipboard.offer("a".into(), vec![path.clone()], None, |e| events.push(e));
        clipboard.offer("b".into(), vec![path], None, |e| events.push(e));
        let replaced = transfer_ended("a".into(), Some(TransferError::NewerOffer));
        assert_eq!(events, [replaced]);
        assert_eq!(clipboard.building, ["b"]);
    }

    #[test]
    fn reads_past_the_cap_wait_for_a_free_slot() {
        let dir = tempfile::tempdir().unwrap();
        let mut clipboard = supported();
        let offer = offer_of(dir.path(), &[("a.txt", "abc")]);
        clipboard.install("t".into(), offer, None, |_| {});
        for stream_id in 0..MOST_READS as u32 {
            let read = read_of(clipboard.contents(&range(stream_id, 0, 0, 3)));
            assert!(clipboard.admit(read).is_some());
        }
        let late = read_of(clipboard.contents(&range(99, 0, 0, 3)));
        assert!(clipboard.admit(late).is_none());
        assert_eq!(clipboard.release().map(|next| next.stream_id), Some(99));
        assert!(clipboard.release().is_none());
        assert_eq!(clipboard.reading, MOST_READS - 1);
    }

    #[test]
    fn a_reused_lock_id_moves_to_the_current_offer() {
        let dir = tempfile::tempdir().unwrap();
        let mut clipboard = supported();
        let mut events = Vec::new();
        let first = offer_of(dir.path(), &[("a.txt", "aaaa")]);
        clipboard.install("a".into(), first, None, |e| events.push(e));
        clipboard.on_answer(true, |e| events.push(e));
        clipboard.on_lock(7, |e| events.push(e));
        let second = offer_of(dir.path(), &[("b.txt", "bbb")]);
        clipboard.install("b".into(), second, None, |e| events.push(e));
        clipboard.on_answer(true, |e| events.push(e));
        clipboard.on_lock(7, |e| events.push(e));
        let dropped = transfer_ended("a".into(), Some(TransferError::Replaced));
        assert_eq!(events.last(), Some(&dropped));
        assert_eq!(
            read_of(clipboard.contents(&locked(range(1, 0, 0, 9), 7))).wanted,
            3
        );
    }

    #[test]
    fn paste_at_sends_click_then_ctrl_v_only_after_format_list_ok() {
        let dir = tempfile::tempdir().unwrap();
        let mut clipboard = supported();
        let mut events = Vec::new();
        let offer = offer_of(dir.path(), &[("a.txt", "a")]);
        clipboard.answers.push_back(None);
        clipboard.install("t".into(), offer, Some((10, 20)), |e| events.push(e));
        assert!(clipboard.take_paste().is_empty());
        clipboard.on_answer(true, |e| events.push(e));
        assert!(clipboard.take_paste().is_empty());
        clipboard.on_answer(true, |e| events.push(e));
        let pointer = |buttons| Input::Pointer {
            x: 10,
            y: 20,
            buttons,
        };
        let key = |code: &str, key: &str, down| Input::Key {
            code: code.into(),
            key: key.into(),
            down,
        };
        let expected = [
            pointer(0),
            pointer(1),
            pointer(0),
            key("ControlLeft", "Control", true),
            key("KeyV", "v", true),
            key("KeyV", "v", false),
            key("ControlLeft", "Control", false),
        ];
        assert_eq!(clipboard.take_paste(), expected);
        clipboard.on_answer(true, |e| events.push(e));
        assert!(clipboard.take_paste().is_empty());
        assert!(events.is_empty());
    }

    #[test]
    fn a_refused_format_list_sends_no_input() {
        let dir = tempfile::tempdir().unwrap();
        let mut clipboard = supported();
        let mut events = Vec::new();
        let offer = offer_of(dir.path(), &[("a.txt", "a")]);
        clipboard.install("t".into(), offer, Some((1, 2)), |e| events.push(e));
        clipboard.on_answer(false, |e| events.push(e));
        assert!(clipboard.take_paste().is_empty());
        let refusal = transfer_ended("t".into(), Some(TransferError::NotAccepted));
        assert_eq!(events, [refusal]);
        assert!(refused(clipboard.contents(&range(1, 0, 0, 1))));
        let (mut unsupported, _backend) = Clipboard::new();
        let paths = vec![dir.path().to_path_buf()];
        unsupported.offer("u".into(), paths, None, |e| events.push(e));
        let no_files = transfer_ended("u".into(), Some(TransferError::NoFileCopy));
        assert_eq!(events.last(), Some(&no_files));
        assert!(unsupported.building.is_empty());
    }

    #[test]
    fn a_vanished_file_ends_the_transfer_not_the_session() {
        let dir = tempfile::tempdir().unwrap();
        let mut clipboard = supported();
        let mut events = Vec::new();
        let offer = offer_of(dir.path(), &[("a.txt", "abc"), ("b.txt", "de")]);
        clipboard.install("t".into(), offer, None, |e| events.push(e));
        clipboard.on_answer(true, |e| events.push(e));
        fs::write(dir.path().join("b.txt"), "d").unwrap();
        let shrunk = clipboard.contents(&range(1, 1, 0, 2));
        assert_eq!(serve(&mut clipboard, shrunk, &mut events).data(), b"d");
        fs::remove_file(dir.path().join("a.txt")).unwrap();
        let vanished = clipboard.contents(&range(2, 0, 0, 3));
        assert!(serve(&mut clipboard, vanished, &mut events).is_error());
        let gone = fs::File::open(dir.path().join("a.txt")).unwrap_err();
        let unreadable = TransferError::Unreadable(format!("a.txt: {gone}"));
        let failed = transfer_ended("t".into(), Some(unreadable));
        assert!(matches!(events[0], ServerEvent::TransferProgress { .. }));
        assert_eq!(events[1..], [failed]);
        assert!(refused(clipboard.contents(&range(3, 1, 0, 1))));
        clipboard.local = Some("still here".to_owned());
        assert!(!clipboard.answer(TEXT).is_error());
    }

    #[test]
    fn the_backend_format_list_answer_drives_the_paste() {
        let dir = tempfile::tempdir().unwrap();
        let (mut clipboard, mut backend) = Clipboard::new();
        clipboard.files_supported = true;
        let offer = offer_of(dir.path(), &[("a.txt", "a")]);
        clipboard.install("t".into(), offer, Some((3, 4)), |_| {});
        backend.on_format_list_response(true);
        let events: Vec<Event> = clipboard.events.try_iter().collect();
        assert_eq!(events, [Event::FormatListAnswered(true)]);
        for event in events {
            assert!(clipboard.handle(event, |_| {}).is_none());
        }
        assert_eq!(clipboard.take_paste(), click_and_paste(3, 4));
    }

    #[test]
    fn a_retired_offer_says_what_replaced_it() {
        let dir = tempfile::tempdir().unwrap();
        let mut clipboard = supported();
        let mut events = Vec::new();
        let first = offer_of(dir.path(), &[("a.txt", "a")]);
        clipboard.install("a".into(), first, None, |e| events.push(e));
        clipboard.handle(Event::RemoteOwned, |e| events.push(e));
        let second = offer_of(dir.path(), &[("b.txt", "b")]);
        clipboard.install("b".into(), second, None, |e| events.push(e));
        let third = offer_of(dir.path(), &[("c.txt", "c")]);
        clipboard.install("c".into(), third, None, |e| events.push(e));
        clipboard.retire(TransferError::LocalCopy, |e| events.push(e));
        assert_eq!(
            events,
            [
                transfer_ended("a".into(), Some(TransferError::RemoteCopy)),
                transfer_ended("b".into(), Some(TransferError::NewerOffer)),
                transfer_ended("c".into(), Some(TransferError::LocalCopy)),
            ]
        );
    }

    #[test]
    fn a_read_queued_for_a_stopped_offer_never_opens_the_file() {
        let dir = tempfile::tempdir().unwrap();
        let mut clipboard = supported();
        let mut events = Vec::new();
        let offer = offer_of(dir.path(), &[("a.txt", "abc")]);
        clipboard.install("t".into(), offer, None, |e| events.push(e));
        let queued = read_of(clipboard.contents(&range(1, 0, 0, 3)));
        clipboard.cancel("t", |e| events.push(e));
        let Work::Read(read, result) = queued.run() else {
            panic!("not a read");
        };
        let refusal = result.as_ref().map(|_| ()).map_err(io::Error::kind);
        assert_eq!(refusal, Err(io::ErrorKind::Interrupted));
        assert!(clipboard
            .served(read, result, |e| events.push(e))
            .is_error());
        assert_eq!(events, [transfer_ended("t".into(), cancelled())]);
    }

    #[test]
    fn progress_is_sent_at_most_once_per_interval() {
        let mut throttle = Throttle::default();
        let mut events = Vec::new();
        throttle.progress("t", 1, 9, |e| events.push(e));
        throttle.progress("t", 2, 9, |e| events.push(e));
        assert_eq!(events.len(), 1);
        throttle.0 = Instant::now().checked_sub(PROGRESS_EVERY);
        throttle.progress("t", 3, 9, |e| events.push(e));
        let last = ServerEvent::TransferProgress {
            transfer_id: "t".into(),
            transferred: 3,
            total: 9,
        };
        assert_eq!(events.last(), Some(&last));
        assert_eq!(events.len(), 2);
    }

    #[test]
    fn a_session_that_ends_mid_fetch_ends_it_and_removes_the_partial_file() {
        let dest = tempfile::tempdir().unwrap();
        let (mut clipboard, _backend) = Clipboard::new();
        let mut events = Vec::new();
        let big = FileDescriptor::new("a.txt").with_file_size(3 << 20);
        clipboard.on_file_list(&[big], None, |e| events.push(e));
        clipboard.fetch("t".into(), 1, &[0], dest.path(), |e| events.push(e));
        let request = clipboard.fetches[0].fetch.next_requests().remove(0);
        let response = FileContentsResponse::new_data_response(request.stream_id, vec![1; 10]);
        clipboard.on_file_contents(&response, |e| events.push(e));
        assert_eq!(fs::read_dir(dest.path()).unwrap().count(), 1);
        clipboard.end_transfers(TransferError::SessionEnded, |e| events.push(e));
        let ended = transfer_ended("t".into(), Some(TransferError::SessionEnded));
        assert_eq!(events.last(), Some(&ended));
        assert_eq!(fs::read_dir(dest.path()).unwrap().count(), 0);
        assert!(clipboard.fetches.is_empty());
    }
}
