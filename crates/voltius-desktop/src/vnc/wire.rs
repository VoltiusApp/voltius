use crate::{DesktopError, Rect};
use tokio::io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt};

pub(super) const RAW: i32 = 0;
pub(super) const COPY_RECT: i32 = 1;
pub(super) const RRE: i32 = 2;
pub(super) const HEXTILE: i32 = 5;
pub(super) const TIGHT: i32 = 7;
pub(super) const ZRLE: i32 = 16;
pub(super) const CURSOR: i32 = -239;
pub(super) const DESKTOP_SIZE: i32 = -223;
pub(super) const LAST_RECT: i32 = -224;
pub(super) const EXTENDED_DESKTOP_SIZE: i32 = -308;
pub(super) const QEMU_KEYS: i32 = -258;
const JPEG_QUALITY_8: i32 = -32 + 8;
const COMPRESS_LEVEL_2: i32 = -256 + 2;

const ENCODINGS: [i32; 6] = [TIGHT, ZRLE, HEXTILE, RRE, COPY_RECT, RAW];
const PSEUDO_ENCODINGS: [i32; 7] = [
    JPEG_QUALITY_8,
    COMPRESS_LEVEL_2,
    EXTENDED_DESKTOP_SIZE,
    QEMU_KEYS,
    LAST_RECT,
    DESKTOP_SIZE,
    CURSOR,
];
const MAX_PAYLOAD: usize = 64 << 20;

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub(super) struct Layout {
    pub(super) id: u32,
    pub(super) flags: u32,
}

pub(super) fn set_pixel_format(out: &mut Vec<u8>) {
    out.extend_from_slice(&[0, 0, 0, 0, 32, 24, 0, 1]);
    for max in [255u16; 3] {
        out.extend_from_slice(&max.to_be_bytes());
    }
    out.extend_from_slice(&[0, 8, 16, 0, 0, 0]);
}

pub(super) fn set_encodings(out: &mut Vec<u8>) {
    encodings(out, &ENCODINGS);
}

#[cfg(test)]
pub(super) fn force_encoding(out: &mut Vec<u8>, encoding: i32) {
    encodings(out, &[encoding]);
}

fn encodings(out: &mut Vec<u8>, real: &[i32]) {
    out.extend_from_slice(&[2, 0]);
    out.extend_from_slice(&((real.len() + PSEUDO_ENCODINGS.len()) as u16).to_be_bytes());
    for encoding in real.iter().chain(&PSEUDO_ENCODINGS) {
        out.extend_from_slice(&encoding.to_be_bytes());
    }
}

pub(super) fn update_request(out: &mut Vec<u8>, incremental: bool, area: Rect) {
    out.extend_from_slice(&[3, u8::from(incremental)]);
    for value in [area.x, area.y, area.w, area.h] {
        out.extend_from_slice(&value.to_be_bytes());
    }
}

pub(super) fn key(out: &mut Vec<u8>, down: bool, keysym: u32) {
    out.extend_from_slice(&[4, u8::from(down), 0, 0]);
    out.extend_from_slice(&keysym.to_be_bytes());
}

pub(super) fn qemu_key(out: &mut Vec<u8>, down: bool, keysym: u32, keycode: u32) {
    out.extend_from_slice(&[255, 0, 0, u8::from(down)]);
    out.extend_from_slice(&keysym.to_be_bytes());
    out.extend_from_slice(&keycode.to_be_bytes());
}

pub(super) fn set_desktop_size(out: &mut Vec<u8>, width: u16, height: u16, layout: Layout) {
    out.extend_from_slice(&[251, 0]);
    out.extend_from_slice(&width.to_be_bytes());
    out.extend_from_slice(&height.to_be_bytes());
    out.extend_from_slice(&[1, 0]);
    out.extend_from_slice(&layout.id.to_be_bytes());
    for value in [0, 0, width, height] {
        out.extend_from_slice(&value.to_be_bytes());
    }
    out.extend_from_slice(&layout.flags.to_be_bytes());
}

pub(super) fn pointer(out: &mut Vec<u8>, buttons: u8, x: u16, y: u16) {
    out.extend_from_slice(&[5, buttons]);
    out.extend_from_slice(&x.to_be_bytes());
    out.extend_from_slice(&y.to_be_bytes());
}

pub(super) fn cut_text(out: &mut Vec<u8>, text: &str) {
    let latin1: Vec<u8> = text
        .replace("\r\n", "\n")
        .chars()
        .filter_map(|c| u8::try_from(c).ok())
        .collect();
    out.extend_from_slice(&[6, 0, 0, 0]);
    out.extend_from_slice(&(latin1.len() as u32).to_be_bytes());
    out.extend_from_slice(&latin1);
}

