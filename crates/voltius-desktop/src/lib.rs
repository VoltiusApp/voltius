mod error;
mod framebuffer;
mod keymap;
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
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Command {
    Input(Vec<Input>),
    Clipboard(String),
    Resize { width: u16, height: u16 },
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ServerEvent {
    Resized { width: u16, height: u16 },
    Cursor(CursorImage),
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
}

pub trait Prompt: Send + Sync {
    fn password(&self) -> BoxFuture<'_, Result<String, DesktopError>>;
}

pub trait TlsUpgrade: Send + Sync {
    fn upgrade(
        &self,
        stream: Box<dyn AsyncStream>,
    ) -> BoxFuture<'_, Result<Box<dyn AsyncStream>, DesktopError>>;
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
