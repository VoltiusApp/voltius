import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { sqliteRunner } from "./sqliteRunner.mjs";
import {
  coerceCell,
  copyTableRows,
  dependencyOrder,
  dumpScript,
  dumpScriptWith,
  guessMapping,
  importEdits,
  parseImportFile,
} from "../../src/lib/database/transfer.ts";
import { splitStatements } from "../../src/lib/database/sqlText.ts";
import { serialize } from "../../src/lib/database/exporters.ts";

const column = (name, extra = {}) => ({
  name, type: "TEXT", nullable: true, defaultValue: null, comment: null, collation: null,
  primaryKeyOrdinal: 0, writable: true, autoIncrement: false, ...extra,
});
const details = (schema, name, columns, foreignKeys = [], primaryKey = []) => ({
  ref: { schema, name, kind: "table" }, columns, primaryKey, indexes: [], foreignKeys,
  referencedBy: [], constraints: [], triggers: [], comment: null,
});
const fk = (refTable, refSchema = "main") => ({ name: "fk_" + refTable, schema: "main", table: "", columns: ["x"], refSchema, refTable, refColumns: ["id"] });

function schemaDb(t) {
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  db.exec(`CREATE TABLE child (id INTEGER PRIMARY KEY, parent_id INTEGER REFERENCES parent(id), note TEXT, data BLOB, twice INTEGER GENERATED ALWAYS AS (id * 2) VIRTUAL);
    CREATE TABLE parent (id INTEGER PRIMARY KEY, name TEXT NOT NULL, ratio REAL);
    CREATE INDEX child_parent ON child(parent_id);
    CREATE VIEW parent_names AS SELECT name FROM parent;
    CREATE VIEW names_upper AS SELECT upper(name) AS n FROM parent_names;
    CREATE TRIGGER parent_audit AFTER INSERT ON parent BEGIN UPDATE parent SET ratio = coalesce(ratio, 0) WHERE id = NEW.id; END;`);
  return db;
}

const SQLITE_TABLES = {
  parent: details("main", "parent", [column("id", { type: "INTEGER", primaryKeyOrdinal: 1 }), column("name"), column("ratio", { type: "REAL" })], [], ["id"]),
  child: details(
    "main",
    "child",
    [
      column("id", { type: "INTEGER", primaryKeyOrdinal: 1 }),
      column("parent_id", { type: "INTEGER" }),
      column("note"),
      column("data", { type: "BLOB" }),
      column("twice", { type: "INTEGER", writable: false }),
    ],
    [fk("parent")],
    ["id"],
  ),
};

function sqliteSource(db) {
  return {
    describeTable: async (_ctx, ref) => SQLITE_TABLES[ref.name],
    objectDdl: async (_ctx, ref) =>
      db
        .prepare("SELECT sql FROM sqlite_schema WHERE (name = ? OR (type = 'index' AND tbl_name = ? AND ? = 'table')) AND sql IS NOT NULL ORDER BY type = 'index'")
        .all(ref.name, ref.name, ref.kind)
        .map((r) => r.sql)
        .join(";\n"),
  };
}

async function collect(generator) {
  let text = "";
  for await (const chunk of generator) text += chunk;
  return text;
}

test("dependencyOrder puts referenced tables first and reports cycles", () => {
  const a = details("s", "a", [], [fk("b", "s"), fk("a", "s")]);
  const b = details("s", "b", [], [fk("c", "s")]);
  const c = details("s", "c", []);
  const x = details("s", "x", [], [fk("y", "s")]);
  const y = details("s", "y", [], [fk("x", "s")]);
  const external = details("s", "e", [], [fk("elsewhere", "other")]);
  const { ordered, cyclic } = dependencyOrder([a, x, b, y, c, external]);
  assert.deepEqual(ordered.map((t) => t.ref.name), ["c", "e", "b", "a", "x", "y"]);
  assert.deepEqual(cyclic.map((t) => t.ref.name), ["x", "y"]);
});

