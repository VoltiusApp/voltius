import { describe, expect, it } from "vitest";
import type { DbColumn, DbColumnNode, DbValue } from "@/services/database";
import type { EditPlan, GridRow, RowState } from "./editing";
import { MAX_PASTE_CELLS, holdsWholeResult, parseClipboardTable, planPaste, type PasteTarget } from "./paste";

const text = (v: string): DbValue => ({ t: "text", v });
const int = (v: number): DbValue => ({ t: "int", v });
const node = (name: string, type_name: string, primary_key: boolean, nullable: boolean): DbColumnNode =>
  ({ name, type_name, nullable, primary_key, generated: false, comparable: true });

const columns: DbColumn[] = [{ name: "id", type_name: "int4" }, { name: "name", type_name: "text" }, { name: "total", type_name: "int4" }];
const plan: EditPlan = {
  target: { schema: "public", table: "orders", primaryKey: ["id"] },
  columns: [node("id", "integer", true, false), node("name", "text", false, true), null],
  key: [0],
};
const gridRow = (key: string, original: DbValue[], state: RowState = "clean"): GridRow =>
  ({ key, cells: original, original, state, edited: new Set<number>(), unset: new Set<number>() });
const rows = [
  gridRow("r0", [int(1), text("Ann"), int(10)]),
  gridRow("r1", [int(2), text("Bob"), int(20)]),
  gridRow("r2", [int(3), text("Cy"), int(30)], "deleted"),
];

const target = (over: Partial<PasteTarget> = {}): PasteTarget =>
  ({ columns, plan, rows, anchor: { row: "r0", col: 0 }, selected: new Set(), complete: false, ...over });

describe("parseClipboardTable", () => {
  it.each<[string, string[][]]>([
    ["a\tb\nc\td\n", [["a", "b"], ["c", "d"]]],
    ["x", [["x"]]],
    ['"multi\nline"\tz', [["multi\nline", "z"]]],
    ["a,b\nc,d", [["a", "b"], ["c", "d"]]],
    ["a\nb", [["a"], ["b"]]],
    ['"say ""hi"""', [['say "hi"']]],
    ["a,b", [["a,b"]]],
    ["", []],
  ])("parses %j", (input, expected) => {
    expect(parseClipboardTable(input)).toEqual(expected);
  });
});

