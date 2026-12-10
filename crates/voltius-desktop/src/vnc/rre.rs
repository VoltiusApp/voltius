use super::codec;
use super::wire;
use crate::{DesktopError, Framebuffer, Rect, Screen};
use tokio::io::{AsyncRead, AsyncReadExt};

const TILE: u16 = 16;
const RAW: u8 = 1;
const BACKGROUND: u8 = 2;
const FOREGROUND: u8 = 4;
const ANY_SUBRECTS: u8 = 8;
const COLOURED: u8 = 16;

pub(super) async fn rre<R: AsyncRead + Unpin>(
    io: &mut R,
    screen: &Screen<Framebuffer>,
    rect: Rect,
) -> Result<(), DesktopError> {
    let count = io.read_u32().await? as usize;
    let background = codec::rgb(&wire::read_bytes(io, 4).await?);
    let body = wire::read_bytes(io, count.saturating_mul(12)).await?;
    let subrects = body.chunks_exact(12).map(|s| {
        let at = |i: usize| u16::from_be_bytes([s[i], s[i + 1]]);
        (codec::rgb(s), Rect::new(at(4), at(6), at(8), at(10)))
    });
    screen.with(|fb| paint(fb, rect, background, subrects));
    Ok(())
}

pub(super) async fn hextile<R: AsyncRead + Unpin>(
    io: &mut R,
    screen: &Screen<Framebuffer>,
    rect: Rect,
) -> Result<(), DesktopError> {
    let (mut background, mut foreground) = ([0, 0, 0, 255], [0, 0, 0, 255]);
    for dy in (0..rect.h).step_by(TILE.into()) {
        for dx in (0..rect.w).step_by(TILE.into()) {
            let tile = Rect::new(
                rect.x.saturating_add(dx),
                rect.y.saturating_add(dy),
                (rect.w - dx).min(TILE),
                (rect.h - dy).min(TILE),
            );
            let flags = io.read_u8().await?;
            if flags & RAW != 0 {
                let mut pixels = wire::read_bytes(io, tile.area() * 4).await?;
                codec::opaque(&mut pixels);
                screen.with(|fb| fb.put_rgba(tile, &pixels));
                continue;
            }
            if flags & BACKGROUND != 0 {
                background = codec::rgb(&wire::read_bytes(io, 4).await?);
            }
            if flags & FOREGROUND != 0 {
                foreground = codec::rgb(&wire::read_bytes(io, 4).await?);
            }
            let coloured = flags & COLOURED != 0;
            let size = if coloured { 6 } else { 2 };
            let body = if flags & ANY_SUBRECTS != 0 {
                let count = usize::from(io.read_u8().await?);
                wire::read_bytes(io, count * size).await?
            } else {
                Vec::new()
            };
            let subrects = body.chunks_exact(size).map(|s| {
                let colour = if coloured { codec::rgb(s) } else { foreground };
                let (xy, wh) = (s[size - 2], s[size - 1]);
                let at = Rect::new(
                    u16::from(xy >> 4),
                    u16::from(xy & 15),
                    u16::from(wh >> 4) + 1,
                    u16::from(wh & 15) + 1,
                );
                (colour, at)
            });
            screen.with(|fb| paint(fb, tile, background, subrects));
        }
    }
    Ok(())
}

fn paint(
    fb: &mut Framebuffer,
    area: Rect,
    background: [u8; 4],
    subrects: impl Iterator<Item = ([u8; 4], Rect)>,
) {
    fb.fill(area, background);
    for (colour, local) in subrects {
        if let Some(local) = local.clip(area.w, area.h) {
            let at = Rect::new(
                area.x.saturating_add(local.x),
                area.y.saturating_add(local.y),
                local.w,
                local.h,
            );
            fb.fill(at, colour);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::vnc::codec::tests::{pixels, screen};

    const BLACK: [u8; 4] = [0, 0, 0, 255];
    const A: [u8; 4] = [10, 20, 30, 255];
    const B: [u8; 4] = [40, 50, 60, 255];
    const C: [u8; 4] = [70, 80, 90, 255];

    fn on_wire([r, g, b, _]: [u8; 4]) -> [u8; 4] {
        [r, g, b, 0]
    }

    #[tokio::test]
    async fn rre_fills_the_background_then_clipped_subrects() {
        let screen = screen(6, 5);
        let mut body = vec![0, 0, 0, 2];
        body.extend_from_slice(&on_wire(A));
        body.extend_from_slice(&on_wire(B));
        body.extend_from_slice(&[0, 0, 0, 0, 0, 2, 0, 1]);
        body.extend_from_slice(&on_wire(C));
        body.extend_from_slice(&[0, 3, 0, 2, 0, 5, 0, 5]);
        let mut io = &body[..];
        rre(&mut io, &screen, Rect::new(1, 1, 4, 3)).await.unwrap();
        assert!(io.is_empty());
        assert_eq!(pixels(&screen, 1, 0, 6), [BLACK, B, B, A, A, BLACK]);
        assert_eq!(pixels(&screen, 3, 0, 6), [BLACK, A, A, A, C, BLACK]);
        assert_eq!(pixels(&screen, 4, 0, 6), [BLACK; 6]);
    }

    #[tokio::test]
    async fn hextile_carries_colours_across_16_pixel_tiles() {
        let screen = screen(18, 17);
        let mut body = vec![BACKGROUND | FOREGROUND | ANY_SUBRECTS];
        body.extend_from_slice(&on_wire(A));
        body.extend_from_slice(&on_wire(B));
        body.extend_from_slice(&[1, 0x12, 0x10]);
        body.extend_from_slice(&[ANY_SUBRECTS, 1, 0x00, 0x00]);
        body.push(RAW);
        for i in 0..16 {
            body.extend_from_slice(&[i, i, i, 7]);
        }
        body.extend_from_slice(&[ANY_SUBRECTS | COLOURED, 1]);
        body.extend_from_slice(&on_wire(C));
        body.extend_from_slice(&[0x10, 0xf0]);
        let mut io = &body[..];
        hextile(&mut io, &screen, Rect::new(0, 0, 18, 17))
            .await
            .unwrap();
        assert!(io.is_empty());
        assert_eq!(pixels(&screen, 2, 0, 4), [A, B, B, A]);
        assert_eq!(pixels(&screen, 15, 0, 1), [A]);
        assert_eq!(pixels(&screen, 0, 15, 18), [A, B, A]);
        assert_eq!(pixels(&screen, 5, 16, 18), [A, A]);
        let raw: Vec<[u8; 4]> = (0..16).map(|i| [i, i, i, 255]).collect();
        assert_eq!(pixels(&screen, 16, 0, 16), raw);
        assert_eq!(pixels(&screen, 16, 16, 18), [A, C]);
    }

    #[tokio::test]
    async fn a_truncated_tile_is_an_error() {
        let body = [BACKGROUND, 1, 2];
        let result = hextile(&mut &body[..], &screen(4, 4), Rect::new(0, 0, 4, 4)).await;
        assert!(matches!(result, Err(DesktopError::Io(_))));
    }
}
