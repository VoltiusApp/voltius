mod error;
mod framebuffer;
mod keymap;
pub mod rdp;
mod rect;
mod screen;
#[cfg(test)]
mod testing;
pub mod vnc;

pub use error::{DesktopError, TransferError};
pub use framebuffer::{Framebuffer, Surface};
pub use rect::Rect;
pub use screen::{FrameSink, Screen};

use futures_util::future::BoxFuture;
use std::future::Future;
use std::path::PathBuf;
use std::time::Duration;
use tokio::io::{AsyncRead, AsyncWrite};
use tokio::sync::mpsc;

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Input {
    Key {
        code: String,
        key: String,
        down: bool,
    },
    Pointer {
        x: u16,
        y: u16,
        buttons: u8,
    },
    Wheel {
        dx: i16,
        dy: i16,
    },
    Locks {
        caps: bool,
        num: bool,
        scroll: bool,
    },
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Command {
    Input(Vec<Input>),
    Clipboard(String),
    /// `scale` is the viewer's display scaling in percent; servers that cannot use it ignore it.
    Resize {
        width: u16,
        height: u16,
        scale: u16,
    },
    FetchFiles {
        transfer_id: String,
        list_id: u64,
        indices: Vec<u32>,
        dest: PathBuf,
    },
    OfferFiles {
        transfer_id: String,
        paths: Vec<PathBuf>,
        paste_at: Option<(u16, u16)>,
    },
    CancelTransfer {
        transfer_id: String,
    },
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ServerEvent {
    Resized {
        width: u16,
        height: u16,
    },
    Cursor(CursorImage),
    CursorDefault,
    Clipboard(String),
    ClipboardTooLarge {
        bytes: usize,
    },
    Bell,
    ResizeSupported,
    ResizeRejected,
    FileCopySupported,
    RemoteFiles {
        list_id: u64,
        files: Vec<RemoteFile>,
    },
    TransferProgress {
        transfer_id: String,
        transferred: u64,
        total: u64,
    },
    TransferEnded {
        transfer_id: String,
        error: Option<TransferError>,
        paths: Vec<(u32, PathBuf)>,
    },
    OfferSkipped {
        transfer_id: String,
        paths: Vec<String>,
    },
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RemoteFile {
    pub index: u32,
    pub path: String,
    pub size: Option<u64>,
    pub is_dir: bool,
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct CursorImage {
    pub width: u16,
    pub height: u16,
    pub hot_x: u16,
    pub hot_y: u16,
    pub rgba: Vec<u8>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ConnectInfo {
    pub width: u16,
    pub height: u16,
    pub name: String,
    pub security: Security,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Security {
    None,
    VncPassword,
    VencryptX509,
    Ard,
    RdpTls,
    RdpNla,
}

pub trait Prompt: Send + Sync {
    fn password(&self) -> BoxFuture<'_, Result<String, DesktopError>>;
}

pub struct Secured {
    pub stream: Box<dyn AsyncStream>,
    pub certificate: Vec<u8>,
}

pub trait TlsUpgrade: Send + Sync {
    fn upgrade(&self, stream: Box<dyn AsyncStream>)
        -> BoxFuture<'_, Result<Secured, DesktopError>>;
}

pub trait Protocol: Sized + Send + 'static {
    type Surface: Surface;

    fn run(
        self,
        screen: Screen<Self::Surface>,
        commands: mpsc::Receiver<Command>,
    ) -> impl Future<Output = Result<(), DesktopError>> + Send;
}

pub const MAX_CLIPBOARD_BYTES: usize = 8 << 20;

fn clipboard_too_large(bytes: usize) -> Option<ServerEvent> {
    if bytes > MAX_CLIPBOARD_BYTES {
        Some(ServerEvent::ClipboardTooLarge { bytes })
    } else {
        None
    }
}

fn transfer_ended(transfer_id: String, error: Option<TransferError>) -> ServerEvent {
    ServerEvent::TransferEnded {
        transfer_id,
        error,
        paths: Vec::new(),
    }
}

fn outgoing_clipboard<S: Surface>(screen: &Screen<S>, text: String) -> Option<String> {
    match clipboard_too_large(text.len()) {
        Some(event) => {
            screen.event(event);
            None
        }
        None => Some(text),
    }
}

pub trait AsyncStream: AsyncRead + AsyncWrite + Send + Unpin {}
impl<T: AsyncRead + AsyncWrite + Send + Unpin> AsyncStream for T {}

pub(crate) const MAX_WHEEL_NOTCHES: u16 = 32;

pub(crate) async fn bounded<T>(
    limit: Duration,
    work: impl Future<Output = Result<T, DesktopError>>,
) -> Result<T, DesktopError> {
    tokio::time::timeout(limit, work)
        .await
        .unwrap_or(Err(DesktopError::TimedOut))
}

pub(crate) async fn password(
    given: Option<String>,
    prompt: &dyn Prompt,
) -> Result<String, DesktopError> {
    match given.filter(|p| !p.is_empty()) {
        Some(password) => Ok(password),
        None => prompt.password().await,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testing::recorder;

    #[test]
    fn outgoing_clipboard_text_over_the_cap_is_dropped_and_reported() {
        let (sink, mut recorded) = recorder();
        let screen = Screen::new(Framebuffer::new(1, 1), sink);
        let fits = "a".repeat(MAX_CLIPBOARD_BYTES);
        assert_eq!(outgoing_clipboard(&screen, fits.clone()), Some(fits));
        assert!(recorded.events.try_recv().is_err());
        let chars = MAX_CLIPBOARD_BYTES / 3 + 1;
        assert_eq!(outgoing_clipboard(&screen, "€".repeat(chars)), None);
        let event = recorded.events.try_recv().unwrap();
        assert_eq!(event, ServerEvent::ClipboardTooLarge { bytes: chars * 3 });
    }
}
