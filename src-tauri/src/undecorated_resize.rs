// Tauri's `unstable` feature builds every webview as a child, which skips its own
// Linux resize inset for undecorated windows, so the webview gets it here.
use gtk::gdk::{self, CursorType, EventMask, WindowEdge};
use gtk::glib::Propagation;
use gtk::prelude::*;
use tauri::{Runtime, WebviewWindow};

const INSET: i32 = 5;

pub fn attach<R: Runtime>(window: &WebviewWindow<R>) -> tauri::Result<()> {
    window.with_webview(|view| {
        let view = view.inner();
        view.add_events(EventMask::POINTER_MOTION_MASK | EventMask::BUTTON_PRESS_MASK);
        view.connect_motion_notify_event(|view, event| {
            let Some((_, edge)) = hit(view, event.root()) else {
                return Propagation::Proceed;
            };
            if let Some(target) = view.window() {
                let cursor = gdk::Cursor::for_display(&target.display(), cursor_for(edge));
                target.set_cursor(cursor.as_ref());
            }
            Propagation::Stop
        });
        view.connect_button_press_event(|view, event| {
            if event.button() != 1 {
                return Propagation::Proceed;
            }
            let Some((toplevel, edge)) = hit(view, event.root()) else {
                return Propagation::Proceed;
            };
            let (x, y) = event.root();
            toplevel.begin_resize_drag(edge, 1, x as i32, y as i32, event.time());
            Propagation::Stop
        });
    })
}

fn hit(view: &webkit2gtk::WebView, (x, y): (f64, f64)) -> Option<(gdk::Window, WindowEdge)> {
    let toplevel = view.toplevel()?.downcast::<gtk::Window>().ok()?;
    if toplevel.is_decorated() || !toplevel.is_resizable() || toplevel.is_maximized() {
        return None;
    }
    let window = toplevel.window()?;
    let (left, top) = window.position();
    let edge = edge_at(
        x - f64::from(left),
        y - f64::from(top),
        f64::from(window.width()),
        f64::from(window.height()),
        f64::from(window.scale_factor() * INSET),
    )?;
    Some((window, edge))
}

fn edge_at(x: f64, y: f64, width: f64, height: f64, border: f64) -> Option<WindowEdge> {
    let west = x < border;
    let east = x >= width - border;
    let north = y < border;
    let south = y >= height - border;
    Some(match (north, south, west, east) {
        (true, false, true, false) => WindowEdge::NorthWest,
        (true, false, false, true) => WindowEdge::NorthEast,
        (false, true, true, false) => WindowEdge::SouthWest,
        (false, true, false, true) => WindowEdge::SouthEast,
        (true, false, false, false) => WindowEdge::North,
        (false, true, false, false) => WindowEdge::South,
        (false, false, true, false) => WindowEdge::West,
        (false, false, false, true) => WindowEdge::East,
        _ => return None,
    })
}

fn cursor_for(edge: WindowEdge) -> CursorType {
    match edge {
        WindowEdge::NorthWest => CursorType::TopLeftCorner,
        WindowEdge::NorthEast => CursorType::TopRightCorner,
        WindowEdge::SouthWest => CursorType::BottomLeftCorner,
        WindowEdge::SouthEast => CursorType::BottomRightCorner,
        WindowEdge::North => CursorType::TopSide,
        WindowEdge::South => CursorType::BottomSide,
        WindowEdge::West => CursorType::LeftSide,
        _ => CursorType::RightSide,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn at(x: f64, y: f64) -> Option<WindowEdge> {
        edge_at(x, y, 1200.0, 800.0, 5.0)
    }

    #[test]
    fn edges_and_corners_resize() {
        assert_eq!(at(1198.0, 400.0), Some(WindowEdge::East));
        assert_eq!(at(0.0, 400.0), Some(WindowEdge::West));
        assert_eq!(at(600.0, 2.0), Some(WindowEdge::North));
        assert_eq!(at(600.0, 799.0), Some(WindowEdge::South));
        assert_eq!(at(1199.0, 799.0), Some(WindowEdge::SouthEast));
        assert_eq!(at(1.0, 1.0), Some(WindowEdge::NorthWest));
    }

    #[test]
    fn interior_is_left_to_the_page() {
        assert_eq!(at(600.0, 400.0), None);
        assert_eq!(at(5.0, 400.0), None);
        assert_eq!(at(1194.0, 794.0), None);
    }
}
