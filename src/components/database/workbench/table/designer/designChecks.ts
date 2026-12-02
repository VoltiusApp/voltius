// Validation and per-item change markers of a designer draft (see designModel.ts).
import type { TableDetails } from "@/lib/database/types";
import {
  alterColumn,
  foreignKeyChanged,
  indexChanged,
  liveColumns,
  nameOf,
  type DesignDraft,
  type DraftColumn,
  type DraftForeignKey,
  type DraftIndex,
} from "./designModel";

export interface DraftIssue {
  /** i18n key below database.table.design.issues. */
  key: string;
  params?: Record<string, string>;
}

function duplicates(names: string[]): string[] {
  const seen = new Set<string>();
  const dup = new Set<string>();
  for (const n of names.map((x) => x.trim()).filter(Boolean)) {
    const lower = n.toLowerCase();
    if (seen.has(lower)) dup.add(n);
    seen.add(lower);
  }
  return [...dup];
}

function constraintIssues(draft: DesignDraft): DraftIssue[] {
  const dropped = new Set(draft.columns.filter((c) => c.dropped).map((c) => c.key));
  const name = nameOf(draft);
  const issues: DraftIssue[] = [];
  for (const i of draft.indexes.filter((x) => !x.dropped)) {
    if (!i.name.trim()) issues.push({ key: "indexNameRequired" });
    if (!i.columns.length) issues.push({ key: "indexColumnsRequired", params: { name: i.name } });
    const lost = i.columns.find((c) => dropped.has(c));
    if (lost) issues.push({ key: "usesDroppedColumn", params: { name: i.name, column: name(lost) } });
  }
  for (const f of draft.foreignKeys.filter((x) => !x.dropped)) {
    if (!f.name.trim()) issues.push({ key: "foreignKeyNameRequired" });
    if (!f.refTable) issues.push({ key: "foreignKeyTargetRequired", params: { name: f.name } });
    if (!f.columns.length || f.columns.length !== f.refColumns.length)
      issues.push({ key: "foreignKeyColumnMismatch", params: { name: f.name } });
    const lost = f.columns.find((c) => dropped.has(c));
    if (lost) issues.push({ key: "usesDroppedColumn", params: { name: f.name, column: name(lost) } });
  }
  const live = [...draft.indexes.filter((x) => !x.dropped), ...draft.foreignKeys.filter((x) => !x.dropped)];
  for (const n of duplicates(live.map((x) => x.name))) issues.push({ key: "duplicateConstraint", params: { name: n } });
  return issues;
}

/**
 * Renames run one by one, so renaming a column to a name another column still
 * holds (swaps, chains) fails mid-way. A name kept unchanged is already a
 * duplicate; only names freed by another rename are reported here.
 */
function renameConflicts(live: DraftColumn[]): DraftIssue[] {
  const lower = (s: string) => s.trim().toLowerCase();
  const holders = new Map(live.filter((c) => c.original !== null).map((c) => [lower(c.original as string), c]));
  return live.flatMap((c) => {
    if (c.original === null || lower(c.name) === lower(c.original)) return [];
    const holder = holders.get(lower(c.name));
    const renamedAway = holder && holder !== c && lower(holder.name) !== lower(holder.original as string);
    return renamedAway ? [{ key: "renameConflict", params: { name: c.name.trim() } }] : [];
  });
}

/** Problems that block applying the draft. Empty when the draft is valid. */
export function validateDraft(draft: DesignDraft): DraftIssue[] {
  const issues: DraftIssue[] = [];
  if (!draft.name.trim()) issues.push({ key: "tableNameRequired" });
  const live = liveColumns(draft);
  if (!live.length) issues.push({ key: "noColumns" });
  live.forEach((c, i) => {
    if (!c.name.trim()) issues.push({ key: "columnNameRequired", params: { position: String(i + 1) } });
    else if (!c.type.trim()) issues.push({ key: "columnTypeRequired", params: { name: c.name } });
  });
  for (const n of duplicates(live.map((c) => c.name))) issues.push({ key: "duplicateColumn", params: { name: n } });
  issues.push(...renameConflicts(live));
  return [...issues, ...constraintIssues(draft)];
}

export type ItemStatus = "new" | "modified" | "dropped" | "unchanged";

export function columnStatus(original: TableDetails | null, column: DraftColumn): ItemStatus {
  if (column.dropped) return "dropped";
  if (column.original === null || !original) return "new";
  const before = original.columns.find((c) => c.name === column.original);
  if (!before) return "new";
  const renamed = column.name.trim() !== before.name;
  const pkChanged = column.primaryKey !== before.primaryKeyOrdinal > 0;
  return renamed || pkChanged || alterColumn(before, column) ? "modified" : "unchanged";
}

export function constraintStatus(
  item: DraftIndex | DraftForeignKey,
  changed: (name: string) => boolean | undefined,
): ItemStatus {
  if (item.dropped) return "dropped";
  if (item.original === null) return "new";
  return changed(item.original) ? "modified" : "unchanged";
}

export function indexStatus(original: TableDetails | null, index: DraftIndex): ItemStatus {
  return constraintStatus(index, (name) => {
    const before = original?.indexes.find((i) => i.name === name);
    return before ? indexChanged(before, index) : true;
  });
}

export function foreignKeyStatus(original: TableDetails | null, fk: DraftForeignKey): ItemStatus {
  return constraintStatus(fk, (name) => {
    const before = original?.foreignKeys.find((f) => f.name === name);
    return before ? foreignKeyChanged(before, fk) : true;
  });
}
