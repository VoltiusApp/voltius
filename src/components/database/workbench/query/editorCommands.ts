// Imperative editor operations used by the query tab: reading the selection,
// replacing text, formatting, marking and revealing errors.
import { EditorSelection } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { errorOffset, formatSql } from "@/lib/database/sqlText";
import type { DatabaseEngine } from "@/lib/database/types";
import type { ExecutedResult } from "../results/executedResult";
import { setSqlError } from "./cmSqlExtensions";

export interface EditorSnapshot {
  doc: string;
  selection: { from: number; to: number };
}

export function snapshot(view: EditorView | null, fallback: string): EditorSnapshot {
  if (!view) return { doc: fallback, selection: { from: 0, to: 0 } };
  const main = view.state.selection.main;
  return { doc: view.state.doc.toString(), selection: { from: main.from, to: main.to } };
}

/** Replaces the selection (or inserts at the cursor) and selects the new text. */
export function insertText(view: EditorView, text: string): void {
  const { from, to } = view.state.selection.main;
  view.dispatch({
    changes: { from, to, insert: text },
    selection: EditorSelection.range(from, from + text.length),
    scrollIntoView: true,
  });
  view.focus();
}

/** Formats the selection, or the whole document when nothing is selected. */
export function formatEditor(view: EditorView, engine: DatabaseEngine): void {
  const { from, to } = view.state.selection.main;
  const whole = from === to;
  const start = whole ? 0 : from;
  const end = whole ? view.state.doc.length : to;
  const formatted = formatSql(engine, view.state.sliceDoc(start, end));
  view.dispatch({
    changes: { from: start, to: end, insert: formatted },
    selection: whole ? undefined : EditorSelection.range(start, start + formatted.length),
  });
  view.focus();
}

function wordEnd(doc: string, at: number): number {
  const match = /^[\w$."`[\]]+/.exec(doc.slice(at, at + 128));
  return at + Math.max(1, match?.[0].length ?? 1);
}

/** True when the editor still holds the statement where it ran. */
function statementStillThere(view: EditorView, result: ExecutedResult): result is ExecutedResult & { from: number } {
  if (result.from === undefined) return false;
  return view.state.sliceDoc(result.from, result.from + result.statement.length) === result.statement;
}

/** Underlines the error position of a failed statement (or the statement itself). */
export function markError(view: EditorView, engine: DatabaseEngine, result: ExecutedResult): void {
  if (!result.error || !statementStillThere(view, result)) return;
  let offset: number | null = null;
  try {
    offset = errorOffset(engine, result.statement, result.error);
  } catch {
    offset = null;
  }
  const lead = result.statement.length - result.statement.trimStart().length;
  const doc = view.state.doc.toString();
  const from = result.from + (offset ?? lead);
  const to = offset !== null ? wordEnd(doc, from) : result.from + result.statement.trimEnd().length;
  view.dispatch({ effects: setSqlError.of({ from, to, message: result.error }) });
}

export function clearError(view: EditorView): void {
  view.dispatch({ effects: setSqlError.of(null) });
}

/** Selects the statement of a result and scrolls it into view. */
export function revealStatement(view: EditorView, result: ExecutedResult): void {
  if (!statementStillThere(view, result)) return;
  view.dispatch({
    selection: EditorSelection.range(result.from, result.from + result.statement.length),
    effects: EditorView.scrollIntoView(result.from, { y: "center" }),
  });
  view.focus();
}
