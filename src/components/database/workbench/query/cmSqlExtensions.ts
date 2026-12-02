// CodeMirror extensions of the SQL editor: highlight of the statement under
// the cursor and the error marker (with hover tooltip) set after a failed run.
import { StateEffect, StateField, type EditorState, type Extension } from "@codemirror/state";
import { Decoration, EditorView, ViewPlugin, hoverTooltip, type DecorationSet, type ViewUpdate } from "@codemirror/view";
import { statementAt } from "@/lib/database/sqlText";
import type { DatabaseEngine } from "@/lib/database/types";

/** Larger documents skip the per-keystroke statement scan. */
const HIGHLIGHT_LIMIT = 200_000;

const currentLine = Decoration.line({ class: "cm-sql-current" });

function currentStatementDecorations(state: EditorState, engine: DatabaseEngine): DecorationSet {
  const selection = state.selection.main;
  if (!selection.empty || state.doc.length > HIGHLIGHT_LIMIT) return Decoration.none;
  const doc = state.doc.toString();
  let range;
  try {
    range = statementAt(engine, doc, selection.head);
  } catch {
    // The splitter rejects unbalanced input while typing; no highlight then.
    return Decoration.none;
  }
  if (!range || !range.text.trim() || range.text.trim() === doc.trim()) return Decoration.none;
  const first = state.doc.lineAt(range.from).number;
  const last = state.doc.lineAt(Math.max(range.from, range.to - 1)).number;
  const lines = [];
  for (let n = first; n <= last; n += 1) lines.push(currentLine.range(state.doc.line(n).from));
  return Decoration.set(lines);
}

/** Tints the lines of the statement Ctrl+Enter would run. */
export function currentStatementHighlight(engine: DatabaseEngine): Extension {
  const plugin = ViewPlugin.fromClass(
    class {
      decorations: DecorationSet;
      constructor(view: EditorView) {
        this.decorations = currentStatementDecorations(view.state, engine);
      }
      update(update: ViewUpdate) {
        if (update.docChanged || update.selectionSet)
          this.decorations = currentStatementDecorations(update.state, engine);
      }
    },
    { decorations: (v) => v.decorations },
  );
  return [
    plugin,
    EditorView.theme({
      ".cm-sql-current": {
        backgroundColor: "color-mix(in srgb, var(--t-accent) 6%, transparent)",
        boxShadow: "inset 2px 0 0 color-mix(in srgb, var(--t-accent) 55%, transparent)",
      },
    }),
  ];
}

export interface SqlErrorMark {
  from: number;
  to: number;
  message: string;
}

export const setSqlError = StateEffect.define<SqlErrorMark | null>();

interface ErrorState {
  mark: SqlErrorMark | null;
  decorations: DecorationSet;
}

function errorDecorations(mark: SqlErrorMark, state: EditorState): ErrorState {
  const from = Math.max(0, Math.min(mark.from, state.doc.length));
  const to = Math.min(state.doc.length, Math.max(mark.to, from + 1));
  const clamped = { ...mark, from, to };
  const ranges = [Decoration.line({ class: "cm-sql-error-line" }).range(state.doc.lineAt(from).from)];
  if (to > from) ranges.push(Decoration.mark({ class: "cm-sql-error" }).range(from, to));
  return { mark: clamped, decorations: Decoration.set(ranges, true) };
}

const NO_ERROR: ErrorState = { mark: null, decorations: Decoration.none };

const errorField = StateField.define<ErrorState>({
  create: () => NO_ERROR,
  update(value, tr) {
    for (const effect of tr.effects)
      if (effect.is(setSqlError)) return effect.value ? errorDecorations(effect.value, tr.state) : NO_ERROR;
    return tr.docChanged ? NO_ERROR : value;
  },
  provide: (field) => EditorView.decorations.from(field, (value) => value.decorations),
});

const errorTooltip = hoverTooltip((view, pos) => {
  const mark = view.state.field(errorField).mark;
  const line = mark ? view.state.doc.lineAt(mark.from) : null;
  if (!mark || !line || pos < line.from || pos > Math.max(line.to, mark.to)) return null;
  return {
    pos: mark.from,
    end: mark.to,
    above: true,
    create: () => {
      const dom = document.createElement("div");
      dom.className = "cm-sql-error-tooltip";
      dom.textContent = mark.message;
      return { dom };
    },
  };
});

/** Wavy underline at the error position plus a tinted line; cleared on the next edit. */
export const sqlErrorMarker: Extension = [
  errorField,
  errorTooltip,
  EditorView.theme({
    ".cm-sql-error": {
      textDecoration: "underline wavy var(--t-status-error)",
      textUnderlineOffset: "3px",
    },
    ".cm-sql-error-line": {
      backgroundColor: "color-mix(in srgb, var(--t-status-error) 9%, transparent)",
    },
    ".cm-sql-error-tooltip": {
      maxWidth: "32rem",
      padding: "6px 8px",
      fontSize: "12px",
      whiteSpace: "pre-wrap",
      color: "var(--t-status-error)",
    },
  }),
];
