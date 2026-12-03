//! Questions a server asks during keyboard-interactive sign-in that the client
//! can't answer from what it stores (a verification code, a password it doesn't
//! have): sent to the UI, which answers, fills a TOTP code or refuses.

use crate::error::{AppError, ErrorCode};
use crate::recent_ids::RecentIds;
use serde::Serialize;
use std::collections::HashMap;
use std::sync::Arc;
use tauri::{AppHandle, Emitter};
use tokio::sync::{oneshot, watch, Mutex};

#[derive(Debug, Clone, Copy, PartialEq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum PromptKindTag {
    Password,
    Code,
    Other,
}

#[derive(Debug, Clone, Serialize)]
pub struct PromptItem {
    pub text: String,
    pub echo: bool,
    pub kind: PromptKindTag,
}

/// The machine asking: the target host, or jump host `jump_index` on the way there.
#[derive(Debug, Clone, Serialize)]
pub struct Hop {
    pub host: String,
    pub port: u16,
    pub jump_index: Option<usize>,
}

impl Hop {
    pub fn target(host: &str, port: u16) -> Self {
        Self {
            host: host.to_string(),
            port,
            jump_index: None,
        }
    }
}

#[derive(Debug, Clone, Serialize)]
pub struct AuthPromptEvent {
    pub session_id: String,
    pub hop: Hop,
    pub name: String,
    pub instruction: String,
    pub prompts: Vec<PromptItem>,
}

type Answers = Option<Vec<String>>;

const MAX_EARLY_CANCELS: usize = 32;

#[derive(Default)]
struct Slots {
    waiting: HashMap<String, oneshot::Sender<Answers>>,
    cancelled: RecentIds<MAX_EARLY_CANCELS>,
}

/// Questions waiting for the UI, one per session at a time.
pub struct PendingPrompts(Mutex<Slots>);

impl PendingPrompts {
    pub fn new() -> Self {
        Self(Mutex::new(Slots::default()))
    }

    /// `None` refuses: the sign-in ends as cancelled.
    pub async fn answer(&self, session_id: &str, answers: Answers) {
        if let Some(tx) = self.0.lock().await.waiting.remove(session_id) {
            let _ = tx.send(answers);
        }
    }

    /// Refuses the session's open question, or the next one if none is open yet.
    pub async fn cancel(&self, session_id: &str) {
        let mut slots = self.0.lock().await;
        if let Some(tx) = slots.waiting.remove(session_id) {
            let _ = tx.send(None);
            return;
        }
        slots.cancelled.insert(session_id);
    }

    /// None when the session was cancelled before it asked.
    async fn wait(&self, session_id: &str) -> Option<oneshot::Receiver<Answers>> {
        let mut slots = self.0.lock().await;
        if slots.cancelled.take(session_id) {
            return None;
        }
        let (tx, rx) = oneshot::channel();
        slots.waiting.insert(session_id.to_string(), tx);
        Some(rx)
    }
}

fn cancelled() -> AppError {
    AppError::coded(
        ErrorCode::SshPromptCancelled,
        "Sign-in cancelled: the server's question was not answered.",
    )
}

/// Asks the UI on behalf of one hop of one session.
pub struct AuthAsk {
    session_id: String,
    hop: Hop,
    pending: Arc<PendingPrompts>,
    emit: Arc<dyn Fn(AuthPromptEvent) + Send + Sync>,
    open: watch::Sender<bool>,
}

impl AuthAsk {
    pub fn new(
        session_id: String,
        hop: Hop,
        pending: Arc<PendingPrompts>,
        emit: Box<dyn Fn(AuthPromptEvent) + Send + Sync>,
    ) -> Self {
        Self {
            session_id,
            hop,
            pending,
            emit: Arc::from(emit),
            open: watch::channel(false).0,
        }
    }

    /// Emits `{event_prefix}-{session_id}`.
    pub fn via_app(
        app: AppHandle,
        event_prefix: &str,
        session_id: String,
        hop: Hop,
        pending: Arc<PendingPrompts>,
    ) -> Self {
        let event = format!("{event_prefix}-{session_id}");
        Self::new(
            session_id,
            hop,
            pending,
            Box::new(move |payload| {
                let _ = app.emit(&event, payload);
            }),
        )
    }

    /// The same session's ask for another hop.
    pub fn for_hop(&self, hop: Hop) -> Self {
        Self {
            session_id: self.session_id.clone(),
            hop,
            pending: Arc::clone(&self.pending),
            emit: Arc::clone(&self.emit),
            open: watch::channel(false).0,
        }
    }

    /// True while a question waits for the UI: sign-in timeouts pause meanwhile.
    pub fn watch_open(&self) -> watch::Receiver<bool> {
        self.open.subscribe()
    }

    pub async fn ask(
        &self,
        name: &str,
        instruction: &str,
        prompts: Vec<PromptItem>,
    ) -> Result<Vec<String>, AppError> {
        let Some(rx) = self.pending.wait(&self.session_id).await else {
            return Err(cancelled());
        };
        let count = prompts.len();
        self.open.send_replace(true);
        (self.emit)(AuthPromptEvent {
            session_id: self.session_id.clone(),
            hop: self.hop.clone(),
            name: name.to_string(),
            instruction: instruction.to_string(),
            prompts,
        });
        let answers = rx.await.ok().flatten();
        self.open.send_replace(false);
        match answers {
            Some(a) if a.len() == count => Ok(a),
            _ => Err(cancelled()),
        }
    }
}

