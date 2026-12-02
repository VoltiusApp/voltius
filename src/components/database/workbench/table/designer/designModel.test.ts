import { describe, expect, test } from "vitest";
import type { ColumnInfo, TableDetails } from "@/lib/database/types";
import { createChanges, diffDesign, draftFromDetails, newTableDraft, type DesignDraft } from "./designModel";
import {
  addColumn,
  addForeignKey,
  addIndex,
  dropColumn,
  dropForeignKey,
  dropIndex,
  moveColumn,
  renameNewTable,
  restoreColumn,
  updateColumn,
  updateForeignKey,
  updateIndex,
} from "./designEdits";
import { columnStatus, indexStatus, validateDraft } from "./designChecks";

const col = (name: string, patch: Partial<ColumnInfo> = {}): ColumnInfo => ({
  name,
  type: "integer",
  nullable: true,
  defaultValue: null,
  comment: null,
  collation: null,
  primaryKeyOrdinal: 0,
  writable: true,
  autoIncrement: false,
  ...patch,
});

function details(): TableDetails {
  return {
    ref: { schema: "public", name: "orders", kind: "table" },
    columns: [
      col("id", { primaryKeyOrdinal: 1, nullable: false, autoIncrement: true }),
      col("customer_id"),
      col("status", { type: "varchar(20)", defaultValue: "'new'" }),
      col("note", { type: "text", comment: "free text" }),
    ],
    primaryKey: ["id"],
    indexes: [
      { name: "orders_pkey", columns: ["id"], unique: true, primary: true },
      { name: "idx_status", columns: ["status"], unique: false, primary: false },
    ],
    foreignKeys: [
      {
        name: "fk_customer",
        schema: "public",
        table: "orders",
        columns: ["customer_id"],
        refSchema: "public",
        refTable: "customers",
        refColumns: ["id"],
        onDelete: "CASCADE",
      },
    ],
    referencedBy: [],
    constraints: [{ name: "orders_pkey", type: "primary", definition: "PRIMARY KEY (id)" }],
    triggers: [],
    comment: "Orders",
  };
}

const keyOf = (draft: DesignDraft, name: string) => draft.columns.find((c) => c.name === name)!.key;

describe("draftFromDetails / no-op", () => {
  test("an untouched draft produces no changes", () => {
    const original = details();
    expect(diffDesign(original, draftFromDetails(original))).toEqual([]);
  });

  test("cosmetic differences are not changes", () => {
    const original = details();
    let draft = draftFromDetails(original);
    draft = updateColumn(draft, keyOf(draft, "status"), { type: " VARCHAR(20) ", defaultValue: " 'new' " });
    draft = updateColumn(draft, keyOf(draft, "note"), { comment: "free text " });
    draft = { ...draft, comment: " Orders ", name: "orders " };
    draft = updateForeignKey(draft, draft.foreignKeys[0].key, { onDelete: "cascade" });
    expect(diffDesign(original, draft)).toEqual([]);
  });

  test("the primary index is not offered as an editable index", () => {
    expect(draftFromDetails(details()).indexes.map((i) => i.name)).toEqual(["idx_status"]);
  });
});

