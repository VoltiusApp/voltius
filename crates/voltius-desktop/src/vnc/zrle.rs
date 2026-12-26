use super::codec::{self, Reader};
use crate::{DesktopError, Framebuffer, Rect};
use flate2::Decompress;

const TILE: u16 = 64;
const ENCODING: &str = "ZRLE";

pub(super) struct Zrle {
    stream: Decompress,
    data: Vec<u8>,
    tile: Vec<u8>,
}

impl Default for Zrle {
    fn default() -> Self {
        Self {
            stream: Decompress::new(true),
            data: Vec::new(),
            tile: Vec::new(),
        }
    }
}

enum Tile {
    Solid([u8; 4]),
    Pixels,
}

impl Zrle {
    pub(super) fn inflate(&mut self, input: &[u8], rect: Rect) -> Result<(), DesktopError> {
        let tiles = usize::from(rect.w.div_ceil(TILE)) * usize::from(rect.h.div_ceil(TILE));
        let limit = rect.area() * 4 + tiles * 512;
        codec::inflate(&mut self.stream, input, &mut self.data, limit, ENCODING)
    }

    pub(super) fn paint(&mut self, fb: &mut Framebuffer, rect: Rect) -> Result<(), DesktopError> {
        let mut data = Reader::new(&self.data, ENCODING);
        for dy in (0..rect.h).step_by(TILE.into()) {
            for dx in (0..rect.w).step_by(TILE.into()) {
                let tile = Rect::new(
                    rect.x.saturating_add(dx),
                    rect.y.saturating_add(dy),
                    (rect.w - dx).min(TILE),
                    (rect.h - dy).min(TILE),
                );
                match decode_tile(&mut data, tile, &mut self.tile)? {
                    Tile::Solid(rgba) => fb.fill(tile, rgba),
                    Tile::Pixels => fb.put_rgba(tile, &self.tile),
                }
            }
        }
        Ok(())
    }
}

fn decode_tile(data: &mut Reader, tile: Rect, out: &mut Vec<u8>) -> Result<Tile, DesktopError> {
    let pixels = tile.area();
    out.clear();
    match data.u8()? {
        0 => {
            for _ in 0..pixels {
                out.extend_from_slice(&data.pixel()?);
            }
        }
        1 => return Ok(Tile::Solid(data.pixel()?)),
        size @ 2..=16 => {
            let palette = data.palette(size.into())?;
            let bits = match size {
                2 => 1,
                3 | 4 => 2,
                _ => 4,
            };
            data.packed(&palette, bits, tile.w.into(), tile.h, out)?;
        }
        128 => runs(data, pixels, out, |data| Ok((data.pixel()?, run(data)?)))?,
        size @ 130..=255 => {
            let palette = data.palette(usize::from(size - 128))?;
            runs(data, pixels, out, |data| {
                let index = data.u8()?;
                let rgba = data.entry(&palette, index & 127)?;
                let len = if index & 128 == 0 { 1 } else { run(data)? };
                Ok((rgba, len))
            })?;
        }
        other => return Err(data.invalid(&format!("tile subencoding {other}"))),
    }
    Ok(Tile::Pixels)
}

fn runs<'a>(
    data: &mut Reader<'a>,
    pixels: usize,
    out: &mut Vec<u8>,
    mut next: impl FnMut(&mut Reader<'a>) -> Result<([u8; 4], usize), DesktopError>,
) -> Result<(), DesktopError> {
    let mut filled = 0;
    while filled < pixels {
        let (rgba, len) = next(data)?;
        if len > pixels - filled {
            return Err(data.invalid("a run overflows its tile"));
        }
        for _ in 0..len {
            out.extend_from_slice(&rgba);
        }
        filled += len;
    }
    Ok(())
}

fn run(data: &mut Reader) -> Result<usize, DesktopError> {
    let mut len = 1;
    loop {
        let byte = data.u8()?;
        len += usize::from(byte);
        if byte != 255 {
            return Ok(len);
        }
    }
}

#[cfg(test)]
pub(super) mod tests {
    use super::*;
    use crate::Surface;
    use flate2::{Compress, Compression, FlushCompress};

    pub(in crate::vnc) fn compress(stream: &mut Compress, raw: &[u8]) -> Vec<u8> {
        let mut out = Vec::with_capacity(raw.len() + 1024);
        stream
            .compress_vec(raw, &mut out, FlushCompress::Sync)
            .unwrap();
        out
    }

    fn zlib() -> Compress {
        Compress::new(Compression::default(), true)
    }

    const A: [u8; 3] = [10, 20, 30];
    const B: [u8; 3] = [40, 50, 60];
    const C: [u8; 3] = [70, 80, 90];

    fn rgba(cpixel: [u8; 3]) -> Vec<u8> {
        vec![cpixel[0], cpixel[1], cpixel[2], 255]
    }

    fn row(fb: &Framebuffer, y: u16, x0: u16, x1: u16) -> Vec<Vec<u8>> {
        fb.rgba_row(y, x0, x1)
            .chunks(4)
            .map(<[u8]>::to_vec)
            .collect()
    }

