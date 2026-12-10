use crate::DesktopError;
use flate2::{Decompress, FlushDecompress};

pub(super) fn invalid(encoding: &str, what: &str) -> DesktopError {
    DesktopError::Protocol(format!("invalid {encoding} data: {what}"))
}

pub(super) fn rgb(bytes: &[u8]) -> [u8; 4] {
    [bytes[0], bytes[1], bytes[2], 255]
}

pub(super) fn opaque(rgbx: &mut [u8]) {
    for pixel in rgbx.chunks_exact_mut(4) {
        pixel[3] = 255;
    }
}

pub(super) fn inflate(
    stream: &mut Decompress,
    input: &[u8],
    out: &mut Vec<u8>,
    limit: usize,
    encoding: &str,
) -> Result<(), DesktopError> {
    out.clear();
    let mut used = 0;
    loop {
        out.reserve(64 * 1024);
        let (read, written) = (stream.total_in(), stream.total_out());
        stream
            .decompress_vec(&input[used..], out, FlushDecompress::Sync)
            .map_err(|e| invalid(encoding, &e.to_string()))?;
        used += (stream.total_in() - read) as usize;
        if out.len() > limit {
            return Err(invalid(encoding, "more pixels than the rectangle holds"));
        }
        let stalled = (stream.total_in(), stream.total_out()) == (read, written);
        if used == input.len() && (stalled || out.len() < out.capacity()) {
            return Ok(());
        }
        if stalled {
            return Err(invalid(encoding, "the compressed stream stalled"));
        }
    }
}

pub(super) struct Reader<'a> {
    data: &'a [u8],
    at: usize,
    encoding: &'static str,
}

impl<'a> Reader<'a> {
    pub(super) fn new(data: &'a [u8], encoding: &'static str) -> Self {
        Self {
            data,
            at: 0,
            encoding,
        }
    }

    pub(super) fn invalid(&self, what: &str) -> DesktopError {
        invalid(self.encoding, what)
    }

    pub(super) fn take(&mut self, len: usize) -> Result<&'a [u8], DesktopError> {
        let bytes = self
            .data
            .get(self.at..self.at + len)
            .ok_or_else(|| self.invalid("the data ended inside a rectangle"))?;
        self.at += len;
        Ok(bytes)
    }

    pub(super) fn u8(&mut self) -> Result<u8, DesktopError> {
        Ok(self.take(1)?[0])
    }

    pub(super) fn pixel(&mut self) -> Result<[u8; 4], DesktopError> {
        Ok(rgb(self.take(3)?))
    }

    pub(super) fn palette(&mut self, size: usize) -> Result<Vec<[u8; 4]>, DesktopError> {
        (0..size).map(|_| self.pixel()).collect()
    }

    pub(super) fn entry(&self, palette: &[[u8; 4]], index: u8) -> Result<[u8; 4], DesktopError> {
        palette
            .get(usize::from(index))
            .copied()
            .ok_or_else(|| self.invalid("palette index out of range"))
    }

    pub(super) fn packed(
        &mut self,
        palette: &[[u8; 4]],
        bits: usize,
        width: usize,
        height: u16,
        out: &mut Vec<u8>,
    ) -> Result<(), DesktopError> {
        let mask = u8::MAX >> (8 - bits);
        for _ in 0..height {
            let row = self.take((width * bits).div_ceil(8))?;
            for x in 0..width {
                let bit = x * bits;
                let index = (row[bit / 8] >> (8 - bits - bit % 8)) & mask;
                out.extend_from_slice(&self.entry(palette, index)?);
            }
        }
        Ok(())
    }
}

#[cfg(test)]
pub(super) mod tests {
    use crate::testing::recorder;
    use crate::{Framebuffer, Screen, Surface};

    pub(in crate::vnc) fn screen(width: u16, height: u16) -> Screen<Framebuffer> {
        Screen::new(Framebuffer::new(width, height), recorder().0)
    }

    pub(in crate::vnc) fn pixels(
        screen: &Screen<Framebuffer>,
        y: u16,
        x0: u16,
        x1: u16,
    ) -> Vec<[u8; 4]> {
        screen.with(|fb| {
            fb.rgba_row(y, x0, x1)
                .chunks_exact(4)
                .map(|p| [p[0], p[1], p[2], p[3]])
                .collect()
        })
    }
}
