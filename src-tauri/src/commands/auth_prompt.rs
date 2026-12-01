use crate::ssh::auth_prompt::PendingPrompts;
use std::sync::Arc;

/// The UI's answers to a server's sign-in questions; `None` refuses them.
#[tauri::command]
pub async fn auth_prompt_answer(
    pending: tauri::State<'_, Arc<PendingPrompts>>,
    session_id: String,
    answers: Option<Vec<String>>,
) -> Result<(), String> {
    pending.answer(&session_id, answers).await;
    Ok(())
}

/// Refuses the session's open question, or the next one it would ask.
#[tauri::command]
pub async fn auth_prompt_cancel(
    pending: tauri::State<'_, Arc<PendingPrompts>>,
    session_id: String,
) -> Result<(), String> {
    pending.cancel(&session_id).await;
    Ok(())
}
