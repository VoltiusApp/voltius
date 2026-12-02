// Pure helpers for copying a table to another connection.
import type { ColumnDraft, ColumnInfo, DesignChange, TableDetails } from "@/lib/database/types";
import type { ColumnMapping } from "@/lib/database/transfer";

/** TableSelect value meaning "create a new table on the target". */
export const NEW_TABLE = "\u0000new";

/**
 * Column drafts for a new target table mirroring the source. Defaults are
 * engine-specific expressions, so they are only kept within one engine.
 */
export function draftsFrom(columns: readonly ColumnInfo[], sameEngine: boolean): ColumnDraft[] {
  return columns.map((c) => ({
    name: c.name,
    type: c.type,
    nullable: c.nullable,
    defaultValue: sameEngine ? c.defaultValue : null,
    primaryKey: c.primaryKeyOrdinal > 0,
    autoIncrement: false,
    comment: c.comment,
  }));
}

export function createChanges(drafts: readonly ColumnDraft[]): DesignChange[] {
  return drafts.map((column) => ({ kind: "add-column", column }));
}

/** Null when the drafts can be created, else an i18n key below database.tools.copy. */
export function draftsProblem(name: string, drafts: readonly ColumnDraft[], existing: readonly string[]): string | null {
  if (!name.trim()) return "nameRequired";
  if (existing.some((n) => n.toLowerCase() === name.trim().toLowerCase())) return "nameTaken";
  if (!drafts.length) return "noColumns";
  if (drafts.some((d) => !d.type.trim())) return "typeRequired";
  return null;
}

/** Source column i → target column i, for a freshly created copy. */
export function identityMapping(count: number): ColumnMapping[] {
  return Array.from({ length: count }, (_, i) => ({ source: i, target: i }));
}

/** Maps source columns onto target columns with the same name (case-insensitive). */
export function mappingByName(source: TableDetails, target: TableDetails): ColumnMapping[] {
  const index = new Map(target.columns.map((c, i) => [c.name.toLowerCase(), i]));
  return source.columns.flatMap((c, i) => {
    const target = index.get(c.name.toLowerCase());
    return target === undefined ? [] : [{ source: i, target }];
  });
}

/** 0..1 against the source row estimate, or null when unknown. */
export function copyProgress(rows: number, estimate: number | undefined): number | null {
  if (!estimate || estimate <= 0) return null;
  return Math.min(1, rows / estimate);
}
