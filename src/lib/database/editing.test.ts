import { describe, expect, it } from "vitest";
import type { DbColumn, DbColumnNode, DbSchemaTree, DbValue } from "@/services/database";
import {
  NO_EDITS, changeCount, editPlan, gridRows, isPlan, reduceEdits, resultRowKey, toChanges,
  type EditAction, type EditPlan, type StagedEdits,
} from "./editing";

const text = (v: string): DbValue => ({ t: "text", v });
const int = (v: number): DbValue => ({ t: "int", v });
const NULL: DbValue = { t: "null" };
const rows: DbValue[][] = [[int(1), text("Ann"), NULL], [int(2), text("Bob"), text("x")]];

const run = (...actions: EditAction[]): StagedEdits => actions.reduce(reduceEdits, NO_EDITS);
const set = (row: number, col: number, value: string | null): EditAction =>
  ({ type: "set", row: resultRowKey(row), cells: { [col]: value }, original: rows[row] });

const node = (name: string, type_name = "text", primary_key = false): DbColumnNode =>
  ({ name, type_name, nullable: !primary_key, primary_key });
const col = (name: string, type_name = "text"): DbColumn => ({ name, type_name });
const users = [node("id", "integer", true), node("name"), node("note"), node("avatar", "bytea")];
const tree: DbSchemaTree = {
  schemas: [
    { name: "public", tables: [{ name: "users", kind: "table", columns: users }, { name: "v", kind: "view", columns: users }] },
    { name: "audit", tables: [{ name: "users", kind: "table", columns: users }] },
  ],
};
const columns = [col("id", "int4"), col("name"), col("note")];
const source = (table: string, schema: string | null = null) => ({ schema, table });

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

  it("explains why a result can't be edited", () => {
    expect(editPlan("postgres", tree, source("users"), columns, true)).toBe("readOnly");
    expect(editPlan("postgres", tree, null, columns, false)).toBe("noTable");
    expect(editPlan("postgres", tree, source("v"), columns, false)).toBe("noTable");
    expect(editPlan("mysql", tree, source("users"), columns, false)).toBe("noTable");
    expect(editPlan("postgres", tree, source("users"), [col("name")], false)).toBe("noKey");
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
      { kind: "delete", key: { id: "1" }, values: {}, original: {} },
      { kind: "update", key: { id: "2" }, values: { name: "Bo", note: null }, original: { name: "Bob", note: "x" } },
      { kind: "insert", key: {}, values: { id: "3", note: null }, original: {} },
    ]);
  });

  it("skips the edits of a row staged for deletion", () => {
    const s = run(set(0, 1, "Anna"), { type: "toggleDelete", rows: ["r0"] }).current;
    expect(toChanges(plan, rows, s).map((c) => c.kind)).toEqual(["delete"]);
  });
});
