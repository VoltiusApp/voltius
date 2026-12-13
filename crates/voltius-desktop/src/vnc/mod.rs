mod ard;
mod codec;
mod decode;
mod handshake;
mod input;
mod rre;
#[cfg(test)]
mod tests;
mod tight;
mod wire;
mod zrle;

use crate::{
    AsyncStream, Command, ConnectInfo, DesktopError, Framebuffer, Prompt, Protocol, Rect, Screen,
    Surface, TlsUpgrade,
};
use std::time::Duration;
use tokio::io::BufReader;
use tokio::sync::mpsc;

type Io = BufReader<Box<dyn AsyncStream>>;

const NO_FILES: &str = "VNC has no file transfer";

pub struct Vnc {
    io: Io,
}

#[derive(Clone)]
pub struct Auth<'a> {
    pub username: Option<String>,
    pub password: Option<String>,
    pub prompt: &'a dyn Prompt,
    pub tls: Option<&'a dyn TlsUpgrade>,
    pub require_tls: bool,
}

impl Vnc {
    pub async fn connect(
        stream: Box<dyn AsyncStream>,
        auth: Auth<'_>,
        timeout: Duration,
    ) -> Result<(Self, Framebuffer, ConnectInfo), DesktopError> {
        let (io, info) = handshake::handshake(BufReader::new(stream), auth, timeout).await?;
        let framebuffer = Framebuffer::new(info.width, info.height);
        Ok((Self { io }, framebuffer, info))
    }
}

impl Protocol for Vnc {
    type Surface = Framebuffer;

    async fn run(
        self,
        screen: Screen<Framebuffer>,
        mut commands: mpsc::Receiver<Command>,
    ) -> Result<(), DesktopError> {
        let (reader, mut writer) = tokio::io::split(self.io);
        let (done_tx, mut done) = mpsc::channel(1);
        let decoder = decode::run(reader, &screen, done_tx);
        tokio::pin!(decoder);
        let mut inputs = input::Inputs::default();
        let mut layout = None;
        let (mut full, mut awaiting) = (true, false);
        loop {
            let mut out = Vec::new();
            tokio::select! {
                biased;
                result = &mut decoder => return result,
                Some(updated) = done.recv() => {
                    awaiting = false;
                    full |= updated.resized;
                    inputs.scancodes |= updated.scancodes;
                    layout = updated.layout.or(layout);
                }
                () = screen.ready(), if !awaiting => {
                    let (width, height) = screen.with(|fb| fb.size());
                    wire::update_request(&mut out, !full, Rect::new(0, 0, width, height));
                    (full, awaiting) = (false, true);
                }
                command = commands.recv() => match command {
                    None => return Ok(()),
                    Some(Command::Input(events)) => inputs.encode(&events, &mut out),
                    Some(Command::Clipboard(text)) => {
                        if let Some(text) = crate::outgoing_clipboard(&screen, text) {
                            wire::cut_text(&mut out, &text);
                        }
                    }
                    Some(Command::Resize { width, height, .. }) => {
                        if let Some(layout) = layout.filter(|_| width > 0 && height > 0) {
                            wire::set_desktop_size(&mut out, width, height, layout);
                        }
                    }
                    Some(
                        Command::FetchFiles { transfer_id, .. }
                        | Command::OfferFiles { transfer_id, .. },
                    ) => {
                        let error = Some(NO_FILES.to_owned());
                        screen.event(crate::transfer_ended(transfer_id, error));
                    }
                    Some(Command::CancelTransfer { .. }) => {}
                },
            }
            if !out.is_empty() {
                wire::send(&mut writer, &out).await?;
            }
        }
    }
}