describe("planPaste", () => {
  it("pastes a block from the active cell, one set per row", () => {
    expect(planPaste("5\tann\n6\tbob", target())).toEqual({
      action: {
        type: "batch",
        actions: [
          { type: "set", row: "r0", cells: { 0: "5", 1: "ann" }, original: rows[0].original },
          { type: "set", row: "r1", cells: { 0: "6", 1: "bob" }, original: rows[1].original },
        ],
      },
      pasted: 4,
      skipped: 0,
    });
  });

  it("skips a header line naming the target columns", () => {
    expect(planPaste("id\tname\n5\tann", target())).toEqual({
      action: { type: "batch", actions: [{ type: "set", row: "r0", cells: { 0: "5", 1: "ann" }, original: rows[0].original }] },
      pasted: 2,
      skipped: 0,
    });
    expect(planPaste("id\tname", target())).toMatchObject({ pasted: 2 });
  });

  it("fills one value into every selected row", () => {
    expect(planPaste("z", target({ anchor: { row: "r0", col: 1 }, selected: new Set(["r0", "r1"]) }))).toEqual({
      action: {
        type: "batch",
        actions: [
          { type: "set", row: "r0", cells: { 1: "z" }, original: rows[0].original },
          { type: "set", row: "r1", cells: { 1: "z" }, original: rows[1].original },
        ],
      },
      pasted: 2,
      skipped: 0,
    });
  });

  it("reads an empty cell as NULL in a nullable column and as empty text otherwise", () => {
    expect(planPaste("\t", target())).toEqual({
      action: { type: "batch", actions: [{ type: "set", row: "r0", cells: { 0: "", 1: null }, original: rows[0].original }] },
      pasted: 2,
      skipped: 0,
    });
  });

  it("skips read-only columns, deleted rows and preview values, and counts them", () => {
    const preview = gridRow("r1", [int(2), { t: "text_preview", v: { len: 9000, text: "long" } }, int(20)]);
    const result = planPaste("1\ta\tx\n2\tb\ty\n3\tc\tz", target({ rows: [rows[0], preview, rows[2]] }));
    expect(result).toEqual({
      action: {
        type: "batch",
        actions: [
          { type: "set", row: "r0", cells: { 0: "1", 1: "a" }, original: rows[0].original },
          { type: "set", row: "r1", cells: { 0: "2" }, original: preview.original },
        ],
      },
      pasted: 3,
      skipped: 6,
    });
  });

  it("skips a binary value the grid shows as read-only", () => {
    const bytes = gridRow("r1", [int(2), { t: "bytes", v: { hex: "abcd", len: 2 } }, int(20)]);
    expect(planPaste("2\t0xabcd", target({ anchor: { row: "r1", col: 0 }, rows: [rows[0], bytes] }))).toEqual({
      action: { type: "batch", actions: [{ type: "set", row: "r1", cells: { 0: "2" }, original: bytes.original }] },
      pasted: 1,
      skipped: 1,
    });
  });

  it("stages nothing when every cell lands on a skipped spot", () => {
    expect(planPaste("x", target({ anchor: { row: "r2", col: 0 } }))).toEqual({ action: null, pasted: 0, skipped: 1 });
    expect(planPaste("", target())).toEqual({ action: null, pasted: 0, skipped: 0 });
  });

  it("adds rows past the end only when every row is loaded", () => {
    const anchor = { row: "r1", col: 0 };
    const set = { type: "set", row: "r1", cells: { 0: "7" }, original: rows[1].original };
    expect(planPaste("7\n8\n9\n10", target({ anchor, complete: true }))).toEqual({
      action: { type: "batch", actions: [set, { type: "add", cells: { 0: "9" } }, { type: "add", cells: { 0: "10" } }] },
      pasted: 3,
      skipped: 1,
    });
    expect(planPaste("7\n8\n9\n10", target({ anchor, complete: false }))).toEqual({
      action: { type: "batch", actions: [set] },
      pasted: 1,
      skipped: 3,
    });
  });

  it("skips cells past the last column", () => {
    expect(planPaste("a\tb\tc", target({ anchor: { row: "r0", col: 1 } }))).toEqual({
      action: { type: "batch", actions: [{ type: "set", row: "r0", cells: { 1: "a" }, original: rows[0].original }] },
      pasted: 1,
      skipped: 2,
    });
  });

  it("refuses a paste over the cell limit", () => {
    expect(planPaste(Array(MAX_PASTE_CELLS + 1).fill("x").join("\t"), target())).toEqual({ tooLarge: true });
    expect(planPaste(Array(MAX_PASTE_CELLS).fill("x").join("\t"), target())).not.toEqual({ tooLarge: true });
  });
});

describe("holdsWholeResult", () => {
  const result = (n: number, truncated = false) =>
    ({ columns, rows: Array.from({ length: n }, () => [int(1), text("a"), int(2)]), summary: { rows_affected: null, truncated, elapsed_ms: 1 } });
  const browse = (more: boolean) => ({ key: ["id"], more, after: null, loadingSince: null, error: null, estimate: null, exact: null });

  it("needs every row shown and none left to load", () => {
    expect(holdsWholeResult({ result: result(3), browse: null }, 3)).toBe(true);
    expect(holdsWholeResult({ result: result(3, true), browse: null }, 3)).toBe(false);
    expect(holdsWholeResult({ result: result(3), browse: browse(false) }, 3)).toBe(true);
    expect(holdsWholeResult({ result: result(3), browse: browse(true) }, 3)).toBe(false);
    expect(holdsWholeResult({ result: null, browse: null }, 0)).toBe(false);
  });

  it("is false while a search hides some rows", () => {
    expect(holdsWholeResult({ result: result(3), browse: null }, 1)).toBe(false);
    expect(holdsWholeResult({ result: result(3), browse: browse(false) }, 2)).toBe(false);
  });
});