describe("column changes", () => {
  test("alter only reports the fields that changed", () => {
    const original = details();
    let draft = draftFromDetails(original);
    draft = updateColumn(draft, keyOf(draft, "status"), { type: "varchar(50)", nullable: false });
    draft = updateColumn(draft, keyOf(draft, "note"), { defaultValue: "", comment: "" });
    expect(diffDesign(original, draft)).toEqual([
      { kind: "alter-column", column: "status", type: "varchar(50)", nullable: false },
      { kind: "alter-column", column: "note", comment: null },
    ]);
  });

  test("removing a default reports null", () => {
    const original = details();
    const draft = updateColumn(draftFromDetails(original), "col:status", { defaultValue: "  " });
    expect(diffDesign(original, draft)).toEqual([{ kind: "alter-column", column: "status", defaultValue: null }]);
  });

  test("rename plus alter uses the new name for the alter", () => {
    const original = details();
    const draft = updateColumn(draftFromDetails(original), "col:status", { name: "state", type: "text" });
    expect(diffDesign(original, draft)).toEqual([
      { kind: "rename-column", column: "status", to: "state" },
      { kind: "alter-column", column: "state", type: "text" },
    ]);
  });

  test("renaming a column keeps its index and foreign key untouched", () => {
    const original = details();
    let draft = updateColumn(draftFromDetails(original), "col:status", { name: "state" });
    draft = updateColumn(draft, "col:customer_id", { name: "client_id" });
    expect(diffDesign(original, draft)).toEqual([
      { kind: "rename-column", column: "customer_id", to: "client_id" },
      { kind: "rename-column", column: "status", to: "state" },
    ]);
  });

  test("add and drop columns", () => {
    const original = details();
    let draft = addColumn(draftFromDetails(original), "text");
    const added = draft.columns[draft.columns.length - 1].key;
    draft = updateColumn(draft, added, { name: "total", type: "numeric(12,2)", nullable: false, defaultValue: "0" });
    draft = dropColumn(draft, "col:note");
    expect(diffDesign(original, draft)).toEqual([
      { kind: "drop-column", column: "note" },
      {
        kind: "add-column",
        column: {
          name: "total",
          type: "numeric(12,2)",
          nullable: false,
          defaultValue: "0",
          primaryKey: false,
          autoIncrement: false,
          comment: null,
        },
      },
    ]);
  });

  test("dropping a new column removes it, an existing one can be restored", () => {
    const original = details();
    let draft = addColumn(draftFromDetails(original), "text");
    const added = draft.columns[draft.columns.length - 1].key;
    draft = dropColumn(draft, added);
    expect(draft.columns).toHaveLength(4);
    draft = restoreColumn(dropColumn(draft, "col:note"), "col:note");
    expect(diffDesign(original, draft)).toEqual([]);
  });

  test("dropping a column cascades to dependent indexes and foreign keys", () => {
    const original = details();
    const draft = dropColumn(draftFromDetails(original), "col:customer_id");
    expect(draft.foreignKeys[0].dropped).toBe(true);
    expect(diffDesign(original, draft)).toEqual([
      { kind: "drop-foreign-key", name: "fk_customer" },
      { kind: "drop-column", column: "customer_id" },
    ]);
  });

  test("column status markers", () => {
    const original = details();
    let draft = updateColumn(draftFromDetails(original), "col:status", { nullable: false });
    draft = dropColumn(addColumn(draft, "int"), "col:note");
    const statuses = draft.columns.map((c) => columnStatus(original, c));
    expect(statuses).toEqual(["unchanged", "unchanged", "modified", "dropped", "new"]);
  });
});

describe("ordering hazards", () => {
  test("a column may take the name of a dropped column (drop runs first)", () => {
    const original = details();
    let draft = dropColumn(draftFromDetails(original), "col:note");
    draft = updateColumn(draft, "col:status", { name: "note" });
    expect(diffDesign(original, draft)).toEqual([
      { kind: "drop-column", column: "note" },
      { kind: "rename-column", column: "status", to: "note" },
    ]);
    expect(validateDraft(draft)).toEqual([]);
  });

  test("dropping a key column drops the key before the column and re-creates it after", () => {
    const original = details();
    let draft = updateColumn(draftFromDetails(original), "col:customer_id", { primaryKey: true });
    draft = dropColumn(draft, "col:id");
    expect(diffDesign(original, draft)).toEqual([
      { kind: "set-primary-key", columns: [], constraintName: "orders_pkey" },
      { kind: "drop-column", column: "id" },
      { kind: "set-primary-key", columns: ["customer_id"], constraintName: "orders_pkey" },
    ]);
  });

  test("dropping the only key column only drops the key", () => {
    const original = details();
    const draft = dropColumn(draftFromDetails(original), "col:id");
    expect(diffDesign(original, draft)).toEqual([
      { kind: "set-primary-key", columns: [], constraintName: "orders_pkey" },
      { kind: "drop-column", column: "id" },
    ]);
  });

  test("swapping two column names is reported instead of failing mid-way", () => {
    let draft = draftFromDetails(details());
    draft = updateColumn(draft, "col:status", { name: "note" });
    draft = updateColumn(draft, "col:note", { name: "status" });
    expect(validateDraft(draft).map((i) => i.key)).toEqual(["renameConflict", "renameConflict"]);
  });

  test("renaming a new table carries its self-referencing foreign keys along", () => {
    let draft = renameNewTable(newTableDraft("int"), "node", "public");
    draft = addForeignKey(draft, "public");
    draft = updateForeignKey(draft, draft.foreignKeys[0].key, { refTable: "node", refColumns: ["id"] });
    draft = renameNewTable(draft, "tree_node", "public");
    expect(draft.foreignKeys[0].refTable).toBe("tree_node");
  });
});