test("a SQLite dump restores structure and data into an empty database", async (t) => {
  const db = schemaDb(t);
  const insert = db.prepare("INSERT INTO parent VALUES (?, ?, ?)");
  insert.run(1, "O'Brien\nline", 0.5);
  insert.run(2, "zero", null);
  insert.run(3, "big", 1e300);
  db.prepare("INSERT INTO child (id, parent_id, note, data) VALUES (?, ?, ?, ?)").run(9007199254740993n, 1, "a\\b", new Uint8Array([0, 255]));
  db.prepare("INSERT INTO child (id, parent_id, note, data) VALUES (?, ?, ?, ?)").run(5, 2, null, null);
  const calls = [];
  const ctx = { engine: "sqlite", database: "main", run: sqliteRunner(db, calls) };
  const objects = [
    { schema: "main", name: "names_upper", kind: "view" },
    { schema: "main", name: "child", kind: "table" },
    { schema: "main", name: "parent_audit", kind: "trigger" },
    { schema: "main", name: "parent", kind: "table" },
    { schema: "main", name: "parent_names", kind: "view" },
    { schema: "main", name: "parent", kind: "table" },
  ];
  const progress = [];
  const dump = await collect(
    dumpScriptWith(sqliteSource(db), ctx, objects, { structure: true, data: true, dropExisting: true, batchSize: 2 }, (p) => progress.push(p)),
  );
  assert.ok(dump.indexOf('CREATE TABLE parent') < dump.indexOf('CREATE TABLE child'));
  assert.ok(dump.indexOf("CREATE VIEW parent_names") < dump.indexOf("CREATE VIEW names_upper"));
  assert.ok(dump.indexOf('INSERT INTO "main"."child"') < dump.indexOf("CREATE TRIGGER"), "triggers after data");
  assert.ok(dump.indexOf('DROP TABLE IF EXISTS "main"."child"') < dump.indexOf('DROP TABLE IF EXISTS "main"."parent"'));
  assert.doesNotMatch(dump, /"twice"/, "generated columns are not dumped");
  assert.match(dump, /^PRAGMA foreign_keys = OFF;\nBEGIN;/m);
  assert.deepEqual(progress.filter((p) => p.done), [
    { table: "parent", rows: 3, done: true },
    { table: "child", rows: 2, done: true },
  ]);
  assert.ok(calls.every((sql) => !sql.includes('"twice" FROM') || sql.startsWith("SELECT")));

  const restored = new DatabaseSync(":memory:");
  t.after(() => restored.close());
  for (let pass = 0; pass < 2; pass++)
    for (const statement of splitStatements("sqlite", dump)) restored.exec(statement.text);
  const read = (database, sql) => {
    const s = database.prepare(sql);
    s.setReadBigInts(true);
    return s.all();
  };
  for (const sql of [
    "SELECT * FROM parent ORDER BY id",
    "SELECT id, parent_id, note, data, twice FROM child ORDER BY id",
    "SELECT * FROM names_upper ORDER BY n",
    "SELECT type, name FROM sqlite_schema ORDER BY type, name",
  ])
    assert.deepEqual(read(restored, sql), read(db, sql), sql);
});

test("dumpScript with the real metadata module runs on SQLite", async (t) => {
  const db = schemaDb(t);
  db.exec("INSERT INTO parent VALUES (1, 'one', 1.5); INSERT INTO child (id, parent_id) VALUES (7, 1);");
  const ctx = { engine: "sqlite", database: "main", run: sqliteRunner(db) };
  const objects = [
    { schema: "main", name: "child", kind: "table" },
    { schema: "main", name: "parent", kind: "table" },
  ];
  const dump = await collect(dumpScript(ctx, objects, { structure: true, data: true, dropExisting: false, batchSize: 100 }));
  const restored = new DatabaseSync(":memory:");
  t.after(() => restored.close());
  for (const statement of splitStatements("sqlite", dump)) restored.exec(statement.text);
  const plain = (sql) => restored.prepare(sql).all().map((row) => ({ ...row }));
  assert.deepEqual(plain("SELECT id, parent_id FROM child"), [{ id: 7, parent_id: 1 }]);
  assert.deepEqual(plain("SELECT * FROM parent"), [{ id: 1, name: "one", ratio: 1.5 }]);
});

function fakeRunner(pages) {
  const seen = [];
  return {
    seen,
    run: async (statement, options) => {
      seen.push({ statement, options });
      const page = pages.shift() ?? { rows: [], truncated: false };
      return [{ columns: [], rows: page.rows, affected: null, truncated: page.truncated }];
    },
  };
}

