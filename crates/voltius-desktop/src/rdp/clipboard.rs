use super::files::remote_files;
use super::protocol;
use crate::{clipboard_too_large, DesktopError, ServerEvent};
use ironrdp_cliprdr::backend::CliprdrBackend;
use ironrdp_cliprdr::pdu::{
    ClipboardFormat, ClipboardFormatId, ClipboardFormatName, ClipboardGeneralCapabilityFlags,
    FileContentsRequest, FileContentsResponse, FileDescriptor, FormatDataRequest,
    FormatDataResponse, LockDataId, OwnedFormatDataResponse,
};
use ironrdp_cliprdr::Client;
use ironrdp_cliprdr::{CliprdrClient, CliprdrSvcMessages};
use ironrdp_session::ActiveStage;
use std::sync::mpsc::{channel, Receiver, Sender};

const TEXT: ClipboardFormatId = ClipboardFormatId::CF_UNICODETEXT;

#[derive(Debug, PartialEq, Eq)]
enum Event {
    FormatsWanted,
    RemoteCopied,
    TextWanted(ClipboardFormatId),
    FilesSupported,
    RemoteFileFormat(ClipboardFormatId),
    RemoteFileList(Vec<FileDescriptor>),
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

    fn on_file_contents_response(&mut self, _: FileContentsResponse<'_>) {}

    fn on_remote_file_list(&mut self, files: &[FileDescriptor], _: Option<u32>) {
        self.send(Event::RemoteFileList(files.to_vec()));
    }

    fn on_lock(&mut self, _: LockDataId) {}

    fn on_unlock(&mut self, _: LockDataId) {}
}

pub(super) struct Clipboard {
    events: Receiver<Event>,
    local: Option<String>,
    list_id: u64,
}

impl Clipboard {
    pub(super) fn new() -> (Self, Backend) {
        let (sender, events) = channel();
        (
            Self {
                events,
                local: None,
                list_id: 0,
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
            match event {
                Event::Remote(event) => {
                    emit(event);
                    continue;
                }
                Event::FilesSupported => {
                    emit(ServerEvent::FileCopySupported);
                    continue;
                }
                Event::RemoteFileList(list) => {
                    emit(self.remote_files_event(&list));
                    continue;
                }
                _ => {}
            }
            let Some(cliprdr) = stage.get_svc_processor_mut::<CliprdrClient>() else {
                return Ok(());
            };
            let messages = match event {
                Event::FormatsWanted => cliprdr.initiate_copy(&self.formats()),
                Event::RemoteCopied => cliprdr.initiate_paste(TEXT),
                Event::TextWanted(format) => cliprdr.submit_format_data(self.answer(format)),
                Event::RemoteFileFormat(format) => cliprdr.initiate_paste(format),
                Event::Remote(_) | Event::FilesSupported | Event::RemoteFileList(_) => continue,
            }
            .map_err(protocol)?;
            send(stage, messages, out)?;
        }
        Ok(())
    }

    fn remote_files_event(&mut self, list: &[FileDescriptor]) -> ServerEvent {
        self.list_id += 1;
        ServerEvent::RemoteFiles {
            list_id: self.list_id,
            files: remote_files(list),
        }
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
        let ids: Vec<u64> = events[2..]
            .iter()
            .map(|event| {
                let Event::RemoteFileList(list) = event else {
                    panic!("{event:?}");
                };
                let ServerEvent::RemoteFiles { list_id, files } =
                    clipboard.remote_files_event(list)
                else {
                    unreachable!();
                };
                assert_eq!(files.len(), 1);
                list_id
            })
            .collect();
        assert!(ids[1] > ids[0]);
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
