use super::codec;
use super::rre;
use super::tight::Tight;
use super::wire::{self, Layout};
use super::zrle::Zrle;
use crate::{CursorImage, DesktopError, Framebuffer, Rect, Screen, ServerEvent, Surface};
use std::io::ErrorKind;
use tokio::io::{AsyncRead, AsyncReadExt};
use tokio::sync::mpsc;

const REQUESTED_BY_US: u16 = 1;
const ACCEPTED: u16 = 0;
const FORWARDED: u16 = 4;

#[derive(Debug, Default, PartialEq, Eq)]
pub(super) struct Updated {
    pub(super) resized: bool,
    pub(super) scancodes: bool,
    pub(super) layout: Option<Layout>,
}

#[derive(Default)]
struct Decoders {
    zrle: Zrle,
    tight: Tight,
    resizable: bool,
}

pub(super) async fn run<R: AsyncRead + Unpin>(
    mut io: R,
    screen: &Screen<Framebuffer>,
    done: mpsc::Sender<Updated>,
) -> Result<(), DesktopError> {
    let mut decoders = Decoders::default();
    loop {
        let kind = match io.read_u8().await {
            Ok(kind) => kind,
            Err(e) if e.kind() == ErrorKind::UnexpectedEof => return Ok(()),
            Err(e) => return Err(e.into()),
        };
        match kind {
            0 => {
                let updated = update(&mut io, screen, &mut decoders).await?;
                screen.flush();
                if done.send(updated).await.is_err() {
                    return Ok(());
                }
            }
            1 => {
                wire::read_bytes(&mut io, 3).await?;
                let count = io.read_u16().await?;
                wire::read_bytes(&mut io, usize::from(count) * 6).await?;
            }
            2 => screen.event(ServerEvent::Bell),
            3 => {
                wire::read_bytes(&mut io, 3).await?;
                let len = io.read_u32().await? as usize;
                if let Some(event) = crate::clipboard_too_large(len) {
                    wire::skip(&mut io, len).await?;
                    screen.event(event);
                } else {
                    let text = wire::read_bytes(&mut io, len).await?;
                    screen.event(ServerEvent::Clipboard(wire::latin1(&text)));
                }
            }
            other => {
                return Err(DesktopError::Protocol(format!(
                    "unknown server message type {other}"
                )))
            }
        }
    }
}

async fn update<R: AsyncRead + Unpin>(
    io: &mut R,
    screen: &Screen<Framebuffer>,
    decoders: &mut Decoders,
) -> Result<Updated, DesktopError> {
    wire::read_bytes(io, 1).await?;
    let count = io.read_u16().await?;
    let mut updated = Updated::default();
    for _ in 0..count {
        let rect = Rect::new(
            io.read_u16().await?,
            io.read_u16().await?,
            io.read_u16().await?,
            io.read_u16().await?,
        );
        match io.read_i32().await? {
            wire::RAW => raw(io, screen, rect).await?,
            wire::COPY_RECT => {
                let (src_x, src_y) = (io.read_u16().await?, io.read_u16().await?);
                screen.with(|fb| fb.copy_rect(src_x, src_y, rect));
            }
            wire::RRE => rre::rre(io, screen, rect).await?,
            wire::HEXTILE => rre::hextile(io, screen, rect).await?,
            wire::TIGHT => decoders.tight.read(io, screen, rect).await?,
            wire::ZRLE => {
                let data = wire::read_string(io).await?;
                let zrle = &mut decoders.zrle;
                zrle.inflate(&data, rect)?;
                screen.with(|fb| zrle.paint(fb, rect))?;
            }
            wire::CURSOR => {
                let image = cursor(io, rect).await?;
                screen.event(ServerEvent::Cursor(image));
                continue;
            }
            wire::DESKTOP_SIZE => {
                updated.resized |= resize(screen, rect);
                continue;
            }
            wire::EXTENDED_DESKTOP_SIZE => {
                let layout = layout(io).await?;
                if !decoders.resizable {
                    decoders.resizable = true;
                    screen.event(ServerEvent::ResizeSupported);
                }
                updated.layout = Some(layout);
                let (reason, status) = (rect.x, rect.y);
                if status == ACCEPTED {
                    updated.resized |= resize(screen, rect);
                } else if reason == REQUESTED_BY_US && status != FORWARDED {
                    screen.event(ServerEvent::ResizeRejected);
                }
                continue;
            }
            wire::QEMU_KEYS => {
                updated.scancodes = true;
                continue;
            }
            wire::LAST_RECT => break,
            other => {
                return Err(DesktopError::Unsupported(format!(
                    "The server sent a screen update in an unsupported encoding ({other})"
                )))
            }
        }
        screen.damage(rect);
    }
    Ok(updated)
}

fn resize(screen: &Screen<Framebuffer>, rect: Rect) -> bool {
    let changed = screen.with(|fb| {
        let changed = fb.size() != (rect.w, rect.h);
        if changed {
            fb.resize(rect.w, rect.h);
        }
        changed
    });
    if changed {
        screen.event(ServerEvent::Resized {
            width: rect.w,
            height: rect.h,
        });
    }
    changed
}

async fn layout<R: AsyncRead + Unpin>(io: &mut R) -> Result<Layout, DesktopError> {
    let count = io.read_u8().await?;
    wire::read_bytes(io, 3).await?;
    let screens = wire::read_bytes(io, usize::from(count) * 16).await?;
    let Some(first) = screens.get(..16) else {
        return Ok(Layout::default());
    };
    let word =
        |at: usize| u32::from_be_bytes([first[at], first[at + 1], first[at + 2], first[at + 3]]);
    Ok(Layout {
        id: word(0),
        flags: word(12),
    })
}

async fn raw<R: AsyncRead + Unpin>(
    io: &mut R,
    screen: &Screen<Framebuffer>,
    rect: Rect,
) -> Result<(), DesktopError> {
    let mut row = vec![0; usize::from(rect.w) * 4];
    for dy in 0..rect.h {
        io.read_exact(&mut row).await?;
        codec::opaque(&mut row);
        let line = Rect::new(rect.x, rect.y.saturating_add(dy), rect.w, 1);
        screen.with(|fb| fb.put_rgba(line, &row));
    }
    Ok(())
}

async fn cursor<R: AsyncRead + Unpin>(io: &mut R, rect: Rect) -> Result<CursorImage, DesktopError> {
    let mut rgba = wire::read_bytes(io, rect.area() * 4).await?;
    let stride = usize::from(rect.w).div_ceil(8);
    let mask = wire::read_bytes(io, stride * usize::from(rect.h)).await?;
    if rect.is_empty() {
        return Ok(CursorImage::default());
    }
    let width = usize::from(rect.w);
    for (i, pixel) in rgba.chunks_exact_mut(4).enumerate() {
        let (y, x) = (i / width, i % width);
        let visible = mask[y * stride + x / 8] & (0x80 >> (x % 8)) != 0;
        pixel[3] = if visible { 255 } else { 0 };
    }
    Ok(CursorImage {
        width: rect.w,
        height: rect.h,
        hot_x: rect.x,
        hot_y: rect.y,
        rgba,
    })
}
