import { describe, expect, it } from "vitest";
import type { DbColumn, DbColumnNode, DbSchemaTree, DbTableDetails, DbValue } from "@/services/database";
import {
  NO_EDITS, changeCount, columnMarks, editPlan, gridRows, isPlan, reduceEdits, requestedEdits, resultIndex, resultRowKey, toChanges,
  type EditAction, type EditPlan, type RequestedChange, type StagedEdits,
} from "./editing";
import { schemaNode } from "./schemaTestFixtures";

const text = (v: string): DbValue => ({ t: "text", v });
const int = (v: number): DbValue => ({ t: "int", v });
const NULL: DbValue = { t: "null" };
const rows: DbValue[][] = [[int(1), text("Ann"), NULL], [int(2), text("Bob"), text("x")]];

const run = (...actions: EditAction[]): StagedEdits => actions.reduce(reduceEdits, NO_EDITS);
const set = (row: number, col: number, value: string | null): EditAction =>
  ({ type: "set", row: resultRowKey(row), cells: { [col]: value }, original: rows[row] });

const node = (name: string, type_name = "text", primary_key = false, extra: Partial<DbColumnNode> = {}): DbColumnNode =>
  ({ name, type_name, nullable: !primary_key, primary_key, generated: false, comparable: true, ...extra });
const col = (name: string, type_name = "text"): DbColumn => ({ name, type_name });
const users = [node("id", "integer", true), node("name"), node("note"), node("avatar", "bytea")];
const counters = [node("id", "integer", true, { generated: true }), node("total", "integer", false, { generated: true }), node("label")];
const floats = [node("x", "double precision", true, { comparable: false }), node("name")];
const tree: DbSchemaTree = {
  schemas: [
    schemaNode({
      tables: [
        { name: "users", kind: "table", columns: users },
        { name: "v", kind: "view", columns: users },
        { name: "counters", kind: "table", columns: counters },
        { name: "points", kind: "table", columns: floats },
      ],
    }),
    schemaNode({ name: "audit", tables: [{ name: "users", kind: "table", columns: users }] }),
  ],
};
const columns = [col("id", "int4"), col("name"), col("note")];
const source = (table: string, schema: string | null = "public") => ({ schema, table });

