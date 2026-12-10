use super::codec::{self, Reader};
use super::wire;
use crate::{DesktopError, Framebuffer, Rect, Screen};
use flate2::Decompress;
use tokio::io::{AsyncRead, AsyncReadExt};
use zune_jpeg::zune_core::bytestream::ZCursor;
use zune_jpeg::zune_core::colorspace::ColorSpace;
use zune_jpeg::zune_core::options::DecoderOptions;
use zune_jpeg::JpegDecoder;

const ENCODING: &str = "Tight";
const FILL: u8 = 8;
const JPEG: u8 = 9;
const EXPLICIT_FILTER: u8 = 4;
const COPY: u8 = 0;
const PALETTE: u8 = 1;
const GRADIENT: u8 = 2;
const MIN_TO_COMPRESS: usize = 12;

pub(super) struct Tight {
    streams: [Decompress; 4],
    data: Vec<u8>,
}

impl Default for Tight {
    fn default() -> Self {
        Self {
            streams: std::array::from_fn(|_| Decompress::new(true)),
            data: Vec::new(),
        }
    }
}

impl Tight {
    pub(super) async fn read<R: AsyncRead + Unpin>(
        &mut self,
        io: &mut R,
        screen: &Screen<Framebuffer>,
        rect: Rect,
    ) -> Result<(), DesktopError> {
        let control = io.read_u8().await?;
        for (i, stream) in self.streams.iter_mut().enumerate() {
            if control & (1 << i) != 0 {
                *stream = Decompress::new(true);
            }
        }
        let rgba = match control >> 4 {
            FILL => {
                let pixel = codec::rgb(&wire::read_bytes(io, 3).await?);
                screen.with(|fb| fb.fill(rect, pixel));
                return Ok(());
            }
            JPEG => {
                let len = compact_len(io).await?;
                jpeg(&wire::read_bytes(io, len).await?, rect)?
            }
            basic if basic < FILL => self.basic(io, basic, rect).await?,
            other => {
                return Err(DesktopError::Unsupported(format!(
                    "The server sent Tight data Voltius does not support (compression type {other})"
                )))
            }
        };
        screen.with(|fb| fb.put_rgba(rect, &rgba));
        Ok(())
    }

    async fn basic<R: AsyncRead + Unpin>(
        &mut self,
        io: &mut R,
        compression: u8,
        rect: Rect,
    ) -> Result<Vec<u8>, DesktopError> {
        let filter = if compression & EXPLICIT_FILTER != 0 {
            io.read_u8().await?
        } else {
            COPY
        };
        let (width, pixels) = (usize::from(rect.w), rect.area());
        let palette = match filter {
            PALETTE => {
                let size = usize::from(io.read_u8().await?) + 1;
                let bytes = wire::read_bytes(io, size * 3).await?;
                Reader::new(&bytes, ENCODING).palette(size)?
            }
            COPY | GRADIENT => Vec::new(),
            other => return Err(codec::invalid(ENCODING, &format!("filter {other}"))),
        };
        let bits = if palette.len() == 2 { 1 } else { 8 };
        let len = match filter {
            PALETTE => (width * bits).div_ceil(8) * usize::from(rect.h),
            _ => pixels * 3,
        };
        let stream = usize::from(compression & 3);
        let data = self.payload(io, stream, len).await?;
        let mut rgba = Vec::with_capacity(pixels * 4);
        let mut reader = Reader::new(data, ENCODING);
        match filter {
            PALETTE => reader.packed(&palette, bits, width, rect.h, &mut rgba)?,
            GRADIENT => gradient(reader.take(len)?, width, &mut rgba),
            _ => {
                for _ in 0..pixels {
                    rgba.extend_from_slice(&reader.pixel()?);
                }
            }
        }
        Ok(rgba)
    }