test("server engine dumps wrap modules, keep identities and page past truncation", async () => {
  const identity = details(
    "dbo",
    "orders",
    [column("id", { type: "int", autoIncrement: true, writable: false, primaryKeyOrdinal: 1 }), column("total", { type: "decimal(10,2)" }), column("calc", { type: "int", writable: false })],
    [],
    ["id"],
  );
  const source = {
    describeTable: async () => identity,
    objectDdl: async (_ctx, ref) =>
      ref.kind === "table" ? "CREATE TABLE [dbo].[orders] ([id] int IDENTITY, [total] decimal(10,2), [calc] AS ([id] * 2))" : "CREATE VIEW [dbo].[v] AS SELECT 1 AS x;",
  };
  const runner = fakeRunner([
    { rows: [[1n, "1.50", 2n], [2n, "2.00", 4n]], truncated: true },
    { rows: [[3n, null, 6n]], truncated: false },
  ]);
  const objects = [
    { schema: "dbo", name: "orders", kind: "table" },
    { schema: "dbo", name: "v", kind: "view" },
  ];
  const dump = await collect(
    dumpScriptWith(source, { engine: "sqlserver", database: "shop", run: runner.run }, objects, { structure: true, data: true, dropExisting: true, batchSize: 1000 }),
  );
  assert.match(dump, /DROP VIEW IF EXISTS \[dbo\]\.\[v\];\nDROP TABLE IF EXISTS \[dbo\]\.\[orders\];/);
  assert.match(dump, /\nGO\nCREATE VIEW \[dbo\]\.\[v\] AS SELECT 1 AS x\nGO\n/);
  assert.match(
    dump,
    /SET IDENTITY_INSERT \[dbo\]\.\[orders\] ON;\nINSERT INTO \[dbo\]\.\[orders\] \(\[id\], \[total\]\) VALUES\n  \(1, N'1\.50'\),\n  \(2, N'2\.00'\);\nINSERT INTO \[dbo\]\.\[orders\] \(\[id\], \[total\]\) VALUES \(3, NULL\);\nSET IDENTITY_INSERT \[dbo\]\.\[orders\] OFF;/,
  );
  assert.equal(runner.seen.length, 2);
  assert.deepEqual(runner.seen[1].statement.parameters, [2n, 1000n], "next page starts after the truncated rows");
  assert.equal(runner.seen[0].options.maxRows, 1000);
  const statements = splitStatements("sqlserver", dump).map((s) => s.text);
  assert.ok(statements.includes("CREATE VIEW [dbo].[v] AS SELECT 1 AS x"));
});

test("PostgreSQL and MySQL dumps: OVERRIDING, setval, DELIMITER routines, data-only", async () => {
  const table = details("public", "t", [column("id", { type: "integer", autoIncrement: true, writable: false, primaryKeyOrdinal: 1 }), column("s")], [], ["id"]);
  const pg = await collect(
    dumpScriptWith(
      { describeTable: async () => table, objectDdl: async () => "CREATE TABLE public.t (id integer GENERATED ALWAYS AS IDENTITY, s text)" },
      { engine: "postgresql", database: "db", run: fakeRunner([{ rows: [[1n, "it's"]], truncated: false }]).run },
      [{ schema: "public", name: "t", kind: "table" }],
      { structure: false, data: true, dropExisting: false, batchSize: 50 },
    ),
  );
  assert.doesNotMatch(pg, /CREATE TABLE/);
  assert.match(pg, /INSERT INTO "public"\."t" \("id", "s"\) OVERRIDING SYSTEM VALUE VALUES \(1, 'it''s'\);/);
  assert.match(pg, /SELECT setval\(pg_get_serial_sequence\('"public"\."t"', 'id'\), MAX\("id"\)\) FROM "public"\."t" HAVING MAX\("id"\) IS NOT NULL;/);

  const mysql = await collect(
    dumpScriptWith(
      { describeTable: async () => table, objectDdl: async () => "CREATE PROCEDURE p() BEGIN SELECT 1; END" },
      { engine: "mysql", database: "db", run: fakeRunner([]).run },
      [{ schema: "db", name: "p", kind: "procedure" }],
      { structure: true, data: true, dropExisting: true, batchSize: 50 },
    ),
  );
  assert.match(mysql, /SET FOREIGN_KEY_CHECKS = 0;/);
  assert.match(mysql, /DROP PROCEDURE IF EXISTS `db`\.`p`;/);
  assert.match(mysql, /DELIMITER ;;\nCREATE PROCEDURE p\(\) BEGIN SELECT 1; END;;\nDELIMITER ;\n/);
  assert.match(mysql, /SET FOREIGN_KEY_CHECKS = 1;\n$/);
  assert.deepEqual(splitStatements("mysql", mysql).map((s) => s.text).filter((s) => s.startsWith("CREATE")), ["CREATE PROCEDURE p() BEGIN SELECT 1; END"]);

  const failing = dumpScriptWith(
    { describeTable: async () => table, objectDdl: async () => Promise.reject(new Error("denied")) },
    { engine: "postgresql", database: "db", run: fakeRunner([]).run },
    [{ schema: "public", name: "t", kind: "table" }],
    { structure: true, data: false, dropExisting: false, batchSize: 1 },
  );
  await assert.rejects(collect(failing), /definition of public\.t: Error: denied/);
});

