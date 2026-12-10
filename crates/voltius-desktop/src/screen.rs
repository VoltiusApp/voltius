use crate::{Rect, ServerEvent, Surface};
use std::mem;
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use tokio::sync::watch;

pub trait FrameSink: Send + Sync + 'static {
    fn frame(&self, bytes: Vec<u8>);
    fn event(&self, event: ServerEvent);
}

pub struct Screen<S: Surface> {
    inner: Arc<Inner<S>>,
}

struct Inner<S> {
    surface: Mutex<S>,
    pacing: Mutex<Pacing>,
    ready: watch::Sender<bool>,
    visible: watch::Sender<bool>,
    sink: Arc<dyn FrameSink>,
}

#[derive(Default)]
struct Pacing {
    open: Damage,
    flushed: Damage,
    in_flight: bool,
    hidden: bool,
}

impl<S: Surface> Clone for Screen<S> {
    fn clone(&self) -> Self {
        Self {
            inner: self.inner.clone(),
        }
    }
}

impl<S: Surface> Screen<S> {
    pub fn new(surface: S, sink: Arc<dyn FrameSink>) -> Self {
        Self {
            inner: Arc::new(Inner {
                surface: Mutex::new(surface),
                pacing: Mutex::default(),
                ready: watch::Sender::new(true),
                visible: watch::Sender::new(true),
                sink,
            }),
        }
    }

    pub fn with<R>(&self, f: impl FnOnce(&mut S) -> R) -> R {
        f(&mut lock(&self.inner.surface))
    }

    pub fn damage(&self, rect: Rect) {
        lock(&self.inner.pacing).open.add(rect);
    }

    pub fn flush(&self) {
        self.pace(|pacing| {
            let open = mem::take(&mut pacing.open);
            pacing.flushed.extend(open);
        });
    }

    pub fn ack(&self) {
        self.pace(|pacing| pacing.in_flight = false);
    }

    pub fn set_visible(&self, visible: bool) {
        self.inner.visible.send_replace(visible);
        self.pace(|pacing| pacing.hidden = !visible);
    }

    pub fn visibility(&self) -> watch::Receiver<bool> {
        self.inner.visible.subscribe()
    }

    pub fn event(&self, event: ServerEvent) {
        if let ServerEvent::Resized { width, height } = event {
            self.damage(Rect::new(0, 0, width, height));
        }
        self.inner.sink.event(event);
    }

    pub async fn ready(&self) {
        let mut ready = self.inner.ready.subscribe();
        let _ = ready.wait_for(|ready| *ready).await;
    }

    fn pace(&self, change: impl FnOnce(&mut Pacing)) {
        let due = {
            let mut pacing = lock(&self.inner.pacing);
            change(&mut pacing);
            let due = (!pacing.in_flight && !pacing.hidden && !pacing.flushed.0.is_empty())
                .then(|| mem::take(&mut pacing.flushed));
            pacing.in_flight |= due.is_some();
            self.inner
                .ready
                .send_replace(!pacing.in_flight && !pacing.hidden);
            due
        };
        let Some(due) = due else { return };
        let frame = encode(&*lock(&self.inner.surface), &due.0);
        match frame {
            Some(frame) => self.inner.sink.frame(frame),
            None => self.ack(),
        }
    }
}

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(PoisonError::into_inner)
}

const MAX_RECTS: usize = 16;

#[derive(Default)]
struct Damage(Vec<Rect>);

impl Damage {
    fn add(&mut self, rect: Rect) {
        if rect.is_empty() {
            return;
        }
        let mut merged = rect;
        while let Some(i) = self.0.iter().position(|r| r.touches(&merged)) {
            merged = merged.union(&self.0.swap_remove(i));
        }
        self.0.push(merged);
        if self.0.len() > MAX_RECTS {
            let bounds = self.0.iter().fold(merged, |all, r| all.union(r));
            self.0 = vec![bounds];
        }
    }