describe("primary key", () => {
  test("adding a column to the key keeps the original order first", () => {
    const original = details();
    const draft = updateColumn(draftFromDetails(original), "col:customer_id", { primaryKey: true });
    expect(diffDesign(original, draft)).toEqual([
      { kind: "set-primary-key", columns: ["id", "customer_id"], constraintName: "orders_pkey" },
    ]);
  });

  test("removing every key column drops the key", () => {
    const original = details();
    const draft = updateColumn(draftFromDetails(original), "col:id", { primaryKey: false });
    expect(diffDesign(original, draft)).toEqual([
      { kind: "set-primary-key", columns: [], constraintName: "orders_pkey" },
    ]);
  });

  test("a new key column is added before the key changes", () => {
    const original = { ...details(), primaryKey: [], constraints: [], indexes: [] };
    original.columns = original.columns.map((c) => ({ ...c, primaryKeyOrdinal: 0 }));
    let draft = addColumn(draftFromDetails(original), "bigint");
    const key = draft.columns[draft.columns.length - 1].key;
    draft = updateColumn(draft, key, { name: "uid", primaryKey: true, nullable: false });
    const kinds = diffDesign(original, draft).map((c) => c.kind);
    expect(kinds).toEqual(["add-column", "set-primary-key"]);
    expect(diffDesign(original, draft)[1]).toEqual({ kind: "set-primary-key", columns: ["uid"] });
  });
});

describe("indexes and foreign keys", () => {
  test("a changed index is dropped and re-created", () => {
    const original = details();
    const draft = updateIndex(draftFromDetails(original), "idx:idx_status", { unique: true });
    expect(diffDesign(original, draft)).toEqual([
      { kind: "drop-index", name: "idx_status" },
      { kind: "add-index", name: "idx_status", columns: ["status"], unique: true },
    ]);
    expect(indexStatus(original, draft.indexes[0])).toBe("modified");
  });

  test("new and dropped indexes", () => {
    const original = details();
    let draft = dropIndex(addIndex(draftFromDetails(original)), "idx:idx_status");
    const added = draft.indexes[1];
    draft = updateIndex(draft, added.key, { name: "idx_note", columns: ["col:note", "col:id"] });
    expect(diffDesign(original, draft)).toEqual([
      { kind: "drop-index", name: "idx_status" },
      { kind: "add-index", name: "idx_note", columns: ["note", "id"], unique: false },
    ]);
  });

  test("foreign key edits drop first and add last", () => {
    const original = details();
    let draft = updateForeignKey(draftFromDetails(original), "fk:fk_customer", { onDelete: "SET NULL" });
    draft = addForeignKey(draft, "public");
    const fk = draft.foreignKeys[1];
    draft = updateForeignKey(draft, fk.key, {
      name: "fk_status",
      columns: ["col:status"],
      refTable: "statuses",
      refColumns: ["code"],
    });
    expect(diffDesign(original, draft)).toEqual([
      { kind: "drop-foreign-key", name: "fk_customer" },
      {
        kind: "add-foreign-key",
        name: "fk_customer",
        columns: ["customer_id"],
        refSchema: "public",
        refTable: "customers",
        refColumns: ["id"],
        onDelete: "SET NULL",
      },
      {
        kind: "add-foreign-key",
        name: "fk_status",
        columns: ["status"],
        refSchema: "public",
        refTable: "statuses",
        refColumns: ["code"],
      },
    ]);
  });

  test("dropping a foreign key", () => {
    const original = details();
    const draft = dropForeignKey(draftFromDetails(original), "fk:fk_customer");
    expect(diffDesign(original, draft)).toEqual([{ kind: "drop-foreign-key", name: "fk_customer" }]);
  });
});

