use tauri::plugin::TauriPlugin;
use tauri::{AppHandle, Manager, PhysicalPosition, PhysicalSize, Runtime, WebviewWindow};
use tauri_plugin_window_state::{StateFlags, WindowExt};

const LABEL: &str = "main";
const TITLE_BAR_HEIGHT: i32 = 32;
const MIN_GRAB_WIDTH: i32 = 64;

// No VISIBLE: the quit flow hides the window before exiting, which would save it as hidden.
fn tracked_state() -> StateFlags {
    StateFlags::SIZE | StateFlags::POSITION | StateFlags::MAXIMIZED
}

pub fn state_plugin<R: Runtime>() -> TauriPlugin<R> {
    tauri_plugin_window_state::Builder::new()
        .with_state_flags(tracked_state())
        .with_filter(|label| label == LABEL)
        .skip_initial_state(LABEL)
        .build()
}

pub fn restore_and_show<R: Runtime>(app: &AppHandle<R>) {
    let Some(window) = app.get_webview_window(LABEL) else {
        return;
    };
    if let Err(e) = window.restore_state(tracked_state()) {
        log::warn!("restoring the main window state failed: {e}");
    }
    if let Err(e) = keep_on_screen(&window) {
        log::warn!("placing the main window on screen failed: {e}");
    }
    let _ = window.show();
    let _ = window.set_focus();
}

fn keep_on_screen<R: Runtime>(window: &WebviewWindow<R>) -> tauri::Result<()> {
    if window.is_maximized()? {
        return Ok(());
    }
    let primary = window.primary_monitor()?;
    let areas: Vec<Rect> = primary
        .iter()
        .chain(window.available_monitors()?.iter())
        .map(|m| Rect::from(*m.work_area()))
        .collect();
    let position = window.outer_position()?;
    let size = window.outer_size()?;
    let current = Rect {
        x: position.x,
        y: position.y,
        width: size.width,
        height: size.height,
    };
    if let Some(fixed) = placement(current, &areas) {
        let content = crate::terminal_windows::content_size(window)?;
        let without_frame = |target: u32, outer: u32, inner: u32| {
            target.saturating_sub(outer.saturating_sub(inner))
        };
        window.set_size(PhysicalSize::new(
            without_frame(fixed.width, size.width, content.width),
            without_frame(fixed.height, size.height, content.height),
        ))?;
        window.set_position(PhysicalPosition::new(fixed.x, fixed.y))?;
    }
    Ok(())
}

#[cfg(target_os = "macos")]
struct BeforeFullscreen {
    fullscreen: bool,
    maximized: bool,
    bounds: Option<Rect>,
}

#[cfg(target_os = "macos")]
static BEFORE_FULLSCREEN: std::sync::Mutex<BeforeFullscreen> =
    std::sync::Mutex::new(BeforeFullscreen {
        fullscreen: false,
        maximized: false,
        bounds: None,
    });

#[cfg(target_os = "macos")]
pub fn watch_fullscreen(app: &AppHandle) {
    let Some(window) = app.get_webview_window(LABEL) else {
        return;
    };
    let read = {
        let window = window.clone();
        move || -> tauri::Result<()> {
            let fullscreen = window.is_fullscreen()?;
            let mut state = BEFORE_FULLSCREEN.lock().unwrap();
            state.fullscreen = fullscreen;
            if fullscreen || window.is_minimized()? {
                return Ok(());
            }
            state.maximized = window.is_maximized()?;
            if !state.maximized {
                let position = window.outer_position()?;
                let size = crate::terminal_windows::content_size(&window)?;
                state.bounds = Some(Rect {
                    x: position.x,
                    y: position.y,
                    width: size.width,
                    height: size.height,
                });
            }
            Ok(())
        }
    };
    let _ = read();
    window.on_window_event(move |event| {
        if matches!(
            event,
            tauri::WindowEvent::Moved(_) | tauri::WindowEvent::Resized(_)
        ) {
            let _ = read();
        }
    });
}

/// The state plugin has just saved the fullscreen bounds as the normal ones, or skipped the
/// window because a web tab gave it a second webview: write the real ones.
#[cfg(target_os = "macos")]
pub fn correct_saved_bounds(app: &AppHandle) {
    use tauri_plugin_window_state::AppHandleExt;
    let state = BEFORE_FULLSCREEN.lock().unwrap();
    let wrong = state.fullscreen || app.get_webview_window(LABEL).is_none();
    let (true, Some(bounds)) = (wrong, state.bounds) else {
        return;
    };
    let result = app
        .path()
        .app_config_dir()
        .map(|dir| dir.join(app.filename()))
        .map_err(|e| e.to_string())
        .and_then(|path| {
            let saved = std::fs::read_to_string(&path).map_err(|e| e.to_string())?;
            let fixed = with_bounds(&saved, bounds, state.maximized).map_err(|e| e.to_string())?;
            std::fs::write(&path, fixed).map_err(|e| e.to_string())
        });
    if let Err(e) = result {
        log::warn!("saving the window size from before fullscreen failed: {e}");
    }
}

#[cfg(any(test, target_os = "macos"))]
fn with_bounds(saved: &str, bounds: Rect, maximized: bool) -> serde_json::Result<String> {
    let mut saved: serde_json::Value = serde_json::from_str(saved)?;
    if let Some(window) = saved.get_mut(LABEL).and_then(|w| w.as_object_mut()) {
        for (key, value) in [
            ("width", bounds.width.into()),
            ("height", bounds.height.into()),
            ("x", bounds.x.into()),
            ("y", bounds.y.into()),
            ("prev_x", bounds.x.into()),
            ("prev_y", bounds.y.into()),
            ("maximized", maximized.into()),
        ] {
            window.insert(key.into(), value);
        }
    }
    serde_json::to_string_pretty(&saved)
}

