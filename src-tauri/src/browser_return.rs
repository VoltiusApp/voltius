//! One-shot listener on 127.0.0.1 for what a step in the browser (passkey, provider sign-in) hands back.

use std::sync::Mutex;
use std::time::Duration;

use serde::Serialize;
use tauri::async_runtime::JoinHandle;
use tauri::State;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::oneshot;
use tokio::time::timeout;

const WAIT: Duration = Duration::from_secs(300);
const READ_TIMEOUT: Duration = Duration::from_secs(2);
const MAX_REQUEST_BYTES: usize = 4096;

/// The one-time code, or why the browser step ended without one.
#[derive(Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Returned {
    Code(String),
    Denied(String),
}

struct Waiting {
    returned: Option<oneshot::Receiver<Returned>>,
    task: JoinHandle<()>,
}

#[derive(Default)]
pub struct BrowserReturn(Mutex<Option<Waiting>>);

impl BrowserReturn {
    fn replace(&self, next: Option<Waiting>) {
        let previous =
            std::mem::replace(&mut *self.0.lock().unwrap_or_else(|e| e.into_inner()), next);
        if let Some(previous) = previous {
            previous.task.abort();
        }
    }
}

fn is_token(value: &str, min: usize, max: usize) -> bool {
    (min..=max).contains(&value.len())
        && value
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
}

/// What `GET /<step>?c=<code>&s=<state>` or `?e=<reason>&s=<state>` returns, when the state is this step's own.
fn returned_by(request_line: &str, step: &str, state: &str) -> Option<Returned> {
    let mut parts = request_line.split(' ');
    let (method, target) = (parts.next()?, parts.next()?);
    let url = url::Url::parse(&format!("http://127.0.0.1{target}")).ok()?;
    if method != "GET" || url.path().strip_prefix('/') != Some(step) {
        return None;
    }
    let param = |name: &str| {
        url.query_pairs()
            .find(|(key, _)| key == name)
            .map(|(_, value)| value.into_owned())
    };
    if param("s")? != state {
        return None;
    }
    match param("e") {
        Some(reason) => is_token(&reason, 1, 32).then_some(Returned::Denied(reason)),
        None => param("c")
            .filter(|code| is_token(code, 16, 128))
            .map(Returned::Code),
    }
}

fn escape(text: &str) -> String {
    text.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
}

fn page(title: &str, message: &str) -> String {
    let (title, message) = (escape(title), escape(message));
    format!(
        "<!doctype html><meta charset=\"utf-8\"><meta name=\"viewport\" content=\"width=device-width,initial-scale=1\">\
         <title>{title}</title><body style=\"margin:0;min-height:100vh;display:grid;place-items:center;\
         background:#0a0a0f;color:#e4e4e7;font:16px system-ui,sans-serif;text-align:center\">\
         <main><h1 style=\"font-size:20px\">{title}</h1><p style=\"color:#a1a1aa\">{message}</p></main>\
         <script>history.replaceState(null,\"\",\"/\")</script>"
    )
}

async fn respond(stream: &mut TcpStream, status: &str, body: &str) {
    let response = format!(
        "HTTP/1.1 {status}\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: {}\r\n\
         Cache-Control: no-store\r\nReferrer-Policy: no-referrer\r\nConnection: close\r\n\r\n{body}",
        body.len()
    );
    let _ = stream.write_all(response.as_bytes()).await;
    let _ = stream.shutdown().await;
}

async fn serve(
    listener: TcpListener,
    step: String,
    state: String,
    page: String,
    found: oneshot::Sender<Returned>,
) {
    loop {
        let Ok((mut stream, _)) = listener.accept().await else {
            return;
        };
        let mut request = vec![0u8; MAX_REQUEST_BYTES];
        let read = timeout(READ_TIMEOUT, stream.read(&mut request)).await;
        let Ok(Ok(length)) = read else {
            continue;
        };
        let request = String::from_utf8_lossy(&request[..length]);
        match returned_by(request.lines().next().unwrap_or_default(), &step, &state) {
            Some(returned) => {
                respond(&mut stream, "200 OK", &page).await;
                let _ = found.send(returned);
                return;
            }
            None => respond(&mut stream, "404 Not Found", "").await,
        }
    }
}