    async fn payload<R: AsyncRead + Unpin>(
        &mut self,
        io: &mut R,
        stream: usize,
        len: usize,
    ) -> Result<&[u8], DesktopError> {
        if len < MIN_TO_COMPRESS {
            self.data = wire::read_bytes(io, len).await?;
            return Ok(&self.data);
        }
        let compressed_len = compact_len(io).await?;
        let compressed = wire::read_bytes(io, compressed_len).await?;
        codec::inflate(
            &mut self.streams[stream],
            &compressed,
            &mut self.data,
            len,
            ENCODING,
        )?;
        if self.data.len() != len {
            return Err(codec::invalid(
                ENCODING,
                "fewer pixels than the rectangle holds",
            ));
        }
        Ok(&self.data)
    }
}

async fn compact_len<R: AsyncRead + Unpin>(io: &mut R) -> Result<usize, DesktopError> {
    let mut len = 0;
    for shift in [0, 7, 14] {
        let byte = io.read_u8().await?;
        let more = shift < 14 && byte & 0x80 != 0;
        let bits = if shift < 14 { byte & 0x7f } else { byte };
        len |= usize::from(bits) << shift;
        if !more {
            break;
        }
    }
    Ok(len)
}

fn gradient(data: &[u8], width: usize, out: &mut Vec<u8>) {
    for (i, delta) in data.chunks_exact(3).enumerate() {
        let (x, y) = (i % width, i / width);
        for (c, &d) in delta.iter().enumerate() {
            let at = |back: usize| i16::from(out[(i - back) * 4 + c]);
            let left = if x > 0 { at(1) } else { 0 };
            let up = if y > 0 { at(width) } else { 0 };
            let corner = if x > 0 && y > 0 { at(width + 1) } else { 0 };
            let predicted = (left + up - corner).clamp(0, 255) as u8;
            out.push(predicted.wrapping_add(d));
        }
        out.push(255);
    }
}

