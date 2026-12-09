use tauri::{Manager, Runtime, WebviewWindow};
use webview2_com::{
    Microsoft::Web::WebView2::Win32::{
        COREWEBVIEW2_PROCESS_FAILED_KIND, COREWEBVIEW2_PROCESS_FAILED_KIND_BROWSER_PROCESS_EXITED,
    },
    ProcessFailedEventHandler,
};

// Once the WebView2 browser process is gone the controller can never paint again,
// leaving an empty undecorated window, so the app relaunches.
pub fn attach<R: Runtime>(window: &WebviewWindow<R>) -> tauri::Result<()> {
    let app = window.app_handle().clone();
    window.with_webview(move |view| unsafe {
        let core = match view.controller().CoreWebView2() {
            Ok(core) => core,
            Err(e) => {
                log::warn!("WebView2 crash recovery not attached: {e}");
                return;
            }
        };
        let handler = ProcessFailedEventHandler::create(Box::new(move |_, args| {
            let Some(args) = args else { return Ok(()) };
            let mut kind = COREWEBVIEW2_PROCESS_FAILED_KIND::default();
            args.ProcessFailedKind(&mut kind)?;
            log::error!("WebView2 process failed, kind {}", kind.0);
            if kind == COREWEBVIEW2_PROCESS_FAILED_KIND_BROWSER_PROCESS_EXITED {
                app.restart();
            }
            Ok(())
        }));
        let mut token = 0;
        if let Err(e) = core.add_ProcessFailed(&handler, &mut token) {
            log::warn!("WebView2 crash recovery not attached: {e}");
        }
    })
}
