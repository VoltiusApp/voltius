import { isolateHistory } from "@codemirror/commands";
import type { EditorView } from "@codemirror/view";
import type { DraftChange } from "./draft";

const editors = new Map<string, EditorView>();

/** By query tab id. */
export function registerSqlEditor(tabId: string, view: EditorView): () => void {
  editors.set(tabId, view);
  return () => {
    if (editors.get(tabId) === view) editors.delete(tabId);
  };
}

/** One isolated history event, so a single undo restores the text it replaced. False when no editor is mounted. */
export function editInEditor(tabId: string, change: (doc: string, cursor: { from: number; to: number }) => DraftChange): boolean {
  const view = editors.get(tabId);
  if (!view) return false;
  const next = change(view.state.doc.toString(), view.state.selection.main);
  view.dispatch({
    changes: next,
    selection: { anchor: next.from + next.insert.length },
    scrollIntoView: true,
    userEvent: "input.paste",
    annotations: isolateHistory.of("full"),
  });
  view.focus();
  return true;
}