    fn paint(zrle: &mut Zrle, stream: &mut Compress, fb: &mut Framebuffer, rect: Rect, raw: &[u8]) {
        zrle.inflate(&compress(stream, raw), rect).unwrap();
        zrle.paint(fb, rect).unwrap();
    }

    #[test]
    fn raw_and_solid_tiles_split_at_64_pixels() {
        let mut fb = Framebuffer::new(70, 2);
        let mut raw = vec![1];
        raw.extend_from_slice(&A);
        raw.push(0);
        raw.extend_from_slice(&[B; 6].concat());
        raw.extend_from_slice(&[C; 6].concat());
        let rect = Rect::new(0, 0, 70, 2);
        paint(&mut Zrle::default(), &mut zlib(), &mut fb, rect, &raw);
        assert_eq!(row(&fb, 0, 63, 65), [rgba(A), rgba(B)]);
        assert_eq!(row(&fb, 1, 0, 1), [rgba(A)]);
        assert_eq!(row(&fb, 1, 64, 70), vec![rgba(C); 6]);
    }

    #[test]
    fn packed_palettes_use_1_2_and_4_bit_indices_with_row_padding() {
        let mut zrle = Zrle::default();
        let mut stream = zlib();
        let mut fb = Framebuffer::new(3, 2);
        let rect = Rect::new(0, 0, 3, 2);
        struct Case {
            palette: &'static [[u8; 3]],
            indices: [u8; 4],
            top: [[u8; 3]; 3],
            bottom: [[u8; 3]; 3],
        }
        let cases = [
            Case {
                palette: &[A, B],
                indices: [0b0100_0000, 0b1010_0000, 0, 0],
                top: [A, B, A],
                bottom: [B, A, B],
            },
            Case {
                palette: &[A, B, C],
                indices: [0b1001_0000, 0b0001_1000, 0, 0],
                top: [C, B, A],
                bottom: [A, B, C],
            },
            Case {
                palette: &[A, B, C, A, B],
                indices: [0x42, 0x10, 0x34, 0x20],
                top: [B, C, B],
                bottom: [A, B, C],
            },
        ];
        for Case {
            palette,
            indices,
            top,
            bottom,
        } in cases
        {
            let rows = if palette.len() > 4 { 4 } else { 2 };
            let mut raw = vec![palette.len() as u8];
            raw.extend_from_slice(&palette.concat());
            raw.extend_from_slice(&indices[..rows]);
            paint(&mut zrle, &mut stream, &mut fb, rect, &raw);
            assert_eq!(row(&fb, 0, 0, 3), top.map(rgba));
            assert_eq!(row(&fb, 1, 0, 3), bottom.map(rgba));
        }
    }

    #[test]
    fn plain_and_palette_rle_share_one_stream_across_rects() {
        let mut zrle = Zrle::default();
        let mut stream = zlib();
        let mut fb = Framebuffer::new(64, 5);

        let mut raw = vec![128];
        raw.extend_from_slice(&A);
        raw.extend_from_slice(&[255, 44]);
        raw.extend_from_slice(&B);
        raw.push(18);
        raw.extend_from_slice(&C);
        raw.push(0);
        paint(
            &mut zrle,
            &mut stream,
            &mut fb,
            Rect::new(0, 0, 64, 5),
            &raw,
        );

        let mut raw = vec![130];
        raw.extend_from_slice(&[C, A].concat());
        raw.extend_from_slice(&[1, 128, 2, 1]);
        paint(
            &mut zrle,
            &mut stream,
            &mut fb,
            Rect::new(10, 1, 5, 1),
            &raw,
        );

        assert_eq!(row(&fb, 0, 0, 64), vec![rgba(A); 64]);
        assert_eq!(row(&fb, 1, 0, 10), vec![rgba(A); 10]);
        assert_eq!(row(&fb, 1, 10, 15), [A, C, C, C, A].map(rgba));
        assert_eq!(
            row(&fb, 4, 40, 64),
            [vec![rgba(A); 4], vec![rgba(B); 19], vec![rgba(C)]].concat()
        );
    }

    #[test]
    fn rejects_malformed_tiles() {
        let mut fb = Framebuffer::new(2, 1);
        let rect = Rect::new(0, 0, 2, 1);
        let overlong_run = [128, 1, 2, 3, 5];
        let unknown_subencoding = [17];
        let missing_indices = [2, 1, 2, 3, 4, 5, 6];
        let bad_palette_index = [130, 1, 2, 3, 4, 5, 6, 5, 0];
        for raw in [
            &overlong_run[..],
            &unknown_subencoding,
            &missing_indices,
            &bad_palette_index,
        ] {
            let mut zrle = Zrle::default();
            zrle.inflate(&compress(&mut zlib(), raw), rect).unwrap();
            assert!(matches!(
                zrle.paint(&mut fb, rect),
                Err(DesktopError::Protocol(_))
            ));
        }
    }

    #[test]
    fn rejects_more_data_than_the_rect_holds() {
        let rect = Rect::new(0, 0, 2, 1);
        let mut zrle = Zrle::default();
        let result = zrle.inflate(&compress(&mut zlib(), &[0; 1024]), rect);
        assert!(matches!(result, Err(DesktopError::Protocol(_))));
    }
}
