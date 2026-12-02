// SQLite designer DDL. ALTER TABLE handles renames, simple column adds and
// drops; everything else rebuilds the table (sqlite.org "Making Other Kinds
// Of Table Schema Changes"), adapted so it is safe inside the caller's
// transaction while foreign keys are enforced:
//
//   1. PRAGMA foreign_keys = OFF            (only effective outside a transaction)
//   2. guard: abort when FKs are still on and other tables would see ON DELETE
//      actions fire while the old table's rows are dropped
//   3. PRAGMA defer_foreign_keys = ON       (NO ACTION/RESTRICT children)
//   4. copy the rows out, drop the table, create it with the new definition
//      under the SAME name, copy the rows back. The table is never renamed, so
//      child foreign keys, views and triggers elsewhere keep pointing at it,
//      and re-inserting the parent rows settles the deferred FK counter.
//   5. recreate indexes and triggers, then rename columns/the table with
//      ALTER TABLE so SQLite rewrites every reference itself.
import type {
  DesignChange,
  ObjectRef,
  TableDetails,
} from "../types.ts";
import {
  columnFromDraft,
  columnSql,
  createIndexSql,
  defaultSql,
  LITERAL,
} from "./ddlParts.ts";
import { applyChange, modelFromDetails, renderModel, type DraftColumn } from "./tableModel.ts";
import { parseGenerated, qualified, quote } from "./shared.ts";

const ON_DELETE_ACTIONS = new Set(["CASCADE", "SET NULL", "SET DEFAULT"]);

function uses(columns: readonly string[], name: string): boolean {
  return columns.some((c) => c.toLowerCase() === name.toLowerCase());
}

/** ADD COLUMN accepts constant defaults and VIRTUAL generated columns only. */
function addableColumn(change: Extract<DesignChange, { kind: "add-column" }>): boolean {
  const c = change.column;
  const value = c.defaultValue === "" ? null : c.defaultValue;
  if (c.primaryKey || c.autoIncrement) return false;
  const generated = parseGenerated(value);
  if (generated) return !generated.stored;
  if (value === null) return c.nullable;
  return LITERAL.test(value.trim());
}

function needsRebuild(change: DesignChange, current: TableDetails): boolean {
  switch (change.kind) {
    case "add-column":
      return !addableColumn(change);
    case "drop-column":
      return (
        uses(current.primaryKey, change.column) ||
        current.indexes.some((i) => uses(i.columns, change.column)) ||
        current.foreignKeys.some((fk) => uses(fk.columns, change.column))
      );
    case "alter-column":
      return change.type !== undefined || change.nullable !== undefined || change.defaultValue !== undefined;
    case "drop-index": {
      const index = current.indexes.find((i) => i.name === change.name);
      return index !== undefined && !index.definition;
    }
    case "add-foreign-key":
    case "drop-foreign-key":
    case "set-primary-key":
      return true;
    default:
      return false;
  }
}

/** Statements for changes ALTER TABLE can express, in order. */
function directStatements(table: ObjectRef, changes: readonly DesignChange[]): string[] {
  const schema = table.schema || "main";
  let name = table.name;
  const out: string[] = [];
  for (const change of changes) {
    const t = "ALTER TABLE " + qualified("sqlite", schema, name);
    switch (change.kind) {
      case "add-column":
        out.push(t + " ADD COLUMN " + columnSql("sqlite", columnFromDraft(change.column)));
        break;
      case "drop-column":
        out.push(t + " DROP COLUMN " + quote("sqlite", change.column));
        break;
      case "rename-column":
        out.push(t + " RENAME COLUMN " + quote("sqlite", change.column) + " TO " + quote("sqlite", change.to));
        break;
      case "add-index":
        out.push(createIndexSql("sqlite", schema, name, change));
        break;
      case "drop-index":
        out.push("DROP INDEX " + qualified("sqlite", schema, change.name));
        break;
      case "rename-table":
        out.push(t + " RENAME TO " + quote("sqlite", change.to));
        name = change.to;
        break;
      default:
        // Comments do not exist in SQLite; everything else needs a rebuild.
        break;
    }
  }
  return out;
}

/** Fails the statement (and the caller's transaction) while foreign keys are on. */
function foreignKeyGuard(table: string): string[] {
  const guard = 'temp."_voltius_fk_guard"';
  const message =
    "Tables referencing " + table + " use ON DELETE actions. Rebuilding it needs foreign keys off: " +
    "end the open transaction and apply the change in auto-commit mode";
  return [
    'CREATE TEMP TABLE IF NOT EXISTS "_voltius_fk_guard" (enabled INTEGER CONSTRAINT ' +
      quote("sqlite", message) + " CHECK (enabled = 0))",
    "INSERT INTO " + guard + " SELECT foreign_keys FROM pragma_foreign_keys",
    "DROP TABLE " + guard,
  ];
}

function copyExpression(column: DraftColumn): string {
  const source = quote("sqlite", column.source ?? column.name);
  if (column.nullable || column.defaultValue === null || parseGenerated(column.defaultValue)) return source;
  return "COALESCE(" + source + ", " + defaultSql("sqlite", column.defaultValue, column.trusted) + ")";
}

function rebuildStatements(table: ObjectRef, changes: readonly DesignChange[], current: TableDetails): string[] {
  const schema = table.schema || "main";
  const model = changes.reduce((m, change) => applyChange(m, change, true), modelFromDetails("sqlite", current));
  const { create, indexes } = renderModel("sqlite", schema, model);
  const target = qualified("sqlite", schema, model.name);
  const copy = qualified("sqlite", schema, "_voltius_copy_" + model.name);
  const copied = model.columns.filter((c) => c.source !== null && !parseGenerated(c.defaultValue));
  if (!copied.length) throw new Error("Keep at least one existing column when rebuilding a table");
  const children = current.referencedBy.filter((fk) => fk.table.toLowerCase() !== table.name.toLowerCase());
  const guarded = children.some((fk) => ON_DELETE_ACTIONS.has(fk.onDelete ?? ""));
  const renames = model.columns.filter((c) => c.finalName !== c.name);
  return [
    ...(children.length ? ["PRAGMA foreign_keys = OFF"] : []),
    ...(guarded ? foreignKeyGuard(model.name) : []),
    "PRAGMA defer_foreign_keys = ON",
    "CREATE TABLE " + copy + " AS SELECT " + copied.map((c) => quote("sqlite", c.source ?? c.name)).join(", ") + " FROM " + target,
    "DROP TABLE " + target,
    create,
    "INSERT INTO " + target + " (" + copied.map((c) => quote("sqlite", c.name)).join(", ") + ") SELECT " +
      copied.map(copyExpression).join(", ") + " FROM " + copy,
    "DROP TABLE " + copy,
    ...indexes,
    ...model.triggers,
    ...renames.map((c) => "ALTER TABLE " + target + " RENAME COLUMN " + quote("sqlite", c.name) + " TO " + quote("sqlite", c.finalName)),
    ...(model.finalName !== model.name ? ["ALTER TABLE " + target + " RENAME TO " + quote("sqlite", model.finalName)] : []),
    ...(children.length ? ["PRAGMA foreign_keys = ON"] : []),
  ];
}

export function sqliteDesignStatements(
  table: ObjectRef,
  changes: readonly DesignChange[],
  current: TableDetails,
): string[] {
  if (!changes.some((change) => needsRebuild(change, current))) return directStatements(table, changes);
  if (!current.columns.length) throw new Error("Reload the table structure before changing it");
  return rebuildStatements(table, changes, current);
}