describe("table level", () => {
  test("rename and comment come last, rename after everything else", () => {
    const original = details();
    let draft = updateColumn(draftFromDetails(original), "col:note", { type: "varchar(200)" });
    draft = { ...draft, name: "purchase_orders", comment: "" };
    expect(diffDesign(original, draft)).toEqual([
      { kind: "alter-column", column: "note", type: "varchar(200)" },
      { kind: "table-comment", comment: null },
      { kind: "rename-table", to: "purchase_orders" },
    ]);
  });
});

describe("new tables", () => {
  test("create changes carry the primary key flag on the column", () => {
    let draft = newTableDraft("integer");
    draft = addColumn({ ...draft, name: "tags", comment: "Tags" }, "text");
    const key = draft.columns[1].key;
    draft = updateColumn(draft, key, { name: "label", nullable: false });
    draft = addIndex(draft);
    draft = updateIndex(draft, draft.indexes[0].key, { columns: [key], unique: true });
    expect(createChanges(draft)).toEqual([
      {
        kind: "add-column",
        column: {
          name: "id",
          type: "integer",
          nullable: false,
          defaultValue: null,
          primaryKey: true,
          autoIncrement: true,
          comment: null,
        },
      },
      {
        kind: "add-column",
        column: {
          name: "label",
          type: "text",
          nullable: false,
          defaultValue: null,
          primaryKey: false,
          autoIncrement: false,
          comment: null,
        },
      },
      { kind: "add-index", name: "idx_tags_1", columns: ["label"], unique: true },
      { kind: "table-comment", comment: "Tags" },
    ]);
  });

  test("columns can be reordered", () => {
    let draft = addColumn(newTableDraft("int"), "text");
    const second = draft.columns[1].key;
    draft = moveColumn(draft, second, -1);
    expect(draft.columns[0].key).toBe(second);
    expect(moveColumn(draft, second, -1)).toBe(draft);
  });
});

describe("validation", () => {
  test("valid drafts have no issues", () => {
    expect(validateDraft(draftFromDetails(details()))).toEqual([]);
  });

  test("reports missing names, duplicates and broken constraints", () => {
    let draft = { ...newTableDraft("int"), name: " " };
    draft = addColumn(draft, "text");
    draft = updateColumn(draft, draft.columns[1].key, { name: "ID" });
    draft = addColumn(draft, "");
    draft = updateColumn(draft, draft.columns[2].key, { name: "x" });
    draft = addColumn(draft, "int");
    draft = addForeignKey(draft, "public");
    draft = addIndex(draft);
    const keys = validateDraft(draft).map((i) => i.key);
    expect(keys).toEqual([
      "tableNameRequired",
      "columnTypeRequired",
      "columnNameRequired",
      "duplicateColumn",
      "indexColumnsRequired",
      "foreignKeyTargetRequired",
      "foreignKeyColumnMismatch",
    ]);
  });

  test("constraints on dropped columns are reported", () => {
    let draft = draftFromDetails(details());
    draft = addIndex(draft);
    draft = updateIndex(draft, draft.indexes[1].key, { columns: ["col:note"] });
    draft = { ...draft, columns: draft.columns.map((c) => (c.key === "col:note" ? { ...c, dropped: true } : c)) };
    expect(validateDraft(draft)).toEqual([
      { key: "usesDroppedColumn", params: { name: draft.indexes[1].name, column: "note" } },
    ]);
  });
});
