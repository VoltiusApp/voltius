// Keyboard shortcuts of the query tab. One table feeds the CodeMirror keymap
// (editor focused), the tab-level key handler (focus in results or toolbar)
// and the tooltips. Chord matching/labels are shared with the workbench shell.
import { chordLabel, matchChord, type Chord } from "../shortcuts";

export type QueryAction =
  | "run"
  | "runScript"
  | "cancel"
  | "explain"
  | "format"
  | "comment"
  | "open"
  | "save"
  | "saveQuery"
  | "history"
  | "saved";

interface Binding {
  action: QueryAction;
  /** CodeMirror key spec. */
  cm: string;
  chord: Chord;
  /** Only meaningful inside the editor. */
  editorOnly?: boolean;
}

export const QUERY_BINDINGS: readonly Binding[] = [
  { action: "run", cm: "Mod-Enter", chord: { key: "Enter" } },
  { action: "runScript", cm: "Mod-Shift-Enter", chord: { key: "Enter", shift: true } },
  { action: "explain", cm: "Mod-e", chord: { key: "e" } },
  { action: "format", cm: "Mod-Shift-f", chord: { key: "f", shift: true }, editorOnly: true },
  { action: "comment", cm: "Mod-/", chord: { key: "/" }, editorOnly: true },
  { action: "open", cm: "Mod-o", chord: { key: "o" } },
  { action: "save", cm: "Mod-s", chord: { key: "s" } },
  { action: "saveQuery", cm: "Mod-Shift-s", chord: { key: "s", shift: true } },
  { action: "history", cm: "Mod-h", chord: { key: "h" } },
  { action: "saved", cm: "Mod-Shift-o", chord: { key: "o", shift: true } },
];

/** Tooltip text of an action's shortcut, e.g. "Ctrl+Shift+Enter". */
export function shortcutLabel(action: QueryAction): string | undefined {
  if (action === "cancel") return "Esc";
  const binding = QUERY_BINDINGS.find((b) => b.action === action);
  return binding ? chordLabel(binding.chord) : undefined;
}

type KeyLike = Pick<KeyboardEvent, "key" | "code" | "ctrlKey" | "metaKey" | "altKey" | "shiftKey">;

/** Action for a key event outside the editor (editor-only actions excluded). */
export function queryActionFor(e: KeyLike): QueryAction | null {
  return QUERY_BINDINGS.find((b) => !b.editorOnly && matchChord(e, b.chord))?.action ?? null;
}