/// An ask that answers every question with `reply(event)` and records the events.
#[cfg(test)]
pub(crate) fn answering(
    reply: fn(&AuthPromptEvent) -> Option<Vec<String>>,
) -> (AuthAsk, Arc<std::sync::Mutex<Vec<AuthPromptEvent>>>) {
    let pending = Arc::new(PendingPrompts::new());
    let seen = Arc::new(std::sync::Mutex::new(Vec::new()));
    let (log, answerer) = (Arc::clone(&seen), Arc::clone(&pending));
    let ask = AuthAsk::new(
        "s".into(),
        Hop::target("127.0.0.1", 22),
        pending,
        Box::new(move |ev: AuthPromptEvent| {
            let answers = reply(&ev);
            log.lock().unwrap().push(ev);
            let answerer = Arc::clone(&answerer);
            tokio::spawn(async move { answerer.answer("s", answers).await });
        }),
    );
    (ask, seen)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Mutex as StdMutex;
    use std::time::Duration;

    fn item(text: &str) -> PromptItem {
        PromptItem {
            text: text.into(),
            echo: false,
            kind: PromptKindTag::Code,
        }
    }

    fn hop() -> Hop {
        Hop::target("db.example.com", 22)
    }

    /// An ask whose events land in a shared list.
    fn ask(pending: &Arc<PendingPrompts>) -> (AuthAsk, Arc<StdMutex<Vec<AuthPromptEvent>>>) {
        let seen = Arc::new(StdMutex::new(Vec::new()));
        let sink = Arc::clone(&seen);
        let ask = AuthAsk::new(
            "s1".into(),
            hop(),
            Arc::clone(pending),
            Box::new(move |ev| sink.lock().unwrap().push(ev)),
        );
        (ask, seen)
    }

    #[tokio::test]
    async fn ask_returns_the_answers() {
        let pending = Arc::new(PendingPrompts::new());
        let (ask, seen) = ask(&pending);
        let answer = {
            let pending = Arc::clone(&pending);
            async move {
                tokio::time::sleep(Duration::from_millis(20)).await;
                pending.answer("s1", Some(vec!["123456".into()])).await;
            }
        };
        let (got, ()) = tokio::join!(ask.ask("", "", vec![item("Verification code:")]), answer);
        assert_eq!(got.unwrap(), vec!["123456".to_string()]);
        let events = seen.lock().unwrap();
        assert_eq!(events.len(), 1);
        assert_eq!(events[0].session_id, "s1");
        assert_eq!(events[0].prompts[0].text, "Verification code:");
    }

    #[tokio::test]
    async fn ask_none_is_cancelled() {
        let pending = Arc::new(PendingPrompts::new());
        let (ask, _) = ask(&pending);
        let refuse = {
            let pending = Arc::clone(&pending);
            async move {
                tokio::time::sleep(Duration::from_millis(20)).await;
                pending.answer("s1", None).await;
            }
        };
        let (got, ()) = tokio::join!(ask.ask("", "", vec![item("Code:")]), refuse);
        assert_eq!(got.unwrap_err().code(), Some(ErrorCode::SshPromptCancelled));
    }

    #[tokio::test]
    async fn cancel_before_ask_refuses_without_emitting() {
        let pending = Arc::new(PendingPrompts::new());
        let (ask, seen) = ask(&pending);
        pending.cancel("s1").await;
        let got = ask.ask("", "", vec![item("Code:")]).await;
        assert_eq!(got.unwrap_err().code(), Some(ErrorCode::SshPromptCancelled));
        assert!(seen.lock().unwrap().is_empty());
    }

    #[tokio::test]
    async fn closing_cancels_an_open_prompt() {
        let pending = Arc::new(PendingPrompts::new());
        let (ask, _) = ask(&pending);
        let close = {
            let pending = Arc::clone(&pending);
            async move {
                tokio::time::sleep(Duration::from_millis(20)).await;
                pending.cancel("s1").await;
            }
        };
        let started = std::time::Instant::now();
        let (got, ()) = tokio::join!(ask.ask("", "", vec![item("Code:")]), close);
        assert_eq!(got.unwrap_err().code(), Some(ErrorCode::SshPromptCancelled));
        assert!(started.elapsed() < Duration::from_secs(1));
    }

    #[tokio::test]
    async fn open_is_true_only_while_waiting() {
        let pending = Arc::new(PendingPrompts::new());
        let (ask, _) = ask(&pending);
        let open = ask.watch_open();
        assert!(!*open.borrow());
        let check = {
            let pending = Arc::clone(&pending);
            let open = open.clone();
            async move {
                tokio::time::sleep(Duration::from_millis(20)).await;
                let during = *open.borrow();
                pending.answer("s1", Some(vec!["1".into()])).await;
                during
            }
        };
        let (got, during) = tokio::join!(ask.ask("", "", vec![item("Code:")]), check);
        got.unwrap();
        assert!(during);
        assert!(!*open.borrow());
    }
}