#[derive(Clone, Copy, Debug, PartialEq)]
struct Rect {
    x: i32,
    y: i32,
    width: u32,
    height: u32,
}

impl From<tauri::PhysicalRect<i32, u32>> for Rect {
    fn from(r: tauri::PhysicalRect<i32, u32>) -> Self {
        Self {
            x: r.position.x,
            y: r.position.y,
            width: r.size.width,
            height: r.size.height,
        }
    }
}

impl Rect {
    fn right(&self) -> i32 {
        self.x.saturating_add_unsigned(self.width)
    }

    fn bottom(&self) -> i32 {
        self.y.saturating_add_unsigned(self.height)
    }

    fn overlap(&self, other: &Rect) -> (i32, i32) {
        let w = self.right().min(other.right()) - self.x.max(other.x);
        let h = self.bottom().min(other.bottom()) - self.y.max(other.y);
        (w.max(0), h.max(0))
    }

    fn title_bar_reachable_on(&self, area: &Rect) -> bool {
        let grip_y = self.y + TITLE_BAR_HEIGHT / 2;
        let (w, _) = self.overlap(area);
        w >= MIN_GRAB_WIDTH && grip_y >= area.y && grip_y < area.bottom()
    }

    fn fits_in(&self, area: &Rect) -> bool {
        self.width <= area.width && self.height <= area.height
    }
}

/// `None` keeps the window where it is; `areas` lists monitor work areas, primary first.
fn placement(window: Rect, areas: &[Rect]) -> Option<Rect> {
    let shared = |a: &Rect| {
        let (w, h) = window.overlap(a);
        i64::from(w) * i64::from(h)
    };
    let mut target = areas.first()?;
    for area in areas {
        if shared(area) > shared(target) {
            target = area;
        }
    }
    let reachable = areas.iter().any(|a| window.title_bar_reachable_on(a));
    if reachable && window.fits_in(target) {
        return None;
    }
    let width = window.width.min(target.width);
    let height = window.height.min(target.height);
    Some(Rect {
        x: target.x + ((target.width - width) / 2) as i32,
        y: target.y + ((target.height - height) / 2) as i32,
        width,
        height,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    const LAPTOP: Rect = Rect {
        x: 0,
        y: 0,
        width: 1920,
        height: 1040,
    };
    const RIGHT_SCREEN: Rect = Rect {
        x: 1920,
        y: 0,
        width: 2560,
        height: 1400,
    };

    fn win(x: i32, y: i32, width: u32, height: u32) -> Rect {
        Rect {
            x,
            y,
            width,
            height,
        }
    }

    #[test]
    fn replaces_only_the_main_windows_saved_bounds() {
        let saved = r#"{"main":{"width":1920,"height":1080,"x":0,"y":0,"prev_x":5,"prev_y":5,
            "maximized":true,"visible":true},"other":{"width":10}}"#;
        let fixed: serde_json::Value =
            serde_json::from_str(&with_bounds(saved, win(100, -80, 1200, 768), false).unwrap())
                .unwrap();
        assert_eq!(
            fixed,
            serde_json::json!({
                "main": {
                    "width": 1200, "height": 768, "x": 100, "y": -80, "prev_x": 100, "prev_y": -80,
                    "maximized": false, "visible": true
                },
                "other": { "width": 10 }
            })
        );
    }

    #[test]
    fn leaves_a_window_inside_a_screen_alone() {
        assert_eq!(placement(win(100, 80, 1200, 800), &[LAPTOP]), None);
    }

    #[test]
    fn leaves_a_window_on_a_secondary_screen_alone() {
        let areas = [LAPTOP, RIGHT_SCREEN];
        assert_eq!(placement(win(2200, 100, 1600, 1000), &areas), None);
    }

    #[test]
    fn recenters_a_window_left_on_a_disconnected_screen() {
        let fixed = placement(win(2200, 100, 1200, 800), &[LAPTOP]).unwrap();
        assert_eq!(fixed, win(360, 120, 1200, 800));
    }

    #[test]
    fn recenters_a_window_whose_title_bar_is_above_the_screen() {
        let fixed = placement(win(100, -500, 1200, 800), &[LAPTOP]).unwrap();
        assert_eq!(fixed, win(360, 120, 1200, 800));
    }

    #[test]
    fn shrinks_a_window_larger_than_its_screen() {
        let fixed = placement(win(0, 0, 2560, 1400), &[LAPTOP]).unwrap();
        assert_eq!(fixed, LAPTOP);
    }

    #[test]
    fn picks_the_screen_holding_most_of_the_window() {
        let areas = [LAPTOP, RIGHT_SCREEN];
        let fixed = placement(win(1800, -900, 3000, 1000), &areas).unwrap();
        assert_eq!(fixed, win(1920, 200, 2560, 1000));
    }

    #[test]
    fn falls_back_to_the_primary_screen_when_nothing_overlaps() {
        let areas = [RIGHT_SCREEN, LAPTOP];
        let fixed = placement(win(-5000, -5000, 1200, 800), &areas).unwrap();
        assert_eq!(fixed, win(2600, 300, 1200, 800));
    }

    #[test]
    fn no_screens_means_no_change() {
        assert_eq!(placement(win(0, 0, 100, 100), &[]), None);
    }
}