pub(super) async fn send<W: AsyncWrite + Unpin>(
    io: &mut W,
    bytes: &[u8],
) -> Result<(), DesktopError> {
    io.write_all(bytes).await?;
    io.flush().await?;
    Ok(())
}

pub(super) async fn read_bytes<R: AsyncRead + Unpin>(
    io: &mut R,
    len: usize,
) -> Result<Vec<u8>, DesktopError> {
    if len > MAX_PAYLOAD {
        return Err(DesktopError::Protocol(format!(
            "the server sent a {len} byte message"
        )));
    }
    let mut bytes = vec![0; len];
    io.read_exact(&mut bytes).await?;
    Ok(bytes)
}

pub(super) async fn skip<R: AsyncRead + Unpin>(io: &mut R, len: usize) -> Result<(), DesktopError> {
    let mut limited = (&mut *io).take(len as u64);
    let mut sink = tokio::io::sink();
    let skipped = tokio::io::copy(&mut limited, &mut sink).await?;
    if skipped < len as u64 {
        return Err(std::io::Error::from(std::io::ErrorKind::UnexpectedEof).into());
    }
    Ok(())
}

pub(super) async fn read_string<R: AsyncRead + Unpin>(io: &mut R) -> Result<Vec<u8>, DesktopError> {
    let len = io.read_u32().await?;
    read_bytes(io, len as usize).await
}

pub(super) fn latin1(bytes: &[u8]) -> String {
    bytes.iter().map(|&b| char::from(b)).collect()
}

pub(super) fn text(bytes: Vec<u8>) -> String {
    String::from_utf8(bytes).unwrap_or_else(|e| latin1(e.as_bytes()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pixel_format_is_32bpp_little_endian_rgbx() {
        let mut out = Vec::new();
        set_pixel_format(&mut out);
        assert_eq!(
            out,
            [0, 0, 0, 0, 32, 24, 0, 1, 0, 255, 0, 255, 0, 255, 0, 8, 16, 0, 0, 0]
        );
    }

    fn encoding_list(codes: &[i32]) -> Vec<u8> {
        let mut expected = vec![2, 0, 0, codes.len() as u8];
        for e in codes {
            expected.extend_from_slice(&e.to_be_bytes());
        }
        expected
    }

    #[test]
    fn encodings_prefer_tight_then_zrle_hextile_rre() {
        let mut out = Vec::new();
        set_encodings(&mut out);
        assert_eq!(
            out,
            encoding_list(&[7, 16, 5, 2, 1, 0, -24, -254, -308, -258, -224, -223, -239])
        );
    }

    #[test]
    fn a_forced_encoding_keeps_every_pseudo_encoding() {
        let mut out = Vec::new();
        force_encoding(&mut out, HEXTILE);
        assert_eq!(
            out,
            encoding_list(&[5, -24, -254, -308, -258, -224, -223, -239])
        );
    }

    #[test]
    fn qemu_key_event_carries_keysym_and_keycode() {
        let mut out = Vec::new();
        qemu_key(&mut out, true, 0xff52, 0xc8);
        assert_eq!(out, [255, 0, 0, 1, 0, 0, 0xff, 0x52, 0, 0, 0, 0xc8]);
    }

    #[test]
    fn set_desktop_size_sends_one_screen_with_the_server_layout() {
        let mut out = Vec::new();
        let layout = Layout {
            id: 0x0102_0304,
            flags: 9,
        };
        set_desktop_size(&mut out, 1920, 1080, layout);
        assert_eq!(
            out,
            [251, 0, 7, 128, 4, 56, 1, 0, 1, 2, 3, 4, 0, 0, 0, 0, 7, 128, 4, 56, 0, 0, 0, 9]
        );
    }

    #[test]
    fn client_messages_are_big_endian() {
        let mut out = Vec::new();
        update_request(&mut out, true, Rect::new(1, 2, 0x0300, 4));
        key(&mut out, true, 0xff0d);
        pointer(&mut out, 5, 0x0102, 7);
        assert_eq!(
            out,
            [3, 1, 0, 1, 0, 2, 3, 0, 0, 4, 4, 1, 0, 0, 0, 0, 0xff, 0x0d, 5, 5, 1, 2, 0, 7]
        );
    }

    #[test]
    fn clipboard_is_latin1_with_lf_newlines() {
        let mut out = Vec::new();
        cut_text(&mut out, "é€a\r\nb");
        assert_eq!(out, [6, 0, 0, 0, 0, 0, 0, 4, 0xe9, b'a', b'\n', b'b']);
        assert_eq!(latin1(&[b'c', 0xe9]), "cé");
        assert_eq!(text(vec![0xc3, 0xa9]), "é");
        assert_eq!(text(vec![0xe9]), "é");
    }
}
