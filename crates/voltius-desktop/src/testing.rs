use crate::{FrameSink, Rect, ServerEvent};
use std::sync::Arc;
use tokio::sync::mpsc::{unbounded_channel, UnboundedReceiver, UnboundedSender};

pub(crate) struct Recorder {
    frames: UnboundedSender<Vec<u8>>,
    events: UnboundedSender<ServerEvent>,
}

pub(crate) struct Recorded {
    pub(crate) frames: UnboundedReceiver<Vec<u8>>,
    pub(crate) events: UnboundedReceiver<ServerEvent>,
}

impl FrameSink for Recorder {
    fn frame(&self, bytes: Vec<u8>) {
        let _ = self.frames.send(bytes);
    }

    fn event(&self, event: ServerEvent) {
        let _ = self.events.send(event);
    }
}

pub(crate) fn recorder() -> (Arc<Recorder>, Recorded) {
    let (frames, frames_rx) = unbounded_channel();
    let (events, events_rx) = unbounded_channel();
    (
        Arc::new(Recorder { frames, events }),
        Recorded {
            frames: frames_rx,
            events: events_rx,
        },
    )
}

pub(crate) fn parse_frame(bytes: &[u8]) -> Vec<(Rect, Vec<u8>)> {
    let u16_at = |at: usize| u16::from_le_bytes([bytes[at], bytes[at + 1]]);
    assert_eq!(bytes[0], 0);
    let mut at = 7;
    let mut rects = Vec::new();
    for _ in 0..u16_at(5) {
        let rect = Rect::new(u16_at(at), u16_at(at + 2), u16_at(at + 4), u16_at(at + 6));
        at += 8;
        let len = rect.area() * 4;
        rects.push((rect, bytes[at..at + len].to_vec()));
        at += len;
    }
    assert_eq!(at, bytes.len());
    rects
}
