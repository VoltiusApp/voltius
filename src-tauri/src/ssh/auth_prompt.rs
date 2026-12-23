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
    /// Set when this is not a question: the SSH agent waits for the user, or no longer does.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub agent: Option<AgentWait>,
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum AgentWait {
    Waiting,
    Done,
}

/// An agent that needs nobody answers faster than this, and nothing is shown.
const AGENT_NOTICE_DELAY: std::time::Duration = std::time::Duration::from_millis(700);

/// How long the agent may wait for the user; a connection without a panel to
/// cancel in ends then too.
pub const AGENT_PATIENCE: std::time::Duration = std::time::Duration::from_secs(120);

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
        let open = slots.waiting.remove(session_id);
        // A sign-in that timed out leaves a question behind that nobody waits for.
        if open.is_some_and(|tx| tx.send(None).is_ok()) {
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

    /// Drops the session's question if nobody waits for it any more; it may be
    /// another sign-in's by now.
    async fn forget_unheard(&self, session_id: &str) {
        let waiting = &mut self.0.lock().await.waiting;
        if waiting.get(session_id).is_some_and(|tx| tx.is_closed()) {
            waiting.remove(session_id);
        }
    }
}

fn cancelled() -> AppError {
    AppError::coded(ErrorCode::SshPromptCancelled, "Sign-in cancelled.")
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
            agent: None,
        });
        let answers = rx.await.ok().flatten();
        self.open.send_replace(false);
        match answers {
            Some(a) if a.len() == count => Ok(a),
            _ => Err(cancelled()),
        }
    }

    /// Runs `work`, during which the SSH agent may wait for a touch, a PIN or a confirmation outside
    /// Voltius: past a moment the UI says so and can cancel, and the timeout pauses.
    pub async fn while_agent_works<T>(
        &self,
        work: impl std::future::Future<Output = T>,
    ) -> Result<T, AppError> {
        tokio::pin!(work);
        if let Ok(done) = tokio::time::timeout(AGENT_NOTICE_DELAY, &mut work).await {
            return Ok(done);
        }
        let Some(rx) = self.pending.wait(&self.session_id).await else {
            return Err(cancelled());
        };
        self.open.send_replace(true);
        self.tell_agent(AgentWait::Waiting);
        let result = tokio::select! {
            done = &mut work => Ok(done),
            _ = rx => Err(cancelled()),
        };
        self.pending.forget_unheard(&self.session_id).await;
        self.open.send_replace(false);
        self.tell_agent(AgentWait::Done);
        result
    }

    fn tell_agent(&self, wait: AgentWait) {
        (self.emit)(AuthPromptEvent {
            session_id: self.session_id.clone(),
            hop: self.hop.clone(),
            name: String::new(),
            instruction: String::new(),
            prompts: Vec::new(),
            agent: Some(wait),
        });
    }
}

/// An ask for session `s1` that records its events and answers none.
#[cfg(test)]
pub(crate) fn recording(
    pending: &Arc<PendingPrompts>,
) -> (AuthAsk, Arc<std::sync::Mutex<Vec<AuthPromptEvent>>>) {
    let seen = Arc::new(std::sync::Mutex::new(Vec::new()));
    let log = Arc::clone(&seen);
    let ask = AuthAsk::new(
        "s1".into(),
        Hop::target("127.0.0.1", 22),
        Arc::clone(pending),
        Box::new(move |ev| log.lock().unwrap().push(ev)),
    );
    (ask, seen)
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
    use std::time::Duration;

    fn item(text: &str) -> PromptItem {
        PromptItem {
            text: text.into(),
            echo: false,
            kind: PromptKindTag::Code,
        }
    }

    #[tokio::test]
    async fn ask_returns_the_answers() {
        let pending = Arc::new(PendingPrompts::new());
        let (ask, seen) = recording(&pending);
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
        let (ask, _) = recording(&pending);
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
        let (ask, seen) = recording(&pending);
        pending.cancel("s1").await;
        let got = ask.ask("", "", vec![item("Code:")]).await;
        assert_eq!(got.unwrap_err().code(), Some(ErrorCode::SshPromptCancelled));
        assert!(seen.lock().unwrap().is_empty());
    }

    #[tokio::test]
    async fn closing_cancels_an_open_prompt() {
        let pending = Arc::new(PendingPrompts::new());
        let (ask, _) = recording(&pending);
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
        let (ask, _) = recording(&pending);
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

    #[tokio::test]
    async fn an_agent_wait_leaves_a_later_sign_ins_question_open() {
        let pending = Arc::new(PendingPrompts::new());
        let (first, _) = recording(&pending);
        let (second, _) = recording(&pending);
        let later = async {
            tokio::time::sleep(AGENT_NOTICE_DELAY + Duration::from_millis(100)).await;
            second.ask("", "", vec![item("Code:")]).await
        };
        let answer = async {
            tokio::time::sleep(AGENT_NOTICE_DELAY + Duration::from_millis(300)).await;
            pending.answer("s1", Some(vec!["1".into()])).await;
        };
        let (waited, got, ()) = tokio::join!(
            first.while_agent_works(std::future::pending::<()>()),
            later,
            answer
        );
        assert!(waited.is_err());
        assert_eq!(got.unwrap(), ["1"]);
    }

    #[tokio::test]
    async fn a_cancel_after_a_timed_out_question_counts_for_the_next() {
        let pending = Arc::new(PendingPrompts::new());
        let (ask, _) = recording(&pending);
        let question = ask.ask("", "", vec![item("Code:")]);
        let timed_out = tokio::time::timeout(Duration::from_millis(20), question).await;
        assert!(timed_out.is_err());
        pending.cancel("s1").await;
        let next =
            tokio::time::timeout(Duration::from_secs(1), ask.ask("", "", vec![item("Code:")]));
        let err = next.await.expect("refused at once").unwrap_err();
        assert_eq!(err.code(), Some(ErrorCode::SshPromptCancelled));
    }
}