describe("reduceEdits", () => {
  it("stages a cell and drops it again when set back to the loaded value", () => {
    const edited = run(set(0, 1, "Anna"));
    expect(edited.current.cells).toEqual({ 0: { 1: "Anna" } });
    expect(changeCount(edited.current)).toBe(1);
    expect(run(set(0, 1, "Anna"), set(0, 1, "Ann")).current.cells).toEqual({});
  });

  it("tells NULL from an empty string", () => {
    expect(run(set(0, 2, null)).current.cells).toEqual({});
    expect(run(set(0, 2, "")).current.cells).toEqual({ 0: { 2: "" } });
    expect(run(set(1, 2, null)).current.cells).toEqual({ 1: { 2: null } });
  });

  it("toggles deletion, and removes a new row instead of deleting it", () => {
    const deleted = run({ type: "toggleDelete", rows: ["r0", "r1"] });
    expect(deleted.current.deleted).toEqual([0, 1]);
    expect(reduceEdits(deleted, { type: "toggleDelete", rows: ["r0", "r1"] }).current.deleted).toEqual([]);
    const added = run({ type: "add" }, { type: "add" }, { type: "toggleDelete", rows: ["n1"] });
    expect(added.current.added.map((r) => r.id)).toEqual([2]);
  });

  it("does not count an edit to a deleted row twice", () => {
    const s = run(set(0, 1, "Anna"), { type: "toggleDelete", rows: ["r0"] }).current;
    expect(changeCount(s)).toBe(1);
  });

  it("stages a batch as one undo step", () => {
    const s = run({ type: "batch", actions: [set(0, 1, "Anna"), { type: "add", cells: { 0: "x" } }, { type: "toggleDelete", rows: ["r2"] }] });
    expect(changeCount(s.current)).toBe(3);
    expect(s.past).toHaveLength(1);
    expect(reduceEdits(s, { type: "undo" }).current).toEqual(NO_EDITS.current);
  });

  it("records no step for a batch that changes nothing", () => {
    const s = run(set(0, 1, "Anna"));
    expect(reduceEdits(s, { type: "batch", actions: [set(0, 1, "Anna")] })).toBe(s);
    expect(reduceEdits(NO_EDITS, { type: "batch", actions: [set(0, 1, "Ann")] })).toBe(NO_EDITS);
  });

  it("records no step for a batch whose every action is a no-op, and leaves the snapshot before a batch untouched", () => {
    const s = run(set(0, 1, "Anna"), { type: "add", cells: { 0: "x" } });
    const noop: EditAction = { type: "batch", actions: [set(0, 1, "Anna"), { type: "set", row: "n1", cells: { 0: "x" } }, { type: "toggleDelete", rows: [] }] };
    expect(reduceEdits(s, noop)).toBe(s);
    const before = structuredClone(s.current);
    const next = reduceEdits(s, { type: "batch", actions: [set(0, 1, "Ann"), { type: "set", row: "n1", cells: { 0: "y" } }, { type: "add" }] });
    expect(s.current).toEqual(before);
    expect(next.current.cells).toEqual({});
    expect(next.current.added).toEqual([{ id: 1, values: { 0: "y" } }, { id: 2, values: {} }]);
  });

  it("stages a batch of many rows as one step", () => {
    const many = Array.from({ length: 20_000 }, (_, i): EditAction => ({ type: "set", row: resultRowKey(i), cells: { 0: "v" }, original: [int(i)] }));
    const s = run({ type: "batch", actions: many });
    expect(Object.keys(s.current.cells)).toHaveLength(20_000);
    expect(s.past).toHaveLength(1);
  });

  it("undoes one step at a time and records no step for a no-op", () => {
    const s = run(set(0, 1, "Anna"), { type: "add" }, set(0, 1, "Anna"));
    expect(s.past).toHaveLength(2);
    const once = reduceEdits(s, { type: "undo" });
    expect(once.current.added).toEqual([]);
    expect(reduceEdits(once, { type: "undo" }).current).toEqual(NO_EDITS.current);
    expect(reduceEdits(NO_EDITS, { type: "undo" })).toBe(NO_EDITS);
    expect(reduceEdits(s, { type: "discard" })).toBe(NO_EDITS);
  });
});

describe("gridRows", () => {
  it("overlays staged values, tints, and appends new rows with unset columns", () => {
    const s = run(set(1, 1, "Bo"), { type: "toggleDelete", rows: ["r0"] }, { type: "add" }, { type: "set", row: "n1", cells: { 0: "9" } }).current;
    const shown = gridRows(rows, [0, 1], s, 3);
    expect(shown.map((r) => r.state)).toEqual(["deleted", "edited", "added"]);
    expect(shown[1].cells[1]).toEqual(text("Bo"));
    expect(shown[1].original[1]).toEqual(text("Bob"));
    expect([...shown[2].unset]).toEqual([1, 2]);
    expect(shown[2].cells[0]).toEqual(text("9"));
  });
});

describe("editPlan", () => {
  it("maps a single table's columns and its primary key", () => {
    const plan = editPlan("postgres", tree, source("users"), columns, false);
    if (!isPlan(plan)) throw new Error(plan);
    expect(plan.target).toEqual({ schema: "public", table: "users", primaryKey: ["id"] });
    expect(plan.key).toEqual([0]);
    expect(plan.columns.map((c) => c?.name)).toEqual(["id", "name", "note"]);
  });

  it("matches names regardless of case when only one fits, and keeps binary columns read-only", () => {
    const plan = editPlan("mysql", tree, source("USERS", "audit"), [col("ID"), col("avatar", "blob")], false);
    if (!isPlan(plan)) throw new Error(plan);
    expect(plan.target.schema).toBe("audit");
    expect(plan.columns.map((c) => c?.name ?? null)).toEqual(["id", null]);
  });

  it("keeps generated columns read-only, an identity key included", () => {
    const plan = editPlan("postgres", tree, source("counters"), [col("id", "int4"), col("total", "int4"), col("label")], false);
    if (!isPlan(plan)) throw new Error(plan);
    expect(plan.key).toEqual([0]);
    expect(plan.columns.map((c) => c?.name ?? null)).toEqual([null, null, "label"]);
  });

  it("explains why a result can't be edited", () => {
    expect(editPlan("postgres", tree, source("users"), columns, true)).toBe("readOnly");
    expect(editPlan("postgres", tree, null, columns, false)).toBe("noTable");
    expect(editPlan("postgres", tree, source("v"), columns, false)).toBe("noTable");
    expect(editPlan("postgres", tree, source("users", "nowhere"), columns, false)).toBe("noTable");
    expect(editPlan("postgres", tree, source("users", null), columns, false)).toBe("noSchema");
    expect(editPlan("postgres", tree, source("users"), [col("name")], false)).toBe("noKey");
    expect(editPlan("postgres", tree, source("users"), [...columns, col("NAME")], false)).toBe("duplicateColumns");
    expect(editPlan("postgres", tree, source("points"), [col("x", "float8"), col("name")], false)).toBe("keyType");
  });
});

