export const DRAFT_MODES = ["replace", "insert", "append"] as const;
export type DraftMode = (typeof DRAFT_MODES)[number];

export interface DraftChange { from: number; to: number; insert: string }

export function draftChange(doc: string, cursor: { from: number; to: number }, sql: string, mode: DraftMode): DraftChange {
  if (mode === "replace") return { from: 0, to: doc.length, insert: sql };
  if (mode === "insert") return { from: cursor.from, to: cursor.to, insert: sql };
  const separator = !doc.trim() ? "" : doc.endsWith("\n") ? "\n" : "\n\n";
  return { from: doc.length, to: doc.length, insert: separator + sql };
}

export const applyDraft = (doc: string, { from, to, insert }: DraftChange) => doc.slice(0, from) + insert + doc.slice(to);