    fn extend(&mut self, other: Damage) {
        for rect in other.0 {
            self.add(rect);
        }
    }
}

fn encode<S: Surface>(surface: &S, damage: &[Rect]) -> Option<Vec<u8>> {
    let (width, height) = surface.size();
    let rects: Vec<Rect> = damage
        .iter()
        .filter_map(|r| r.clip(width, height))
        .collect();
    if rects.is_empty() {
        return None;
    }
    let size = 7 + rects.iter().map(|r| 8 + r.area() * 4).sum::<usize>();
    let mut out = Vec::with_capacity(size);
    out.push(0);
    for value in [width, height, rects.len() as u16] {
        out.extend_from_slice(&value.to_le_bytes());
    }
    for rect in &rects {
        for value in [rect.x, rect.y, rect.w, rect.h] {
            out.extend_from_slice(&value.to_le_bytes());
        }
        for y in rect.y..rect.y + rect.h {
            out.extend_from_slice(surface.rgba_row(y, rect.x, rect.x + rect.w));
        }
    }
    Some(out)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testing::{parse_frame, recorder, Recorded};
    use crate::Framebuffer;
    use futures_util::FutureExt;

    fn screen(width: u16, height: u16) -> (Screen<Framebuffer>, Recorded) {
        let (sink, recorded) = recorder();
        (Screen::new(Framebuffer::new(width, height), sink), recorded)
    }

    fn rects(recorded: &mut Recorded) -> Vec<Rect> {
        let frame = recorded.frames.try_recv().expect("a frame");
        parse_frame(&frame).into_iter().map(|(r, _)| r).collect()
    }

    fn is_ready(screen: &Screen<Framebuffer>) -> bool {
        screen.ready().now_or_never().is_some()
    }

    #[test]
    fn merges_touching_rects_and_keeps_separate_ones() {
        let mut damage = Damage::default();
        damage.add(Rect::new(0, 0, 10, 10));
        damage.add(Rect::new(10, 0, 10, 10));
        damage.add(Rect::new(50, 50, 5, 5));
        damage.add(Rect::new(0, 0, 0, 0));
        assert_eq!(damage.0, [Rect::new(0, 0, 20, 10), Rect::new(50, 50, 5, 5)]);
    }

    #[test]
    fn a_rect_bridging_two_merges_all_three() {
        let mut damage = Damage::default();
        damage.add(Rect::new(0, 0, 2, 2));
        damage.add(Rect::new(10, 0, 2, 2));
        damage.add(Rect::new(1, 0, 10, 1));
        assert_eq!(damage.0, [Rect::new(0, 0, 12, 2)]);
    }

    #[test]
    fn collapses_to_the_bounding_box_past_sixteen_rects() {
        let mut damage = Damage::default();
        for i in 0..16 {
            damage.add(Rect::new(i * 4, 0, 1, 1));
        }
        assert_eq!(damage.0.len(), 16);
        damage.add(Rect::new(100, 7, 2, 3));
        assert_eq!(damage.0, [Rect::new(0, 0, 102, 10)]);
    }

    #[test]
    fn encodes_clipped_rects_little_endian() {
        let mut fb = Framebuffer::new(3, 2);
        fb.fill(Rect::new(2, 1, 1, 1), [1, 2, 3, 255]);
        assert_eq!(encode(&fb, &[Rect::new(5, 0, 1, 1)]), None);
        let frame = encode(&fb, &[Rect::new(2, 1, 4, 4)]).unwrap();
        assert_eq!(
            frame,
            [0, 3, 0, 2, 0, 1, 0, 2, 0, 1, 0, 1, 0, 1, 0, 1, 2, 3, 255]
        );
        assert_eq!(
            parse_frame(&frame),
            [(Rect::new(2, 1, 1, 1), vec![1, 2, 3, 255])]
        );
    }

    #[test]
    fn sends_one_frame_at_a_time() {
        let (screen, mut recorded) = screen(100, 100);
        screen.damage(Rect::new(0, 0, 10, 10));
        assert!(recorded.frames.try_recv().is_err());
        screen.flush();
        assert_eq!(rects(&mut recorded), [Rect::new(0, 0, 10, 10)]);
        assert!(!is_ready(&screen));

        screen.damage(Rect::new(20, 20, 5, 5));
        screen.flush();
        screen.damage(Rect::new(25, 20, 5, 5));
        screen.flush();
        assert!(recorded.frames.try_recv().is_err());

        screen.ack();
        assert_eq!(rects(&mut recorded), [Rect::new(20, 20, 10, 5)]);
        screen.ack();
        assert!(recorded.frames.try_recv().is_err());
        assert!(is_ready(&screen));
    }

    #[test]
    fn unflushed_damage_waits_for_the_next_flush() {
        let (screen, mut recorded) = screen(100, 100);
        screen.damage(Rect::new(0, 0, 1, 1));
        screen.flush();
        screen.damage(Rect::new(50, 50, 1, 1));
        screen.ack();
        assert!(recorded.frames.try_recv().is_ok());
        assert!(recorded.frames.try_recv().is_err());
        assert!(is_ready(&screen));
        screen.flush();
        assert_eq!(rects(&mut recorded), [Rect::new(50, 50, 1, 1)]);
    }

    #[test]
    fn hidden_screen_accumulates_until_shown() {
        let (screen, mut recorded) = screen(100, 100);
        screen.set_visible(false);
        assert!(!is_ready(&screen));
        screen.damage(Rect::new(0, 0, 4, 4));
        screen.flush();
        screen.damage(Rect::new(4, 0, 4, 4));
        screen.flush();
        assert!(recorded.frames.try_recv().is_err());

        screen.set_visible(true);
        assert_eq!(rects(&mut recorded), [Rect::new(0, 0, 8, 4)]);
        assert!(!is_ready(&screen));
        screen.ack();
        assert!(is_ready(&screen));
    }

    #[test]
    fn visibility_changes_reach_subscribers() {
        let (screen, _recorded) = screen(10, 10);
        let mut visible = screen.visibility();
        assert!(*visible.borrow_and_update());
        screen.set_visible(false);
        assert!(visible.has_changed().unwrap());
        assert!(!*visible.borrow_and_update());
    }

    #[test]
    fn resize_forwards_the_event_and_sends_the_whole_screen() {
        let (screen, mut recorded) = screen(10, 10);
        screen.set_visible(false);
        screen.damage(Rect::new(1, 1, 1, 1));
        screen.with(|fb| fb.resize(20, 5));
        screen.event(ServerEvent::Resized {
            width: 20,
            height: 5,
        });
        screen.flush();
        assert_eq!(
            recorded.events.try_recv().unwrap(),
            ServerEvent::Resized {
                width: 20,
                height: 5
            }
        );
        screen.set_visible(true);
        let frame = recorded.frames.try_recv().expect("a frame");
        assert_eq!(frame[1..5], [20, 0, 5, 0]);
        assert_eq!(parse_frame(&frame)[0].0, Rect::new(0, 0, 20, 5));
    }

    #[test]
    fn damage_clipped_away_sends_nothing_and_stays_ready() {
        let (screen, mut recorded) = screen(10, 10);
        screen.damage(Rect::new(50, 50, 5, 5));
        screen.flush();
        assert!(recorded.frames.try_recv().is_err());
        assert!(is_ready(&screen));
    }

    #[tokio::test]
    async fn ready_wakes_on_ack() {
        let (screen, _recorded) = screen(10, 10);
        screen.damage(Rect::new(0, 0, 1, 1));
        screen.flush();
        let waiter = tokio::spawn({
            let screen = screen.clone();
            async move { screen.ready().await }
        });
        tokio::task::yield_now().await;
        assert!(!waiter.is_finished());
        screen.ack();
        tokio::time::timeout(std::time::Duration::from_secs(5), waiter)
            .await
            .unwrap()
            .unwrap();
    }
}