describe("toChanges", () => {
  const plan = editPlan("postgres", tree, source("users"), columns, false) as EditPlan;

  it("orders deletes, updates and inserts, keyed by the loaded primary key", () => {
    const s = run(
      { type: "add" },
      { type: "set", row: "n1", cells: { 0: "3", 2: null } },
      set(1, 1, "Bo"),
      set(1, 2, null),
      { type: "toggleDelete", rows: ["r0"] },
    ).current;
    expect(toChanges(plan, rows, s)).toEqual([
      {
        kind: "delete",
        key: { id: "1" },
        kinds: { id: "int", name: "text" },
        values: {},
        original: { id: "1", name: "Ann", note: null },
      },
      {
        kind: "update",
        key: { id: "2" },
        kinds: { id: "int", name: "text", note: "text" },
        values: { name: "Bo", note: null },
        original: { name: "Bob", note: "x" },
      },
      { kind: "insert", key: {}, values: { id: "3", note: null }, original: {} },
    ]);
  });

  it("keys a row by a key column it can't write", () => {
    const counted = editPlan("postgres", tree, source("counters"), [col("id", "int4"), col("label")], false) as EditPlan;
    const s = run({ type: "toggleDelete", rows: ["r0"] }).current;
    const [deleted] = toChanges(counted, [[int(7), text("seven")]], s);
    expect(deleted).toMatchObject({ key: { id: "7" }, original: { id: "7", label: "seven" } });
  });

  it("leaves a previewed value out of the conflict check, never comparing or writing the preview", () => {
    const preview: DbValue = { t: "text_preview", v: { len: 5000, text: "long" } };
    const previewed: DbValue[][] = [[int(1), text("Ann"), preview]];
    const s = run({ type: "set", row: resultRowKey(0), cells: { 1: "Anna" }, original: previewed[0] }).current;
    const [updated] = toChanges(plan, previewed, s);
    expect(updated).toMatchObject({ kind: "update", values: { name: "Anna" } });
    expect(updated.original).toEqual({ name: "Ann" });
    const deleted = toChanges(plan, previewed, run({ type: "toggleDelete", rows: ["r0"] }).current)[0];
    expect(deleted.original).toEqual({ id: "1", name: "Ann" });
  });

  it("refuses an edit made over a preview, keeping the other cells", () => {
    const preview: DbValue = { t: "text_preview", v: { len: 5000, text: "long" } };
    const original = [int(1), text("Ann"), preview];
    const s = run({ type: "set", row: resultRowKey(0), cells: { 1: "Anna", 2: "long… plus" }, original }).current;
    expect(s.cells[0]).toEqual({ 1: "Anna" });
  });

  it("finds the result row a grid row shows", () => {
    expect(resultIndex(resultRowKey(4))).toBe(4);
    expect(resultIndex("n1")).toBeNull();
  });

  it("skips the edits of a row staged for deletion", () => {
    const s = run(set(0, 1, "Anna"), { type: "toggleDelete", rows: ["r0"] }).current;
    expect(toChanges(plan, rows, s).map((c) => c.kind)).toEqual(["delete"]);
  });
});

