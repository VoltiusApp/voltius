import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import {
  listObjects,
  describeTable,
  tableInfo,
  pageQuery,
} from "../../src/lib/database/catalog.ts";
import { importCsv } from "../../src/lib/database/csv.ts";
import { insertScript } from "../../src/lib/database/sqlExport.ts";

test("SQLite catalog, generated columns, filtered paging and INSERT export round-trip", (t) => {
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  db.exec(
    'CREATE TABLE "strange.table"(id INTEGER PRIMARY KEY, label TEXT, payload BLOB, derived TEXT GENERATED ALWAYS AS (upper(label)) STORED)',
  );
  function rows({ sql, parameters }) {
    const s = db.prepare(sql);
    s.setReturnArrays(true);
    s.setReadBigInts(true);
    return s.all(...parameters);
  }
  const [schema, name, kind, canEdit] = rows(
    listObjects("sqlite", "strange."),
  )[0];
  const object = { schema, name, kind, editable: Number(canEdit) === 1 };
  const info = tableInfo(object, rows(describeTable("sqlite", object)));
  assert.deepEqual(info.primaryKey, [0]);
  assert.equal(info.columns[3].writable, false);
  const data = [
    9007199254740993n,
    "A_% 'x\u0000y",
    new Uint8Array([0, 255]),
    "GENERATED",
  ];
  db.exec(insertScript("sqlite", info, [data]));
  const result = rows(
    pageQuery("sqlite", info, 0, {
      filterColumn: 1,
      contains: "_%",
      sort: 0,
      descending: true,
    }),
  );
  assert.equal(result.length, 1);
  assert.equal(result[0][0], data[0]);
  assert.deepEqual(result[0][2], data[2]);
  // Use SQLite's bytes here: some sqlite client text bindings stop at NUL.
  assert.equal(
    db.prepare('SELECT hex(label) AS b FROM "strange.table"').get().b,
    Buffer.from(data[1]).toString("hex").toUpperCase(),
  );
  assert.deepEqual(rows(pageQuery("sqlite", info, 1)), []);
});
const table = {
  schema: "main",
  name: "t",
  columns: [
    { name: "id", writable: true },
    { name: "label", writable: true },
    { name: "derived", writable: false },
  ],
  primaryKey: [0],
};
test("CSV preserves quoted newlines, quotes, trailing empty fields and explicit nulls", () => {
  const input = '\uFEFFid,label\r\n1,"a\r\nb, ""c"""\r\n2,\\N\r\n3,"\\N"\r\n4,';
  const edits = importCsv(input, table, true);
  assert.deepEqual(
    edits.map((e) => e.values.get(1)),
    ['a\r\nb, "c"', null, "\\N", ""],
  );
});
test("malformed CSV and non-writable headers fail before a transaction starts", () => {
  for (const s of [
    "id,id\n1,2",
    "derived\nx",
    "id,label\n42",
    'id\n"unclosed',
    'id\n"ok"x',
    'id\nbad"quote',
  ]) {
    assert.throws(() => importCsv(s, table, false));
  }
});
