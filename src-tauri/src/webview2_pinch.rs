use tauri::{Runtime, WebviewWindow};
use webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2Settings5;
use windows_core::Interface;

/// WebView2 hides trackpad pinches from the page unless they may zoom it. The page blocks that
/// zoom itself (src/utils/pinchZoom.ts), which a web host's page wouldn't, so those stay as they
/// are. Tauri's `zoom_hotkeys_enabled` would also turn on zooming with Ctrl+wheel and Ctrl+Plus.
///
/// Call it right after building the window: a setting only counts for navigations that start later.
pub fn attach<R: Runtime>(window: &WebviewWindow<R>) {
    let attached = window.with_webview(|view| {
        let allow = || unsafe {
            view.controller()
                .CoreWebView2()?
                .Settings()?
                .cast::<ICoreWebView2Settings5>()?
                .SetIsPinchZoomEnabled(true)
        };
        if let Err(e) = allow() {
            log::warn!("trackpad pinches stay off: {e}");
        }
    });
    if let Err(e) = attached {
        log::warn!("trackpad pinches stay off: {e}");
    }
}