test("copyTableRows pages, maps columns, adapts booleans and honors abort", async (t) => {
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  db.exec("CREATE TABLE src (id INTEGER PRIMARY KEY, flag BOOLEAN, label TEXT)");
  const insert = db.prepare("INSERT INTO src VALUES (?, ?, ?)");
  for (let i = 1; i <= 2500; i++) insert.run(i, i % 2, "row " + i);
  const source = { engine: "sqlite", database: "main", run: sqliteRunner(db) };
  const sourceTable = { schema: "main", name: "src", columns: [{ name: "id", type: "INTEGER", writable: true }, { name: "flag", type: "BOOLEAN", writable: true }, { name: "label", type: "TEXT", writable: true }], primaryKey: [0] };
  const target = { schema: "dbo", name: "dst", columns: [{ name: "label", type: "nvarchar(50)", writable: true }, { name: "key", type: "bigint", writable: true }, { name: "bit", type: "bit", writable: true }, { name: "gen", type: "int", writable: false }], primaryKey: [1] };
  const batches = [];
  const progress = [];
  const mapping = [{ source: 2, target: 0 }, { source: 0, target: 1 }, { source: 1, target: 2 }];
  const copied = await copyTableRows(source, sourceTable, target, mapping, async (edits) => batches.push(edits), (p) => progress.push(p));
  assert.equal(copied, 2500);
  assert.deepEqual(batches.map((b) => b.length), [1000, 1000, 500]);
  assert.deepEqual([...batches[0][0].values], [[0, "row 1"], [1, 1n], [2, 1n]]);
  assert.deepEqual(progress.at(-1), { table: "dst", rows: 2500, done: true });

  const booleans = { ...sourceTable, columns: sourceTable.columns.map((c) => c) };
  const fakeBool = { engine: "postgresql", database: "x", run: fakeRunner([{ rows: [[1n, true, "x"]], truncated: false }]).run };
  const out = [];
  await copyTableRows(fakeBool, booleans, target, [{ source: 1, target: 2 }, { source: 1, target: 0 }], async (e) => out.push(...e));
  assert.deepEqual([...out[0].values], [[2, "1"], [0, true]]);

  const controller = new AbortController();
  let applied = 0;
  await assert.rejects(
    copyTableRows(source, sourceTable, target, mapping, async () => {
      applied++;
      controller.abort();
    }, undefined, controller.signal),
    (e) => e.name === "AbortError",
  );
  assert.equal(applied, 1);
  await assert.rejects(copyTableRows(source, sourceTable, target, [], async () => {}), /at least one/);
  await assert.rejects(copyTableRows(source, sourceTable, target, [{ source: 0, target: 3 }], async () => {}), /read-only/);
  await assert.rejects(copyTableRows(source, sourceTable, target, [{ source: 0, target: 1 }, { source: 2, target: 1 }], async () => {}), /twice/);
  await assert.rejects(copyTableRows(source, sourceTable, target, [{ source: 7, target: 1 }], async () => {}), /source column/);
});

test("guessMapping matches exact, case-insensitive and normalized names once", () => {
  const table = { columns: [{ name: "id", writable: false }, { name: "first_name", writable: true }, { name: "Email", writable: true }, { name: "email", writable: true }, { name: "note", writable: true }] };
  assert.deepEqual(guessMapping(["ID", "First Name", "email", "EMAIL", "unknown", ""], table), [
    { source: 1, target: 1 },
    { source: 2, target: 3 },
    { source: 3, target: 2 },
  ]);
});

test("parseImportFile detects CSV, semicolon CSV, TSV and pads ragged rows", () => {
  assert.deepEqual(parseImportFile("a.csv", '﻿id,name\r\n1,"x, ""y"""\r\n2,"multi\nline"\r\n\r\n'), {
    header: ["id", "name"],
    rows: [["1", 'x, "y"'], ["2", "multi\nline"]],
  });
  assert.deepEqual(parseImportFile("excel.csv", "a;b;c\n1;2,5;3\n"), { header: ["a", "b", "c"], rows: [["1", "2,5", "3"]] });
  assert.deepEqual(parseImportFile("data.tsv", "a\tb\n1\n1\t2\t3"), {
    header: ["a", "b", "column3"],
    rows: [["1", "", ""], ["1", "2", "3"]],
  });
  assert.deepEqual(parseImportFile("x.txt", ",b\n1,2").header, ["column1", "b"]);
  assert.throws(() => parseImportFile("e.csv", "\n\n"), /empty/);
  assert.throws(() => parseImportFile("bad.csv", 'a\n"open'), /Unterminated/);
});

