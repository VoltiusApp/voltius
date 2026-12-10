use crate::Rect;

pub trait Surface: Send + 'static {
    fn size(&self) -> (u16, u16);
    fn rgba_row(&self, y: u16, x0: u16, x1: u16) -> &[u8];
}

const OPAQUE_BLACK: [u8; 4] = [0, 0, 0, 255];

pub struct Framebuffer {
    width: u16,
    height: u16,
    data: Vec<u8>,
}

impl Framebuffer {
    pub fn new(width: u16, height: u16) -> Self {
        let pixels = usize::from(width) * usize::from(height);
        Self {
            width,
            height,
            data: OPAQUE_BLACK.repeat(pixels),
        }
    }

    pub fn resize(&mut self, width: u16, height: u16) {
        *self = Self::new(width, height);
    }

    pub fn put_rgba(&mut self, rect: Rect, rgba: &[u8]) {
        let Some(clip) = rect.clip(self.width, self.height) else {
            return;
        };
        let stride = usize::from(rect.w) * 4;
        let len = usize::from(clip.w) * 4;
        for (row, src) in rgba.chunks_exact(stride).take(clip.h.into()).enumerate() {
            let at = self.offset(clip.x, clip.y + row as u16);
            self.data[at..at + len].copy_from_slice(&src[..len]);
        }
    }

    pub fn fill(&mut self, rect: Rect, rgba: [u8; 4]) {
        let Some(clip) = rect.clip(self.width, self.height) else {
            return;
        };
        let len = usize::from(clip.w) * 4;
        for y in clip.y..clip.y + clip.h {
            let at = self.offset(clip.x, y);
            for pixel in self.data[at..at + len].chunks_exact_mut(4) {
                pixel.copy_from_slice(&rgba);
            }
        }
    }

    pub fn copy_rect(&mut self, src_x: u16, src_y: u16, dst: Rect) {
        let Some(dst) = dst.clip(self.width, self.height) else {
            return;
        };
        let Some(src) = Rect::new(src_x, src_y, dst.w, dst.h).clip(self.width, self.height) else {
            return;
        };
        let len = usize::from(src.w) * 4;
        let upward = src.y < dst.y;
        for i in 0..src.h {
            let row = if upward { src.h - 1 - i } else { i };
            let from = self.offset(src.x, src.y + row);
            let to = self.offset(dst.x, dst.y + row);
            self.data.copy_within(from..from + len, to);
        }
    }

    fn offset(&self, x: u16, y: u16) -> usize {
        (usize::from(y) * usize::from(self.width) + usize::from(x)) * 4
    }
}

impl Surface for Framebuffer {
    fn size(&self) -> (u16, u16) {
        (self.width, self.height)
    }

    fn rgba_row(&self, y: u16, x0: u16, x1: u16) -> &[u8] {
        &self.data[self.offset(x0, y)..self.offset(x1, y)]
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn numbered(width: u16, height: u16) -> Framebuffer {
        let mut fb = Framebuffer::new(width, height);
        let pixels: Vec<u8> = (0..width * height)
            .flat_map(|i| [i as u8, 0, 0, 255])
            .collect();
        fb.put_rgba(Rect::new(0, 0, width, height), &pixels);
        fb
    }

    fn reds(fb: &Framebuffer, y: u16) -> Vec<u8> {
        let (width, _) = fb.size();
        fb.rgba_row(y, 0, width)
            .iter()
            .step_by(4)
            .copied()
            .collect()
    }

    #[test]
    fn starts_opaque_black() {
        let fb = Framebuffer::new(2, 1);
        assert_eq!(fb.rgba_row(0, 0, 2), [0, 0, 0, 255, 0, 0, 0, 255]);
    }

    #[test]
    fn put_clips_at_the_edges() {
        let mut fb = Framebuffer::new(3, 2);
        let pixels: Vec<u8> = (1..=4).flat_map(|i| [i, 0, 0, 255]).collect();
        fb.put_rgba(Rect::new(2, 1, 2, 2), &pixels);
        assert_eq!(reds(&fb, 0), [0, 0, 0]);
        assert_eq!(reds(&fb, 1), [0, 0, 1]);
    }

    #[test]
    fn fill_paints_the_rect() {
        let mut fb = Framebuffer::new(3, 2);
        fb.fill(Rect::new(1, 0, 5, 1), [9, 8, 7, 255]);
        assert_eq!(
            fb.rgba_row(0, 0, 3),
            [0, 0, 0, 255, 9, 8, 7, 255, 9, 8, 7, 255]
        );
        assert_eq!(reds(&fb, 1), [0, 0, 0]);
    }

    #[test]
    fn copy_rect_handles_overlap_downward_and_right() {
        let mut fb = numbered(4, 3);
        fb.copy_rect(0, 0, Rect::new(1, 1, 3, 2));
        assert_eq!(reds(&fb, 0), [0, 1, 2, 3]);
        assert_eq!(reds(&fb, 1), [4, 0, 1, 2]);
        assert_eq!(reds(&fb, 2), [8, 4, 5, 6]);
    }

    #[test]
    fn copy_rect_handles_overlap_upward_and_left() {
        let mut fb = numbered(4, 3);
        fb.copy_rect(1, 1, Rect::new(0, 0, 3, 2));
        assert_eq!(reds(&fb, 0), [5, 6, 7, 3]);
        assert_eq!(reds(&fb, 1), [9, 10, 11, 7]);
        assert_eq!(reds(&fb, 2), [8, 9, 10, 11]);
    }

    #[test]
    fn resize_resets_to_black() {
        let mut fb = numbered(2, 2);
        fb.resize(3, 1);
        assert_eq!(fb.size(), (3, 1));
        assert_eq!(reds(&fb, 0), [0, 0, 0]);
    }
}
