import { isolateHistory } from "@codemirror/commands";
import type { EditorView } from "@codemirror/view";
import { draftChange, type DraftMode } from "./draft";

const editors = new Map<string, EditorView>();

export function registerSqlEditor(sessionId: string, view: EditorView): () => void {
  editors.set(sessionId, view);
  return () => {
    if (editors.get(sessionId) === view) editors.delete(sessionId);
  };
}

/** One isolated history event, so a single undo restores the text it replaced. False when no editor is mounted. */
export function draftInEditor(sessionId: string, sql: string, mode: DraftMode): boolean {
  const view = editors.get(sessionId);
  if (!view) return false;
  const change = draftChange(view.state.doc.toString(), view.state.selection.main, sql, mode);
  view.dispatch({
    changes: change,
    selection: { anchor: change.from + change.insert.length },
    scrollIntoView: true,
    userEvent: "input.paste",
    annotations: isolateHistory.of("full"),
  });
  view.focus();
  return true;
}
