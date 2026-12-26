#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Hash)]
pub struct Rect {
    pub x: u16,
    pub y: u16,
    pub w: u16,
    pub h: u16,
}

impl Rect {
    pub const fn new(x: u16, y: u16, w: u16, h: u16) -> Self {
        Self { x, y, w, h }
    }

    pub fn is_empty(&self) -> bool {
        self.w == 0 || self.h == 0
    }

    pub fn area(&self) -> usize {
        usize::from(self.w) * usize::from(self.h)
    }

    fn right(&self) -> u32 {
        u32::from(self.x) + u32::from(self.w)
    }

    fn bottom(&self) -> u32 {
        u32::from(self.y) + u32::from(self.h)
    }

    pub(crate) fn clip(&self, width: u16, height: u16) -> Option<Rect> {
        let w = self
            .right()
            .min(u32::from(width))
            .checked_sub(u32::from(self.x))?;
        let h = self
            .bottom()
            .min(u32::from(height))
            .checked_sub(u32::from(self.y))?;
        let clipped = Rect::new(self.x, self.y, saturate(w), saturate(h));
        (!clipped.is_empty()).then_some(clipped)
    }

    pub(crate) fn touches(&self, other: &Rect) -> bool {
        u32::from(self.x) <= other.right()
            && u32::from(other.x) <= self.right()
            && u32::from(self.y) <= other.bottom()
            && u32::from(other.y) <= self.bottom()
    }

    pub(crate) fn union(&self, other: &Rect) -> Rect {
        let (x, y) = (self.x.min(other.x), self.y.min(other.y));
        let right = self.right().max(other.right());
        let bottom = self.bottom().max(other.bottom());
        Rect::new(
            x,
            y,
            saturate(right - u32::from(x)),
            saturate(bottom - u32::from(y)),
        )
    }
}

fn saturate(value: u32) -> u16 {
    u16::try_from(value).unwrap_or(u16::MAX)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn clips_to_the_surface() {
        assert_eq!(
            Rect::new(2, 1, 10, 10).clip(5, 4),
            Some(Rect::new(2, 1, 3, 3))
        );
        assert_eq!(Rect::new(5, 0, 2, 2).clip(5, 4), None);
        assert_eq!(Rect::new(0, 0, 0, 2).clip(5, 4), None);
    }

    #[test]
    fn touching_and_overlapping_rects_union() {
        let a = Rect::new(0, 0, 10, 10);
        assert!(a.touches(&Rect::new(10, 0, 5, 5)));
        assert!(a.touches(&Rect::new(5, 5, 10, 10)));
        assert!(!a.touches(&Rect::new(11, 0, 5, 5)));
        assert_eq!(a.union(&Rect::new(10, 2, 5, 20)), Rect::new(0, 0, 15, 22));
    }
}