/// Starts listening and returns the port to name in the return address.
#[tauri::command]
pub async fn browser_return_start(
    loopback: State<'_, BrowserReturn>,
    step: String,
    state: String,
    title: String,
    message: String,
) -> Result<u16, String> {
    if !is_token(&state, 16, 64) || !is_token(&step, 1, 32) {
        return Err("invalid step or state".to_string());
    }
    let listener = TcpListener::bind(("127.0.0.1", 0))
        .await
        .map_err(|e| e.to_string())?;
    let port = listener.local_addr().map_err(|e| e.to_string())?.port();
    let (found, returned) = oneshot::channel();
    let page = page(&title, &message);
    let task = tauri::async_runtime::spawn(serve(listener, step, state, page, found));
    loopback.replace(Some(Waiting {
        returned: Some(returned),
        task,
    }));
    Ok(port)
}

/// Resolves with what came back, or fails once the listener is stopped or the wait runs out.
#[tauri::command]
pub async fn browser_return_wait(loopback: State<'_, BrowserReturn>) -> Result<Returned, String> {
    let returned = loopback
        .0
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .as_mut()
        .and_then(|waiting| waiting.returned.take())
        .ok_or("nothing is waiting for the browser")?;
    match timeout(WAIT, returned).await {
        Ok(Ok(returned)) => Ok(returned),
        _ => Err("the browser step was not completed".to_string()),
    }
}

#[tauri::command]
pub fn browser_return_stop(loopback: State<'_, BrowserReturn>) {
    loopback.replace(None);
}

#[cfg(test)]
mod tests {
    use super::*;

    const STATE: &str = "state-0123456789abcdef";
    const CODE: &str = "c0de-0123456789abcdef";

    #[test]
    fn only_the_steps_own_return_counts() {
        let returned =
            |step: &str, target: &str| returned_by(&format!("GET {target} HTTP/1.1"), step, STATE);
        let code = Some(Returned::Code(CODE.to_string()));
        assert_eq!(
            returned("passkey", &format!("/passkey?c={CODE}&s={STATE}")),
            code
        );
        assert_eq!(
            returned("external", &format!("/external?s={STATE}&c={CODE}")),
            code
        );
        assert_eq!(
            returned("external", &format!("/external?s={STATE}&e=cancelled")),
            Some(Returned::Denied("cancelled".to_string()))
        );
        for target in [
            format!("/passkey?c={CODE}&s=someone-elses-state"),
            "/passkey?e=cancelled&s=someone-elses-state".to_string(),
            format!("/passkey?c={CODE}"),
            format!("/other?c={CODE}&s={STATE}"),
            format!("/passkey?c=short&s={STATE}"),
            format!("/passkey?c={CODE}%3Cscript%3E&s={STATE}"),
            format!("/passkey?e=%3Cscript%3E&s={STATE}"),
        ] {
            assert_eq!(returned("passkey", &target), None, "{target}");
        }
        let post = format!("POST /passkey?c={CODE}&s={STATE} HTTP/1.1");
        assert_eq!(returned_by(&post, "passkey", STATE), None);
        assert_eq!(returned_by("", "passkey", STATE), None);
    }

    #[test]
    fn the_page_escapes_what_it_is_given() {
        let html = page("Done <b>", "Go back to \"Voltius\" & close this tab");
        assert!(html.contains("Done &lt;b&gt;"));
        assert!(html.contains("&quot;Voltius&quot; &amp; close"));
    }

    async fn get(port: u16, target: &str) -> String {
        let mut stream = TcpStream::connect(("127.0.0.1", port)).await.unwrap();
        stream
            .write_all(format!("GET {target} HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n").as_bytes())
            .await
            .unwrap();
        let mut response = String::new();
        stream.read_to_string(&mut response).await.unwrap();
        response
    }

    #[tokio::test]
    async fn the_listener_ignores_strangers_and_stops_after_the_code() {
        let listener = TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let (found, code) = oneshot::channel();
        let serving = tokio::spawn(serve(
            listener,
            "passkey".to_string(),
            STATE.to_string(),
            page("Done", "Close this tab"),
            found,
        ));

        assert!(get(port, "/favicon.ico").await.starts_with("HTTP/1.1 404"));
        assert!(get(port, &format!("/passkey?c={CODE}&s=wrong"))
            .await
            .starts_with("HTTP/1.1 404"));
        let accepted = get(port, &format!("/passkey?c={CODE}&s={STATE}")).await;
        assert!(accepted.starts_with("HTTP/1.1 200") && accepted.contains("Close this tab"));

        assert_eq!(code.await.unwrap(), Returned::Code(CODE.to_string()));
        serving.await.unwrap();
        assert!(TcpStream::connect(("127.0.0.1", port)).await.is_err());
    }
}
