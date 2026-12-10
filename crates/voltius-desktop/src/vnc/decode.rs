use super::wire;
use super::zrle::Zrle;
use crate::{CursorImage, DesktopError, Framebuffer, Rect, Screen, ServerEvent};
use std::io::ErrorKind;
use tokio::io::{AsyncRead, AsyncReadExt};
use tokio::sync::mpsc;

pub(super) async fn run<R: AsyncRead + Unpin>(
    mut io: R,
    screen: &Screen<Framebuffer>,
    done: mpsc::Sender<bool>,
) -> Result<(), DesktopError> {
    let mut zrle = Zrle::default();
    loop {
        let kind = match io.read_u8().await {
            Ok(kind) => kind,
            Err(e) if e.kind() == ErrorKind::UnexpectedEof => return Ok(()),
            Err(e) => return Err(e.into()),
        };
        match kind {
            0 => {
                let resized = update(&mut io, screen, &mut zrle).await?;
                screen.flush();
                if done.send(resized).await.is_err() {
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
                let text = wire::read_string(&mut io).await?;
                screen.event(ServerEvent::Clipboard(wire::latin1(&text)));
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
    zrle: &mut Zrle,
) -> Result<bool, DesktopError> {
    wire::read_bytes(io, 1).await?;
    let count = io.read_u16().await?;
    let mut resized = false;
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
            wire::ZRLE => {
                let data = wire::read_string(io).await?;
                zrle.inflate(&data, rect)?;
                screen.with(|fb| zrle.paint(fb, rect))?;
            }
            wire::CURSOR => {
                let image = cursor(io, rect).await?;
                screen.event(ServerEvent::Cursor(image));
                continue;
            }
            wire::DESKTOP_SIZE => {
                screen.with(|fb| fb.resize(rect.w, rect.h));
                screen.event(ServerEvent::Resized {
                    width: rect.w,
                    height: rect.h,
                });
                resized = true;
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
    Ok(resized)
}

async fn raw<R: AsyncRead + Unpin>(
    io: &mut R,
    screen: &Screen<Framebuffer>,
    rect: Rect,
) -> Result<(), DesktopError> {
    let mut row = vec![0; usize::from(rect.w) * 4];
    for dy in 0..rect.h {
        io.read_exact(&mut row).await?;
        opaque(&mut row);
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

fn opaque(rgbx: &mut [u8]) {
    for pixel in rgbx.chunks_exact_mut(4) {
        pixel[3] = 255;
    }
}
