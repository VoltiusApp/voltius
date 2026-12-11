mod error;
mod framebuffer;
mod keymap;
pub mod rdp;
mod rect;
mod screen;
#[cfg(test)]
mod testing;
pub mod vnc;

pub use error::DesktopError;
pub use framebuffer::{Framebuffer, Surface};
pub use rect::Rect;
pub use screen::{FrameSink, Screen};

use futures_util::future::BoxFuture;
use std::future::Future;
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
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ServerEvent {
    Resized { width: u16, height: u16 },
    Cursor(CursorImage),
    CursorDefault,
    Clipboard(String),
    Bell,
    ResizeSupported,
    ResizeRejected,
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
