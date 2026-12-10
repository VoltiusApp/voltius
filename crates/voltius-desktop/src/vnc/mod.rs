mod decode;
mod handshake;
mod input;
#[cfg(test)]
mod tests;
mod wire;
mod zrle;

use crate::{
    AsyncStream, Command, ConnectInfo, DesktopError, Framebuffer, Prompt, Protocol, Rect, Screen,
    Surface,
};
use std::time::Duration;
use tokio::io::BufReader;
use tokio::sync::mpsc;

pub struct Vnc {
    io: BufReader<Box<dyn AsyncStream>>,
}

impl Vnc {
    pub async fn connect(
        stream: Box<dyn AsyncStream>,
        password: Option<String>,
        prompt: &dyn Prompt,
        timeout: Duration,
    ) -> Result<(Self, Framebuffer, ConnectInfo), DesktopError> {
        let mut io = BufReader::new(stream);
        let info = handshake::handshake(&mut io, password, prompt, timeout).await?;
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
        let (mut full, mut awaiting) = (true, false);
        loop {
            let mut out = Vec::new();
            tokio::select! {
                biased;
                result = &mut decoder => return result,
                Some(resized) = done.recv() => {
                    awaiting = false;
                    full |= resized;
                }
                () = screen.ready(), if !awaiting => {
                    let (width, height) = screen.with(|fb| fb.size());
                    wire::update_request(&mut out, !full, Rect::new(0, 0, width, height));
                    (full, awaiting) = (false, true);
                }
                command = commands.recv() => match command {
                    None => return Ok(()),
                    Some(Command::Input(events)) => inputs.encode(&events, &mut out),
                    Some(Command::Clipboard(text)) => wire::cut_text(&mut out, &text),
                    Some(Command::Visible(visible)) => screen.set_visible(visible),
                },
            }
            if !out.is_empty() {
                wire::send(&mut writer, &out).await?;
            }
        }
    }
}