fn jpeg(data: &[u8], rect: Rect) -> Result<Vec<u8>, DesktopError> {
    let options = DecoderOptions::default()
        .jpeg_set_out_colorspace(ColorSpace::RGBA)
        .set_max_width(rect.w.into())
        .set_max_height(rect.h.into());
    let mut decoder = JpegDecoder::new_with_options(ZCursor::new(data), options);
    let mut rgba = decoder
        .decode()
        .map_err(|e| codec::invalid("JPEG", &e.to_string()))?;
    let size = Some((usize::from(rect.w), usize::from(rect.h)));
    if decoder.dimensions() != size || rgba.len() != rect.area() * 4 {
        return Err(codec::invalid(
            "JPEG",
            "the image does not match its rectangle",
        ));
    }
    codec::opaque(&mut rgba);
    Ok(rgba)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::vnc::codec::tests::{pixels, screen};
    use crate::vnc::zrle::tests::compress;
    use flate2::{Compress, Compression};

    const A: [u8; 3] = [10, 20, 30];
    const B: [u8; 3] = [40, 50, 60];
    const C: [u8; 3] = [70, 80, 90];

    fn rgba([r, g, b]: [u8; 3]) -> [u8; 4] {
        [r, g, b, 255]
    }

    fn zlib() -> Compress {
        Compress::new(Compression::default(), true)
    }

    fn compact(len: usize) -> Vec<u8> {
        let mut out = vec![(len & 0x7f) as u8];
        if len > 0x7f {
            out[0] |= 0x80;
            out.push(((len >> 7) & 0x7f) as u8);
        }
        if len > 0x3fff {
            out[1] |= 0x80;
            out.push((len >> 14) as u8);
        }
        out
    }

    fn zipped(stream: &mut Compress, raw: &[u8]) -> Vec<u8> {
        let data = compress(stream, raw);
        [compact(data.len()), data].concat()
    }

    async fn paint(tight: &mut Tight, screen: &Screen<Framebuffer>, rect: Rect, body: &[u8]) {
        let mut io = body;
        tight.read(&mut io, screen, rect).await.unwrap();
        assert!(io.is_empty(), "{} bytes left over", io.len());
    }

    async fn fails(rect: Rect, body: &[u8]) -> DesktopError {
        let mut tight = Tight::default();
        tight
            .read(&mut &body[..], &screen(8, 8), rect)
            .await
            .unwrap_err()
    }

    #[tokio::test]
    async fn compact_lengths_take_one_to_three_bytes() {
        let cases: [(&[u8], usize); 4] = [
            (&[0x05], 5),
            (&[0x90, 0x01], 144),
            (&[0xff, 0xff, 0x01], 32767),
            (&[0xff, 0xff, 0xff], 4_194_303),
        ];
        for (bytes, len) in cases {
            assert_eq!(compact_len(&mut &bytes[..]).await.unwrap(), len);
            assert_eq!(compact(len), bytes);
        }
    }

    #[tokio::test]
    async fn fill_paints_the_whole_rect() {
        let screen = screen(4, 2);
        paint(
            &mut Tight::default(),
            &screen,
            Rect::new(1, 0, 2, 2),
            &[0x80, 1, 2, 3],
        )
        .await;
        assert_eq!(
            pixels(&screen, 1, 0, 4),
            [
                [0, 0, 0, 255],
                [1, 2, 3, 255],
                [1, 2, 3, 255],
                [0, 0, 0, 255]
            ]
        );
    }

    #[tokio::test]
    async fn short_copy_data_is_sent_uncompressed() {
        let screen = screen(2, 1);
        paint(
            &mut Tight::default(),
            &screen,
            Rect::new(0, 0, 2, 1),
            &[[0].as_slice(), &A, &B].concat(),
        )
        .await;
        assert_eq!(pixels(&screen, 0, 0, 2), [rgba(A), rgba(B)]);
    }

    #[tokio::test]
    async fn streams_persist_independently_until_reset() {
        let screen = screen(4, 1);
        let rect = Rect::new(0, 0, 4, 1);
        let mut tight = Tight::default();
        let (mut first, mut second) = (zlib(), zlib());
        let row = |p: [u8; 3]| [p; 4].concat();

        paint(
            &mut tight,
            &screen,
            rect,
            &[vec![0x00], zipped(&mut first, &row(A))].concat(),
        )
        .await;
        paint(
            &mut tight,
            &screen,
            rect,
            &[vec![0x10], zipped(&mut second, &row(B))].concat(),
        )
        .await;
        paint(
            &mut tight,
            &screen,
            rect,
            &[vec![0x00], zipped(&mut first, &row(C))].concat(),
        )
        .await;
        assert_eq!(pixels(&screen, 0, 0, 4), [rgba(C); 4]);

        let body = [vec![0x01], zipped(&mut zlib(), &row(B))].concat();
        paint(&mut tight, &screen, rect, &body).await;
        assert_eq!(pixels(&screen, 0, 0, 4), [rgba(B); 4]);

        let mut stale = Tight::default();
        paint(
            &mut stale,
            &screen,
            rect,
            &[vec![0x00], zipped(&mut zlib(), &row(A))].concat(),
        )
        .await;
        let error = stale
            .read(
                &mut &[vec![0x00], zipped(&mut zlib(), &row(A))].concat()[..],
                &screen,
                rect,
            )
            .await;
        assert!(matches!(error, Err(DesktopError::Protocol(_))));
    }

    #[tokio::test]
    async fn two_colour_palettes_pack_one_bit_per_pixel_with_row_padding() {
        let screen = screen(3, 2);
        let body = [[0x40, 1, 1].as_slice(), &A, &B, &[0b1010_0000, 0b0100_0000]].concat();
        paint(&mut Tight::default(), &screen, Rect::new(0, 0, 3, 2), &body).await;
        assert_eq!(pixels(&screen, 0, 0, 3), [rgba(B), rgba(A), rgba(B)]);
        assert_eq!(pixels(&screen, 1, 0, 3), [rgba(A), rgba(B), rgba(A)]);
    }

    #[tokio::test]
    async fn larger_palettes_use_a_byte_per_pixel() {
        let screen = screen(2, 2);
        let body = [[0x40, 1, 2].as_slice(), &A, &B, &C, &[2, 0, 1, 2]].concat();
        paint(&mut Tight::default(), &screen, Rect::new(0, 0, 2, 2), &body).await;
        assert_eq!(pixels(&screen, 0, 0, 2), [rgba(C), rgba(A)]);
        assert_eq!(pixels(&screen, 1, 0, 2), [rgba(B), rgba(C)]);
    }

    #[tokio::test]
    async fn gradient_adds_the_clamped_prediction() {
        let screen = screen(2, 2);
        let deltas = [10, 20, 30, 190, 30, 30, 90, 60, 60, 6, 152, 143];
        let body = [vec![0x40, 2], zipped(&mut zlib(), &deltas)].concat();
        paint(&mut Tight::default(), &screen, Rect::new(0, 0, 2, 2), &body).await;
        assert_eq!(
            pixels(&screen, 0, 0, 2),
            [[10, 20, 30, 255], [200, 50, 60, 255]]
        );
        assert_eq!(
            pixels(&screen, 1, 0, 2),
            [[100, 80, 90, 255], [5, 6, 7, 255]]
        );
    }

    fn segment(marker: u8, body: &[u8]) -> Vec<u8> {
        [
            &[0xff, marker],
            &(body.len() as u16 + 2).to_be_bytes()[..],
            body,
        ]
        .concat()
    }

    fn solid_8x8_jpeg() -> Vec<u8> {
        let mut dc_lengths = [0; 16];
        dc_lengths[1] = 2;
        let mut ac_lengths = [0; 16];
        ac_lengths[1] = 1;
        [
            vec![0xff, 0xd8],
            segment(0xdb, &[[0].as_slice(), &[1; 64]].concat()),
            segment(
                0xc0,
                &[8, 0, 8, 0, 8, 3, 1, 0x11, 0, 2, 0x11, 0, 3, 0x11, 0],
            ),
            segment(0xc4, &[[0x00].as_slice(), &dc_lengths, &[6, 9]].concat()),
            segment(0xc4, &[[0x10].as_slice(), &ac_lengths, &[0]].concat()),
            segment(0xda, &[3, 1, 0, 2, 0, 3, 0, 0, 63, 0]),
            // DC-only blocks: Y -32, Cb -336, Cr 432 (YCbCr 124, 86, 182 = RGB 200, 100, 50).
            vec![0x1f, 0x15, 0x78, 0xec, 0x0f, 0xff, 0xd9],
        ]
        .concat()
    }

    #[tokio::test]
    async fn jpeg_rects_decode_to_rgb() {
        let screen = screen(8, 8);
        let jpeg = solid_8x8_jpeg();
        let body = [vec![0x90], compact(jpeg.len()), jpeg].concat();
        paint(&mut Tight::default(), &screen, Rect::new(0, 0, 8, 8), &body).await;
        for pixel in pixels(&screen, 7, 0, 8) {
            let close = |got: u8, want: u8| got.abs_diff(want) <= 3;
            assert!(
                close(pixel[0], 200) && close(pixel[1], 100) && close(pixel[2], 50),
                "{pixel:?}"
            );
            assert_eq!(pixel[3], 255);
        }
    }

    #[tokio::test]
    async fn a_jpeg_of_another_size_is_rejected() {
        let jpeg = solid_8x8_jpeg();
        let body = [vec![0x90], compact(jpeg.len()), jpeg].concat();
        assert!(matches!(
            fails(Rect::new(0, 0, 4, 4), &body).await,
            DesktopError::Protocol(_)
        ));
    }

    #[tokio::test]
    async fn rejects_png_unknown_filters_and_bad_palette_indices() {
        let rect = Rect::new(0, 0, 2, 1);
        assert!(matches!(
            fails(rect, &[0xa0]).await,
            DesktopError::Unsupported(_)
        ));
        assert!(matches!(
            fails(rect, &[0x40, 3]).await,
            DesktopError::Protocol(_)
        ));
        let bad_index = [[0x40, 1, 2].as_slice(), &A, &B, &C, &[0, 3]].concat();
        assert!(matches!(
            fails(rect, &bad_index).await,
            DesktopError::Protocol(_)
        ));
    }
}
