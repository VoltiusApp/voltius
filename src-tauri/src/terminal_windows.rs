//! Secondary terminal windows share the main webview's JS opener. React can move the
//! existing xterm element into the new document without moving or reopening its PTY.
use serde::{Deserialize, Serialize};
use std::sync::Mutex;
use tauri::webview::NewWindowResponse;
use tauri::{
    Emitter, Manager, Monitor, PhysicalPosition, PhysicalSize, WebviewUrl, WebviewWindow,
    WebviewWindowBuilder, Window,
};
use url::Url;
use uuid::Uuid;

static WINDOW_REQUESTS: std::sync::atomic::AtomicUsize = std::sync::atomic::AtomicUsize::new(0);

pub fn request_window(app: &tauri::AppHandle) {
    WINDOW_REQUESTS.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
    let _ = app.emit_to("main", "workspace-window-requested", ());
}

#[cfg(target_os = "macos")]
const NEW_WINDOW_MENU_ID: &str = "new-workspace-window";

/// Tauri's default macOS menu, with New Window at the top of its Window menu and no Close Window.
#[cfg(target_os = "macos")]
pub fn with_new_window_menu(builder: tauri::Builder<tauri::Wry>) -> tauri::Builder<tauri::Wry> {
    use tauri::menu::{Menu, MenuItem, MenuItemKind, PredefinedMenuItem, WINDOW_SUBMENU_ID};
    builder
        .menu(|app| {
            let menu = Menu::default(app)?;
            remove_close_window(app, &menu)?;
            if let Some(MenuItemKind::Submenu(window)) = menu.get(WINDOW_SUBMENU_ID) {
                window.prepend_items(&[
                    &MenuItem::with_id(app, NEW_WINDOW_MENU_ID, "New Window", true, None::<&str>)?,
                    &PredefinedMenuItem::separator(app)?,
                ])?;
            }
            Ok(menu)
        })
        .on_menu_event(|app, event| {
            if event.id() == NEW_WINDOW_MENU_ID {
                request_window(app);
            }
        })
}

// Its Cmd+W beats the webview, so in a terminal it would close the window instead of the tab.
#[cfg(target_os = "macos")]
fn remove_close_window(
    app: &tauri::AppHandle,
    menu: &tauri::menu::Menu<tauri::Wry>,
) -> tauri::Result<()> {
    use tauri::menu::{MenuItemKind, PredefinedMenuItem};
    // Only an item already in a menu reports its text without the `&` mnemonic.
    let label = PredefinedMenuItem::close_window(app, None)?
        .text()?
        .replace('&', "");
    for entry in menu.items()? {
        let MenuItemKind::Submenu(submenu) = entry else {
            continue;
        };
        let close = submenu.items()?.iter().position(|item| {
            matches!(item, MenuItemKind::Predefined(p) if p.text().is_ok_and(|text| text == label))
        });
        match close {
            // The File menu holds nothing else.
            Some(0) => menu.remove(&submenu)?,
            Some(at) => {
                submenu.remove_at(at)?;
                submenu.remove_at(at - 1)?; // the separator above it
            }
            None => {}
        }
    }
    Ok(())
}

/// macOS overlays its own window buttons; elsewhere the web title bar draws them.
fn with_window_chrome<'a, R: tauri::Runtime, M: Manager<R>>(
    builder: WebviewWindowBuilder<'a, R, M>,
) -> WebviewWindowBuilder<'a, R, M> {
    #[cfg(target_os = "macos")]
    return builder
        .decorations(true)
        .title_bar_style(tauri::TitleBarStyle::Overlay)
        .hidden_title(true)
        .traffic_light_position(crate::traffic_lights::POSITION);
    #[cfg(not(target_os = "macos"))]
    builder.decorations(false)
}

fn native_title_bar_height<R: tauri::Runtime>(window: &WebviewWindow<R>) -> tauri::Result<u32> {
    if !cfg!(target_os = "macos") {
        return Ok(0);
    }
    let height = window.inner_position()?.y - window.outer_position()?.y;
    Ok(height.max(0) as u32)
}

