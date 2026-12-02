// Immutable editing operations on a designer draft (see designModel.ts).
import { blankColumn, newKey, type DesignDraft, type DraftColumn, type DraftForeignKey, type DraftIndex } from "./designModel";

type Keyed = Pick<DraftColumn, "key" | "original" | "dropped">;

function patchItem<T extends Keyed>(list: T[], key: string, patch: Partial<T>): T[] {
  return list.map((item) => (item.key === key ? { ...item, ...patch } : item));
}

/** New items disappear, existing ones are marked dropped. */
function dropItem<T extends Keyed>(list: T[], key: string): T[] {
  return list.flatMap((item) => {
    if (item.key !== key) return [item];
    return item.original === null ? [] : [{ ...item, dropped: true }];
  });
}

export function updateColumn(draft: DesignDraft, key: string, patch: Partial<DraftColumn>): DesignDraft {
  return { ...draft, columns: patchItem(draft.columns, key, patch) };
}

export function addColumn(draft: DesignDraft, type: string): DesignDraft {
  return { ...draft, columns: [...draft.columns, blankColumn(type)] };
}

/** Drops a column and everything built on it (new indexes/FKs lose the column, existing ones are dropped). */
export function dropColumn(draft: DesignDraft, key: string): DesignDraft {
  const cascade = <T extends Keyed & { columns: string[] }>(list: T[]): T[] =>
    list.flatMap((item) => {
      if (!item.columns.includes(key)) return [item];
      if (item.original !== null) return [{ ...item, dropped: true }];
      const columns = item.columns.filter((c) => c !== key);
      return columns.length ? [{ ...item, columns }] : [];
    });
  return {
    ...draft,
    columns: dropItem(draft.columns, key),
    indexes: cascade(draft.indexes),
    foreignKeys: cascade(draft.foreignKeys),
  };
}

export function restoreColumn(draft: DesignDraft, key: string): DesignDraft {
  return updateColumn(draft, key, { dropped: false });
}

/** Moves a column up (-1) or down (+1). Only meaningful for new tables. */
export function moveColumn(draft: DesignDraft, key: string, delta: -1 | 1): DesignDraft {
  const from = draft.columns.findIndex((c) => c.key === key);
  const to = from + delta;
  if (from < 0 || to < 0 || to >= draft.columns.length) return draft;
  const columns = [...draft.columns];
  [columns[from], columns[to]] = [columns[to], columns[from]];
  return { ...draft, columns };
}

/**
 * Renames a table that does not exist yet. New foreign keys that reference the
 * table itself follow the name, so a self-reference never points at a stale name.
 */
export function renameNewTable(draft: DesignDraft, name: string, schema: string): DesignDraft {
  const previous = draft.name.trim();
  return {
    ...draft,
    name,
    foreignKeys: draft.foreignKeys.map((fk) =>
      fk.original === null && previous !== "" && fk.refSchema === schema && fk.refTable === previous
        ? { ...fk, refTable: name.trim() }
        : fk,
    ),
  };
}

export function addIndex(draft: DesignDraft): DesignDraft {
  const index: DraftIndex = {
    key: newKey("idx"),
    original: null,
    dropped: false,
    name: uniqueName(draft.indexes, "idx_" + (draft.name || "table")),
    columns: [],
    unique: false,
  };
  return { ...draft, indexes: [...draft.indexes, index] };
}

export function updateIndex(draft: DesignDraft, key: string, patch: Partial<DraftIndex>): DesignDraft {
  return { ...draft, indexes: patchItem(draft.indexes, key, patch) };
}

export function dropIndex(draft: DesignDraft, key: string): DesignDraft {
  return { ...draft, indexes: dropItem(draft.indexes, key) };
}

export function addForeignKey(draft: DesignDraft, refSchema: string): DesignDraft {
  const fk: DraftForeignKey = {
    key: newKey("fk"),
    original: null,
    dropped: false,
    name: uniqueName(draft.foreignKeys, "fk_" + (draft.name || "table")),
    columns: [],
    refSchema,
    refTable: "",
    refColumns: [],
    onDelete: "",
    onUpdate: "",
  };
  return { ...draft, foreignKeys: [...draft.foreignKeys, fk] };
}

export function updateForeignKey(draft: DesignDraft, key: string, patch: Partial<DraftForeignKey>): DesignDraft {
  return { ...draft, foreignKeys: patchItem(draft.foreignKeys, key, patch) };
}

export function dropForeignKey(draft: DesignDraft, key: string): DesignDraft {
  return { ...draft, foreignKeys: dropItem(draft.foreignKeys, key) };
}

function uniqueName(items: { name: string }[], base: string): string {
  const used = new Set(items.map((i) => i.name.toLowerCase()));
  for (let n = 1; ; n += 1) {
    const name = base + "_" + n;
    if (!used.has(name.toLowerCase())) return name;
  }
}
