// Keyboard chords of the workbench shell. One table drives both the key
// handler (useWorkbenchShortcuts) and the shortcut overview, so a tooltip can
// never advertise a chord the handler does not know.
import { primaryModifierLabel, primaryOnly } from "@/utils/primaryModifier";

export interface Chord {
  key: string;
  shift?: boolean;
  /** Accept the chord with or without Shift (keys like "/" need Shift on some layouts). */
  anyShift?: boolean;
}

export type WorkbenchShortcut =
  | "palette"
  | "new-query"
  | "close-tab"
  | "next-tab"
  | "prev-tab"
  | "toggle-explorer"
  | "shortcuts";

export const WORKBENCH_CHORDS: Record<WorkbenchShortcut, Chord> = {
  palette: { key: "k" },
  "new-query": { key: "t" },
  "close-tab": { key: "w" },
  "next-tab": { key: "Tab" },
  "prev-tab": { key: "Tab", shift: true },
  "toggle-explorer": { key: "b" },
  shortcuts: { key: "/", anyShift: true },
};

type KeyEvent = Pick<
  KeyboardEvent,
  "key" | "code" | "ctrlKey" | "metaKey" | "altKey" | "shiftKey"
>;

export function matchChord(e: KeyEvent, chord: Chord): boolean {
  if (!primaryOnly(e) || e.altKey) return false;
  if (!chord.anyShift && !!chord.shift !== e.shiftKey) return false;
  return e.key.toLowerCase() === chord.key.toLowerCase();
}

/** The workbench shortcut an event triggers, if any. */
export function matchWorkbenchShortcut(e: KeyEvent): WorkbenchShortcut | null {
  for (const [id, chord] of Object.entries(WORKBENCH_CHORDS))
    if (matchChord(e, chord)) return id as WorkbenchShortcut;
  return null;
}

function keyLabel(key: string): string {
  return key.length === 1 ? key.toUpperCase() : key;
}

/** "Ctrl+Shift+Tab" (or "Cmd+…" on macOS where the app uses Cmd). */
export function chordLabel(chord: Chord): string {
  const parts = [primaryModifierLabel(chord.key)];
  if (chord.shift) parts.push("Shift");
  parts.push(keyLabel(chord.key));
  return parts.join("+");
}

export function shortcutLabel(id: WorkbenchShortcut): string {
  return chordLabel(WORKBENCH_CHORDS[id]);
}