/// The size `set_size` recreates: with an overlaid title bar, macOS reports a taller inner size.
pub fn content_size<R: tauri::Runtime>(
    window: &WebviewWindow<R>,
) -> tauri::Result<PhysicalSize<u32>> {
    if !cfg!(target_os = "macos") {
        return window.inner_size();
    }
    let outer = window.outer_size()?;
    let title_bar = native_title_bar_height(window)?;
    Ok(PhysicalSize::new(
        outer.width,
        outer.height.saturating_sub(title_bar),
    ))
}

/// The "double-click a window's title bar to" choice in System Settings, unset by default.
#[tauri::command]
pub fn title_bar_double_click_action() -> Option<String> {
    #[cfg(target_os = "macos")]
    {
        use objc2_foundation::{NSString, NSUserDefaults};
        NSUserDefaults::standardUserDefaults()
            .stringForKey(&NSString::from_str("AppleActionOnDoubleClick"))
            .map(|action| action.to_string())
    }
    #[cfg(not(target_os = "macos"))]
    None
}

#[tauri::command]
pub fn take_window_requests(window: Window) -> usize {
    if window.label() != "main" {
        return 0;
    }
    WINDOW_REQUESTS.swap(0, std::sync::atomic::Ordering::SeqCst)
}

const PAGE: &str = "/terminal-window.html";

fn local_page(url: &Url, dev: Option<&Url>) -> bool {
    if url.path() != PAGE || !url.username().is_empty() || url.password().is_some() {
        return false;
    }
    let bundled = url.port().is_none()
        && matches!(
            (url.scheme(), url.host_str()),
            ("tauri", Some("localhost")) | ("http" | "https", Some("tauri.localhost"))
        );
    bundled || dev.is_some_and(|base| url.origin() == base.origin())
}

fn window_label(id: Uuid) -> String {
    format!("terminal-{id}")
}

// A reloaded opener cannot drive its old React portals or reclaim their webviews.
pub fn close_for_reload(app: &tauri::AppHandle) {
    for (label, window) in app.windows() {
        if !label.starts_with("terminal-") {
            continue;
        }
        if let Err(e) = window.destroy() {
            log::warn!("closing workspace window on reload failed: {e}");
        }
    }
}

pub fn create_main(app: &tauri::App) -> tauri::Result<()> {
    let config = app
        .config()
        .app
        .windows
        .iter()
        .find(|w| w.label == "main")
        .expect("configured main window");
    let handle = app.handle().clone();
    let dev = if tauri::is_dev() {
        app.config().build.dev_url.clone()
    } else {
        None
    };
    let main = with_window_chrome(WebviewWindowBuilder::from_config(app, config)?)
        .on_new_window(move |url, features| {
            if !local_page(&url, dev.as_ref()) {
                return NewWindowResponse::Deny;
            }
            let Some(id) = url
                .query_pairs()
                .find(|(k, _)| k == "id")
                .and_then(|(_, v)| v.parse::<Uuid>().ok())
            else {
                return NewWindowResponse::Deny;
            };
            let window = with_window_chrome(WebviewWindowBuilder::new(
                &handle,
                window_label(id),
                WebviewUrl::External("about:blank".parse().unwrap()),
            ))
            .window_features(features)
            .title("Voltius")
            .inner_size(900., 610.)
            .min_inner_size(300., 180.)
            .visible(false)
            .focused(false)
            // Never let an external page acquire the trusted opener.
            .on_navigation(move |next| next == &url || next.as_str() == "about:blank")
            .on_new_window(|_, _| NewWindowResponse::Deny)
            .build();
            match window {
                Ok(window) => {
                    #[cfg(target_os = "linux")]
                    if let Err(e) = crate::undecorated_resize::attach(&window) {
                        log::warn!("adding resize edges to a terminal window failed: {e}");
                    }
                    #[cfg(target_os = "macos")]
                    crate::traffic_lights::attach(&window);
                    #[cfg(windows)]
                    crate::webview2_pinch::attach(&window);
                    NewWindowResponse::Create { window }
                }
                Err(e) => {
                    log::warn!("opening a terminal window failed: {e}");
                    NewWindowResponse::Deny
                }
            }
        })
        .build()?;
    // WebKit normally requires a separate click for each JS popup. The main
    // window's handler above admits only our bundled, inert terminal document.
    #[cfg(target_os = "linux")]
    main.with_webview(|view| {
        use webkit2gtk::{SettingsExt, WebViewExt};
        if let Some(settings) = view.inner().settings() {
            settings.set_javascript_can_open_windows_automatically(true);
        }
    })?;
    #[cfg(target_os = "linux")]
    crate::undecorated_resize::attach(&main)?;
    #[cfg(windows)]
    crate::webview2_recovery::attach(&main)?;
    #[cfg(windows)]
    crate::webview2_pinch::attach(&main);
    #[cfg(target_os = "macos")]
    crate::traffic_lights::attach(&main);
    #[cfg(target_os = "macos")]
    main.with_webview(|view| unsafe {
        use objc2::{msg_send, runtime::AnyObject};
        let config: *mut AnyObject = msg_send![view.inner().cast::<AnyObject>(), configuration];
        let prefs: *mut AnyObject = msg_send![config, preferences];
        let _: () = msg_send![prefs, setJavaScriptCanOpenWindowsAutomatically: true];
    })?;
    let handle = app.handle().clone();
    main.on_window_event(move |event| {
        if matches!(event, tauri::WindowEvent::Destroyed)
            && handle
                .windows()
                .keys()
                .any(|label| label.starts_with("terminal-"))
        {
            handle.exit(0);
        }
    });
    Ok(())
}

