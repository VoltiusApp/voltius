// Keyboard chords of the table tab. Matching and tooltip labels come from the
// same definitions, so tooltips never advertise a chord the handler ignores.
// Deliberately not the shell's `Chord` (workbench/shortcuts.ts): that type
// always implies the Ctrl/Cmd modifier, while the table tab also needs F5,
// Delete and Alt chords.
import type { KeyboardEvent as ReactKeyboardEvent } from "react";
import { chordKey, primaryModifierLabel, primaryOnly } from "@/utils/primaryModifier";

type KeyEvent = Pick<KeyboardEvent | ReactKeyboardEvent, "key" | "code" | "ctrlKey" | "metaKey" | "altKey" | "shiftKey">;

export interface TableChord {
  key: string;
  primary?: boolean;
  shift?: boolean;
  alt?: boolean;
}

export const TABLE_CHORDS = {
  refresh: { key: "F5" },
  apply: { key: "s", primary: true },
  addFilter: { key: "f", primary: true, shift: true },
  addRow: { key: "Insert", alt: true },
  deleteRows: { key: "Delete" },
  addColumn: { key: "Insert", alt: true },
  moveUp: { key: "ArrowUp", alt: true },
  moveDown: { key: "ArrowDown", alt: true },
} satisfies Record<string, TableChord>;

export function matches(e: KeyEvent, chord: TableChord): boolean {
  if (!!chord.primary !== (e.ctrlKey || e.metaKey)) return false;
  if (chord.primary && !primaryOnly(e)) return false;
  if (!!chord.shift !== e.shiftKey || !!chord.alt !== e.altKey) return false;
  return chordKey(e).toLowerCase() === chord.key.toLowerCase();
}

export function chordText(chord: TableChord): string {
  const parts: string[] = [];
  if (chord.primary) parts.push(primaryModifierLabel(chord.key));
  if (chord.alt) parts.push("Alt");
  if (chord.shift) parts.push("Shift");
  parts.push(chord.key.length === 1 ? chord.key.toUpperCase() : chord.key.replace("Arrow", ""));
  return parts.join("+");
}

/** Alt+1…Alt+9 → 0-based index, for switching sub-tabs. */
export function subTabIndex(e: KeyEvent): number | null {
  if (!e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return null;
  const match = /^Digit([1-9])$/.exec(e.code);
  return match ? Number(match[1]) - 1 : null;
}
