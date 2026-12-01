import { test } from "node:test";
import assert from "node:assert/strict";
import { importTypedRows } from "../../src/lib/database/typedImport.ts";
test("typed import preserves binary, null and 64-bit keys and rejects ambiguous generated fields", () => {
  const table = {
    columns: ["n", "b", "label", "computed"].map((name, i) => ({
      name,
      writable: i !== 3,
    })),
  };
  const lines = [
    JSON.stringify({ columns: table.columns.map((c) => c.name) }),
    JSON.stringify([
      { type: "integer", value: "9007199254740993" },
      { type: "blob", value: "AP8=" },
      { type: "null" },
      { type: "text", value: "x" },
    ]),
  ].join("\n");
  assert.throws(() => importTypedRows(lines, table, false), /generated/);
  const [edit] = importTypedRows(lines, table, true);
  assert.deepEqual(
    [...edit.values],
    [
      [0, 9007199254740993n],
      [1, new Uint8Array([0, 255])],
      [2, null],
    ],
  );
  assert.throws(
    () =>
      importTypedRows(lines.replace("9007199254740993", "nan"), table, true),
    /line 2/,
  );
});