#[derive(Clone, Debug, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WindowPlacement {
    monitor: Option<String>,
    monitor_x: i32,
    monitor_y: i32,
    // Logical pixels relative to this monitor's work area at the time of saving.
    x: f64,
    y: f64,
    width: f64,
    height: f64,
    maximized: bool,
}

impl WindowPlacement {
    fn from_bounds(monitor: &Monitor, pos: PhysicalPosition<i32>, size: PhysicalSize<u32>) -> Self {
        let area = monitor.work_area();
        let scale = monitor.scale_factor();
        Self {
            monitor: monitor.name().cloned(),
            monitor_x: monitor.position().x,
            monitor_y: monitor.position().y,
            x: (f64::from(pos.x) - f64::from(area.position.x)) / scale,
            y: (f64::from(pos.y) - f64::from(area.position.y)) / scale,
            width: f64::from(size.width) / scale,
            height: f64::from(size.height) / scale,
            maximized: false,
        }
    }

    fn read(window: &WebviewWindow) -> tauri::Result<Option<Self>> {
        let Some(monitor) = window.current_monitor()? else {
            return Ok(None);
        };
        Ok(Some(Self::from_bounds(
            &monitor,
            window.outer_position()?,
            content_size(window)?,
        )))
    }

    fn restore(&self, window: &WebviewWindow) -> tauri::Result<Option<Self>> {
        let monitors = window.available_monitors()?;
        let target = monitors
            .iter()
            .filter(|m| m.name() == self.monitor.as_ref())
            .min_by(|a, b| {
                let distance = |m: &Monitor| {
                    (f64::from(m.position().x) - f64::from(self.monitor_x))
                        .hypot(f64::from(m.position().y) - f64::from(self.monitor_y))
                };
                distance(a).total_cmp(&distance(b))
            })
            .cloned()
            .or(window.primary_monitor()?);
        if let Some(target) = target {
            let area = target.work_area();
            let scale = target.scale_factor();
            let (width, x) = fit_axis(self.width, self.x, scale, area.size.width, area.position.x);
            let (height, y) = fit_axis(
                self.height,
                self.y,
                scale,
                area.size
                    .height
                    .saturating_sub(native_title_bar_height(window)?),
                area.position.y,
            );
            let pos = PhysicalPosition::new(x, y);
            let size = PhysicalSize::new(width, height);
            window.set_position(pos)?;
            window.set_size(size)?;
            return Ok(Some(Self::from_bounds(&target, pos, size)));
        }
        Ok(None)
    }
}

fn fit_axis(size: f64, offset: f64, scale: f64, available: u32, origin: i32) -> (u32, i32) {
    let size = ((size * scale).round() as u32).max(1).min(available);
    let offset = ((offset * scale).round() as u32).min(available - size);
    (size, origin.saturating_add_unsigned(offset))
}

#[derive(Clone, Serialize)]
struct GeometryEvent {
    id: Uuid,
    placement: WindowPlacement,
}