describe("requestedEdits", () => {
  const plan = editPlan("postgres", tree, source("users"), columns, false) as EditPlan;
  const stage = (changes: RequestedChange[], from = NO_EDITS) => {
    const out = requestedEdits(plan, columns, rows, from.current, changes);
    return "actions" in out ? out.actions.reduce(reduceEdits, from) : out.errors;
  };

  it("stages inserts, updates and deletes through the grid's actions", () => {
    const staged = stage([
      { kind: "insert", values: { id: 3, NAME: "Cy" } },
      { kind: "update", key: { id: 2 }, values: { note: null, name: "Bo" } },
      { kind: "delete", key: { name: "Ann" } },
    ]) as StagedEdits;
    expect(staged.current).toEqual({ cells: { 1: { 1: "Bo", 2: null } }, added: [{ id: 1, values: { 0: "3", 1: "Cy" } }], deleted: [0], nextId: 2 });
    expect(staged.past).toHaveLength(3);
    expect(toChanges(plan, rows, staged.current).map((c) => c.kind)).toEqual(["delete", "update", "insert"]);
  });

  it("keeps a row the user already staged for deletion deleted", () => {
    const deleted = run({ type: "toggleDelete", rows: ["r0"] });
    expect(stage([{ kind: "delete", key: { id: "1" } }], deleted)).toBe(deleted);
  });

  it("lists every problem and stages nothing", () => {
    expect(stage([
      { kind: "update", key: { id: 9 }, values: { name: "x" } },
      { kind: "update", key: { nope: 1 }, values: { name: "x" } },
      { kind: "update", key: { id: 1 } },
      { kind: "delete", key: { id: 1 }, values: { name: "x" } },
      { kind: "delete" },
      { kind: "insert", key: { id: 1 }, values: { id: null, missing: "y" } },
    ])).toEqual([
      'changes[0]: key {"id":9} matches 0 loaded rows, not one',
      'changes[1]: unknown column "nope" (the result has id, name, note)',
      "changes[2]: an update needs `values`",
      "changes[3]: a delete takes no `values`",
      "changes[4]: needs a `key` naming the row",
      "changes[5]: an insert takes no `key`",
      'changes[5]: column "id" doesn\'t accept NULL',
      'changes[5]: unknown column "missing" (the result has id, name, note)',
    ]);
  });

  it("refuses a key that matches several loaded rows, and a column the grid can't write", () => {
    const counted = editPlan("postgres", tree, source("counters"), [col("id", "int4"), col("total", "int4"), col("label")], false) as EditPlan;
    const loaded = [[int(1), int(5), text("a")], [int(2), int(5), text("a")]];
    expect(requestedEdits(counted, [col("id"), col("total"), col("label")], loaded, NO_EDITS.current, [
      { kind: "update", key: { label: "a" }, values: { label: "b" } },
      { kind: "update", key: { id: 1 }, values: { total: 6 } },
    ])).toEqual({ errors: [
      'changes[0]: key {"label":"a"} matches 2 loaded rows, not one',
      'changes[1]: column "total" can\'t be edited',
    ] });
  });
});

describe("columnMarks", () => {
  it("marks primary and foreign key columns by name", () => {
    const orders = [node("id", "integer", true), node("user_id", "integer"), node("note")];
    const withOrders: DbSchemaTree = { schemas: [schemaNode({ tables: [{ name: "orders", kind: "table", columns: orders }] })] };
    const ref = { schema: "public", table: "orders" };
    const details: DbTableDetails = {
      columns: [], indexes: [], comment: null, ddl: "",
      constraints: [{ name: "orders_user_fk", kind: "foreign_key", columns: ["user_id"], definition: "", references: null }],
    };
    const shown = [col("note"), col("user_id"), col("id"), col("extra")];
    expect(columnMarks(withOrders, ref, shown, details)).toEqual([null, "foreign", "primary", null]);
    expect(columnMarks(withOrders, ref, shown, null)).toEqual([null, null, "primary", null]);
    expect(columnMarks(null, ref, [col("id")], null)).toEqual([null]);
  });
});