test("parseImportFile reads typed NDJSON exports and plain JSON lines", () => {
  const ndjson = serialize("ndjson", {
    columns: ["id", "blob", "note"],
    rows: [[9007199254740993n, new Uint8Array([1, 2]), null], [2n, new Uint8Array([]), ""]],
    engine: "sqlite",
  });
  const typed = parseImportFile("export.ndjson", ndjson);
  assert.deepEqual(typed.header, ["id", "blob", "note"]);
  assert.deepEqual(typed.rows, [["9007199254740993", "0102", "\\N"], ["2", "", ""]]);
  assert.deepEqual(typed.cells[0], [9007199254740993n, new Uint8Array([1, 2]), null]);
  const plain = parseImportFile("events.jsonl", '{"a":1,"b":"x"}\n\n{"b":null,"c":{"k":[1]},"a":1.5,"d":true}\n');
  assert.deepEqual(plain.header, ["a", "b", "c", "d"]);
  assert.deepEqual(plain.cells, [[1n, "x", null, null], [1.5, null, '{"k":[1]}', true]]);
  assert.throws(() => parseImportFile("x.ndjson", '{"columns":["a"]}\n[1,2]'), /field count/);
  assert.throws(() => parseImportFile("x.ndjson", '{"columns":["a"]}\n[{"type":"bogus","value":"1"}]'), /Line 2: Unknown cell type/);
  assert.throws(() => parseImportFile("x.jsonl", "{bad"), /Line 1 is not valid JSON/);
  assert.throws(() => parseImportFile("x.jsonl", '{"a":1}\n[1]'), /Line 2 is not a JSON object/);
});

test("importEdits applies the null token, typed coercion and row context", () => {
  const table = {
    columns: [
      { name: "id", type: "bigint", writable: true },
      { name: "price", type: "numeric(10,2)", writable: true },
      { name: "ok", type: "boolean", writable: true },
      { name: "raw", type: "bytea", writable: true },
      { name: "note", type: "text", writable: true },
      { name: "gen", type: "int", writable: false },
    ],
  };
  const data = { header: ["id", "price", "ok", "raw", "note"], rows: [["1", "9.90", "yes", "\\x00ff", "\\N"], ["2", "", "0", "", ""]] };
  const mapping = [0, 1, 2, 3, 4].map((i) => ({ source: i, target: i }));
  assert.throws(() => importEdits(data, table, mapping, "\\N"), /Row 2, column price: "" is not a number/);
  const edits = importEdits(data, table, mapping, "");
  assert.deepEqual([...edits[0].values], [[0, 1n], [1, "9.90"], [2, "1"], [3, new Uint8Array([0, 255])], [4, "\\N"]]);
  assert.deepEqual([...edits[1].values], [[0, 2n], [1, null], [2, "0"], [3, null], [4, null]]);
  assert.throws(() => importEdits(data, table, [{ source: 0, target: 5 }], null), /read-only/);
  const typed = { header: ["id", "ok", "note"], rows: [["5", "true", "\\N"]], cells: [["5", true, null]] };
  assert.deepEqual([...importEdits(typed, table, [{ source: 0, target: 0 }, { source: 1, target: 2 }, { source: 2, target: 4 }], "\\N")[0].values], [
    [0, 5n],
    [2, "1"],
    [4, null],
  ]);
});

test("coerceCell converts text by native type", () => {
  assert.equal(coerceCell(" -42 ", "int4"), -42n);
  assert.equal(coerceCell("9223372036854775807", "bigint"), 9223372036854775807n);
  assert.throws(() => coerceCell("4.2", "integer"), /whole number/);
  assert.equal(coerceCell("1e3", "double precision"), 1000);
  assert.equal(coerceCell("NaN", "float8"), "NaN");
  assert.throws(() => coerceCell("abc", "real"), /not a number/);
  assert.equal(coerceCell("012.3400", "decimal(10,4)"), "012.3400");
  assert.equal(coerceCell("off", "bit"), "0");
  assert.equal(coerceCell("TRUE", "tinyint(1)"), "1");
  assert.throws(() => coerceCell("maybe", "boolean"), /true or false/);
  assert.deepEqual(coerceCell("0xFF00", "varbinary(10)"), new Uint8Array([255, 0]));
  assert.throws(() => coerceCell("zz", "blob"), /hexadecimal/);
  assert.equal(coerceCell(" 2024-01-01 ", "date"), "2024-01-01");
  assert.equal(coerceCell("  keep  ", "varchar(20)"), "  keep  ");
  assert.equal(coerceCell("{}", "jsonb"), "{}");
});