#[tauri::command]
pub async fn terminal_window_ready(
    window: Window,
    id: Uuid,
    placement: Option<WindowPlacement>,
) -> Result<Option<WindowPlacement>, String> {
    if window.label() != "main" {
        return Err("Only the main window manages terminal windows".into());
    }
    let child = window
        .get_webview_window(&window_label(id))
        .ok_or("Terminal window closed")?;
    place_and_watch(&child, id, placement).map_err(|e| e.to_string())
}

fn place_and_watch(
    window: &WebviewWindow,
    id: Uuid,
    saved: Option<WindowPlacement>,
) -> tauri::Result<Option<WindowPlacement>> {
    // GTK applies an unmapped popup's default geometry when its native window
    // is first shown. Position the mapped window before rendering the workspace.
    window.show()?;
    let mut initial = if let Some(saved) = &saved {
        saved.restore(window)?
    } else {
        if let Ok(cursor) = window.cursor_position() {
            if let Some(monitor) = window.monitor_from_point(cursor.x, cursor.y)? {
                let area = monitor.work_area();
                let size = window.outer_size()?;
                let x = (cursor.x as i32 - 40).clamp(
                    area.position.x,
                    area.position
                        .x
                        .saturating_add_unsigned(area.size.width.saturating_sub(size.width)),
                );
                let y = (cursor.y as i32 - 12).clamp(
                    area.position.y,
                    area.position
                        .y
                        .saturating_add_unsigned(area.size.height.saturating_sub(size.height)),
                );
                window.set_position(PhysicalPosition::new(x, y))?;
            }
        }
        WindowPlacement::read(window)?
    };
    if saved.as_ref().is_some_and(|p| p.maximized) {
        window.maximize()?;
        if let Some(p) = initial.as_mut() {
            p.maximized = true;
        }
    }
    let last = Mutex::new(initial.clone());
    let child = window.clone();
    window.on_window_event(move |event| {
        if matches!(event, tauri::WindowEvent::Destroyed) {
            let _ = child.emit_to("main", "workspace-window-closed", id);
            return;
        }
        if !matches!(
            event,
            tauri::WindowEvent::Moved(_) | tauri::WindowEvent::Resized(_)
        ) || child.is_minimized().unwrap_or(true)
            || child.is_fullscreen().unwrap_or(false)
        {
            return;
        }
        let Ok(mut last) = last.lock() else {
            return;
        };
        let next = if child.is_maximized().unwrap_or(false) {
            last.clone().map(|mut p| {
                // Win+Shift+Arrow can move a maximized window to another monitor
                // without ever exposing its normal bounds on that monitor.
                if let Ok(Some(monitor)) = child.current_monitor() {
                    p.monitor = monitor.name().cloned();
                    p.monitor_x = monitor.position().x;
                    p.monitor_y = monitor.position().y;
                }
                p.maximized = true;
                p
            })
        } else {
            WindowPlacement::read(&child).ok().flatten()
        };
        if let Some(p) = next.filter(|p| Some(p) != last.as_ref()) {
            *last = Some(p.clone());
            let _ = child.emit_to(
                "main",
                "terminal-window-geometry",
                GeometryEvent { id, placement: p },
            );
        }
    });
    if saved.is_none() {
        window.set_focus()?;
    }
    Ok(initial)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn geometry_uses_target_dpi_negative_coordinates_and_visible_bounds() {
        assert_eq!(fit_axis(800., 160., 1.25, 1920, -1920), (1000, -1720));
        assert_eq!(fit_axis(3000., 160., 1.25, 1920, -1920), (1920, -1920));
        assert_eq!(fit_axis(800., -40., 1., 1920, 0), (800, 0));
    }
    #[test]
    fn opens_only_the_bundled_page_or_the_configured_dev_origin() {
        let base = Url::parse("http://localhost:1420").unwrap();
        for url in [
            "https://tauri.localhost/terminal-window.html",
            "tauri://localhost/terminal-window.html",
            "http://localhost:1420/terminal-window.html",
        ] {
            assert!(local_page(&url.parse().unwrap(), Some(&base)));
        }
        for url in [
            "https://example.com/terminal-window.html",
            "http://localhost:4242/terminal-window.html",
            "tauri://localhost/index.html",
        ] {
            assert!(!local_page(&url.parse().unwrap(), Some(&base)));
        }
    }
}
