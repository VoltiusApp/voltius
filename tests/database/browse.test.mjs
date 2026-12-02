import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import {
  browseStatement,
  countStatement,
  describeFilter,
  operatorsFor,
  splitList,
  typeCategory,
  validateWhere,
} from "../../src/lib/database/browse.ts";

const table = {
  schema: "main",
  name: "items",
  columns: [
    { name: "id", type: "INTEGER", writable: true },
    { name: "label", type: "TEXT", writable: true },
    { name: "price", type: "NUMERIC(10,2)", writable: true },
    { name: "active", type: "BOOLEAN", writable: true },
    { name: "blob", type: "BLOB", writable: true },
    { name: "made", type: "DATE", writable: true },
  ],
  primaryKey: [0],
};
const filter = (column, op, value = "", value2) => ({ id: String(Math.random()), column, op, value, value2, enabled: true });
const base = { offset: 0, limit: 100, sort: [], filters: [], conjunction: "and" };

function database(t) {
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  db.exec(`CREATE TABLE items (id INTEGER PRIMARY KEY, label TEXT, price NUMERIC(10,2), active BOOLEAN, "blob" BLOB, made DATE);
    INSERT INTO items VALUES (1, 'Apple', 1.50, 1, x'00ff', '2024-01-01'), (2, 'banana 50%', 2.25, 0, NULL, '2024-02-01'),
    (3, 'Cherry_pie', 10, 1, x'01', '2024-03-01'), (4, NULL, NULL, NULL, NULL, NULL), (5, 'apple pie', 3, 0, NULL, '2024-03-15');`);
  return ({ sql, parameters }) => {
    const statement = db.prepare(sql);
    statement.setReturnArrays(true);
    statement.setReadBigInts(true);
    return statement.all(...parameters);
  };
}
const ids = (rows) => rows.map((row) => Number(row[0]));

test("typeCategory and operatorsFor classify native types", () => {
  const cases = {
    integer: ["int", "INTEGER", "bigint", "int4", "smallint unsigned", "tinyint(4)", "serial", "UNSIGNED BIG INT"],
    boolean: ["boolean", "bool", "bit", "tinyint(1)", "BOOLEAN"],
    float: ["double precision", "real", "float8", "DOUBLE"],
    decimal: ["numeric(12,2)", "decimal(10,2) unsigned", "money"],
    text: ["varchar(255)", "character varying(20)", "nvarchar(max)", "text", "enum('a','b')", "CHARACTER(10)"],
    timestamp: ["timestamp(3) with time zone", "timestamptz", "datetime2(7)", "DATETIME"],
    date: ["date"],
    time: ["time(3)", "time without time zone"],
    binary: ["bytea", "varbinary(max)", "longblob", "BLOB"],
    json: ["jsonb", "json", "xml"],
    uuid: ["uuid", "uniqueidentifier"],
    other: ["integer[]", "_int4", "point", "inet", "bit(8)", "USER-DEFINED", "geometry"],
  };
  for (const [category, types] of Object.entries(cases))
    for (const type of types) assert.equal(typeCategory(type), category, type);
  assert.ok(operatorsFor("text").includes("contains"));
  assert.ok(!operatorsFor("integer").includes("contains"));
  assert.deepEqual(operatorsFor("boolean"), ["=", "!=", "is-null", "is-not-null"]);
  assert.ok(operatorsFor("timestamp").includes("between"));
  for (const type of ["text", "int", "uuid", "jsonb", "bytea", "point"]) {
    const ops = operatorsFor(type);
    assert.ok(ops.includes("is-null") && ops.includes("is-not-null"), type);
  }
});

test("browseStatement pages with multi-column sort and a primary key tiebreak", (t) => {
  const run = database(t);
  const statement = browseStatement("sqlite", table, {
    ...base,
    limit: 2,
    offset: 1,
    sort: [{ column: 3, descending: true }, { column: 1, descending: false }, { column: 3, descending: false }],
  });
  assert.equal(
    statement.sql,
    'SELECT "id", "label", "price", "active", "blob", "made" FROM "main"."items" ORDER BY "active" DESC, "label" ASC, "id" ASC LIMIT ? OFFSET ?',
  );
  assert.deepEqual(statement.parameters, [2n, 1n]);
  assert.deepEqual(ids(run(statement)), [3, 5]);
  assert.deepEqual(ids(run(browseStatement("sqlite", table, { ...base, offset: 5 }))), []);
  assert.throws(() => browseStatement("sqlite", table, { ...base, sort: [{ column: 9, descending: false }] }), /sort column/);
  assert.throws(() => browseStatement("sqlite", table, { ...base, limit: 0 }), /page size/);
  assert.throws(() => browseStatement("sqlite", table, { ...base, limit: 10_001 }), /page size/);
  assert.throws(() => browseStatement("sqlite", table, { ...base, offset: -1 }), /offset/);
});

test("every filter operator runs against SQLite with bound values", (t) => {
  const run = database(t);
  const rows = (filters, conjunction = "and", where) =>
    ids(run(browseStatement("sqlite", table, { ...base, filters, conjunction, where })));
  assert.deepEqual(rows([filter(0, "=", "2")]), [2]);
  assert.deepEqual(rows([filter(0, "!=", "2")]), [1, 3, 4, 5]);
  assert.deepEqual(rows([filter(0, "<", "3")]), [1, 2]);
  assert.deepEqual(rows([filter(0, "<=", "3")]), [1, 2, 3]);
  assert.deepEqual(rows([filter(2, ">", "2")]), [2, 3, 5]);
  assert.deepEqual(rows([filter(2, ">=", "3")]), [3, 5]);
  assert.deepEqual(rows([filter(1, "contains", "APPLE")]), [1, 5]);
  assert.deepEqual(rows([filter(1, "contains", "50%")]), [2]);
  assert.deepEqual(rows([filter(1, "contains", "y_p")]), [3]);
  assert.deepEqual(rows([filter(1, "not-contains", "pie")]), [1, 2]);
  assert.deepEqual(rows([filter(1, "starts-with", "app")]), [1, 5]);
  assert.deepEqual(rows([filter(1, "ends-with", "pie")]), [3, 5]);
  assert.deepEqual(rows([filter(1, "like", "%an%")]), [2]);
  assert.deepEqual(rows([filter(0, "in", "1, 3,5,")]), [1, 3, 5]);
  assert.deepEqual(rows([filter(0, "not-in", "1,3")]), [2, 4, 5]);
  assert.deepEqual(rows([filter(1, "in", '"banana 50%", Apple')]), [1, 2]);
  assert.deepEqual(rows([filter(0, "in", "")]), []);
  assert.deepEqual(rows([filter(0, "not-in", " ")]), [1, 2, 3, 4, 5]);
  assert.deepEqual(rows([filter(5, "between", "2024-02-01", "2024-03-01")]), [2, 3]);
  assert.deepEqual(rows([filter(1, "is-null")]), [4]);
  assert.deepEqual(rows([filter(1, "is-not-null")]), [1, 2, 3, 5]);
  assert.deepEqual(rows([filter(3, "=", "true")]), [1, 3]);
  assert.deepEqual(rows([filter(3, "=", "no")]), [2, 5]);
  assert.deepEqual(rows([filter(4, "=", "0x00FF")]), [1]);
  assert.deepEqual(rows([filter(0, "=", "1"), filter(0, "=", "2")], "or"), [1, 2]);
  assert.deepEqual(rows([filter(0, "=", "1"), { ...filter(0, "=", "2"), enabled: false }], "or"), [1]);
  // (id > 1 OR id < 4) AND (raw condition)
  assert.deepEqual(rows([filter(0, ">", "1"), filter(0, "<", "4")], "or", "label LIKE 'a%'"), [1, 5]);
  assert.deepEqual(rows([], "and", "id IN (2, 3)"), [2, 3]);
});

test("filters validate typed input and reject malformed conditions", () => {
  const statement = (filters, where) => browseStatement("postgresql", table, { ...base, filters, where });
  assert.throws(() => statement([filter(0, "=", "abc")]), /whole number/);
  assert.throws(() => statement([filter(2, "=", "1,5")]), /a number/);
  assert.throws(() => statement([filter(3, "=", "maybe")]), /true or false/);
  assert.throws(() => statement([filter(4, "=", "xyz")]), /hexadecimal/);
  assert.throws(() => statement([filter(5, "between", "2024-01-01")]), /two values/);
  assert.throws(() => statement([filter(0, "in", Array.from({ length: 1001 }, (_, i) => i).join(","))]), /more than/);
  assert.throws(() => statement([filter(7, "=", "1")]), /filter column/);
  assert.throws(() => statement([], "1 = 1; DROP TABLE items"), /must not contain ';'/);
  const typed = statement([filter(0, "=", " 42 "), filter(2, "<", "9.5"), filter(3, "!=", "yes"), filter(4, "=", "\\x01")]);
  assert.deepEqual(typed.parameters.slice(0, 3), [42n, "9.5", "1"]);
  assert.deepEqual(typed.parameters[3], new Uint8Array([1]));
});

test("engine specific SQL: casts, ILIKE, OFFSET FETCH, COUNT_BIG and raw where", () => {
  const pg = browseStatement("postgresql", table, {
    ...base,
    filters: [filter(1, "contains", "x"), filter(0, "contains", "7"), { ...filter(1, "=", "a"), column: 1 }],
    where: "price > 1",
  });
  assert.equal(
    pg.sql,
    'SELECT "id", "label", "price", "active", "blob", "made" FROM "main"."items" WHERE ("label" ILIKE ? ESCAPE \'!\' AND CAST("id" AS TEXT) ILIKE ? ESCAPE \'!\' AND "label" = ?) AND (price > 1\n) ORDER BY "id" ASC LIMIT ? OFFSET ?',
  );
  assert.deepEqual(pg.parameters, ["%x%", "%7%", "a", 100n, 0n]);
  const tsql = browseStatement("sqlserver", { ...table, primaryKey: [] }, { ...base, offset: 200, limit: 50, filters: [filter(0, "contains", "1")] });
  assert.equal(
    tsql.sql,
    "SELECT [id], [label], [price], [active], [blob], [made] FROM [main].[items] WHERE CAST([id] AS nvarchar(max)) LIKE ? ESCAPE '!' ORDER BY (SELECT NULL) OFFSET ? ROWS FETCH NEXT ? ROWS ONLY",
  );
  assert.deepEqual(tsql.parameters, ["%1%", 200n, 50n]);
  const mysql = browseStatement("mysql", { ...table, primaryKey: [] }, { ...base, filters: [filter(0, "not-contains", "[a]")] });
  assert.match(mysql.sql, /CAST\(`id` AS CHAR\) NOT LIKE \? ESCAPE '!' LIMIT \? OFFSET \?$/);
  assert.deepEqual(mysql.parameters[0], "%![a]%");
  const json = { ...table, columns: [{ name: "doc", type: "jsonb", writable: true }], primaryKey: [] };
  assert.match(browseStatement("postgresql", json, { ...base, filters: [filter(0, "=", "{}")] }).sql, /CAST\("doc" AS TEXT\) = \?/);
  const legacy = { ...table, columns: [{ name: "notes", type: "ntext", writable: true }], primaryKey: [] };
  assert.match(browseStatement("sqlserver", legacy, { ...base, filters: [filter(0, "=", "x")] }).sql, /CAST\(\[notes\] AS nvarchar\(max\)\) = \?/);
  assert.deepEqual(countStatement("sqlserver", table, { filters: [filter(0, "is-null")], conjunction: "and" }), {
    sql: "SELECT COUNT_BIG(*) FROM [main].[items] WHERE [id] IS NULL",
    parameters: [],
  });
});

test("countStatement uses the same filters", (t) => {
  const run = database(t);
  const options = { filters: [filter(1, "contains", "pie")], conjunction: "and", where: "id > 3" };
  assert.deepEqual(run(countStatement("sqlite", table, options)), [[1n]]);
  assert.deepEqual(run(countStatement("sqlite", table, { filters: [], conjunction: "or" })), [[5n]]);
});

test("describeFilter renders chip text", () => {
  assert.equal(describeFilter("status", filter(0, "=", "active")), "status = active");
  assert.equal(describeFilter("n", filter(0, "!=", "")), "n ≠ ''");
  assert.equal(describeFilter("n", filter(0, ">=", "5")), "n ≥ 5");
  assert.equal(describeFilter("name", filter(0, "not-contains", "x")), "name does not contain x");
  assert.equal(describeFilter("d", filter(0, "between", "1", "9")), "d between 1 and 9");
  assert.equal(describeFilter("id", filter(0, "in", '1, "a,b"')), "id in (1, a,b)");
  assert.equal(describeFilter("x", filter(0, "is-not-null")), "x is not null");
  assert.equal(describeFilter("x", filter(0, "=", "y".repeat(50))), "x = " + "y".repeat(39) + "…");
});

test("validateWhere rejects statement breakers and accepts quoted text", () => {
  assert.equal(validateWhere(""), null);
  assert.equal(validateWhere("  "), null);
  assert.equal(validateWhere("a = 'x;--/*' AND (b > 1 OR \"c;\" IS NULL)"), null);
  assert.equal(validateWhere("a = 'it''s'"), null);
  for (const bad of [
    "a = 1; DROP TABLE t",
    "a = 1 -- tail",
    "a = 1 /* x */",
    "a = 'open",
    'a = "open',
    "(a = 1",
    "a = 1)",
    ") OR (1 = 1",
    "a = $$x$$",
    "a = 'x\\' OR 1=1 --'",
    "a\0",
    "x".repeat(10_001),
  ])
    assert.equal(typeof validateWhere(bad), "string", bad);
});

test("validateWhere follows the engine's quoting and comment rules", () => {
  // MySQL treats `#` as a line comment: it must not hide the rest of the query.
  assert.equal(typeof validateWhere("a = 1 # tail", "mysql"), "string");
  assert.equal(typeof validateWhere("a = 1 # tail", "mariadb"), "string");
  // SQL Server and SQLite bracket identifiers may contain a semicolon.
  assert.equal(validateWhere("[a;b] = 1", "sqlserver"), null);
  assert.equal(validateWhere("[a;b] = 1", "sqlite"), null);
  // On PostgreSQL the brackets are not quotes, so the semicolon ends the statement.
  assert.equal(typeof validateWhere("[a;b] = 1", "postgresql"), "string");
  // Backslash-escaped quotes stay rejected everywhere.
  for (const engine of ["postgresql", "mysql", "mariadb", "sqlserver", "sqlite"])
    assert.equal(typeof validateWhere("a = 'x\\' OR 1=1 --'", engine), "string", engine);
});

test("browseStatement validates the raw WHERE with the session engine", () => {
  const table = {
    schema: "s",
    name: "t",
    kind: "table",
    editable: true,
    columns: [{ name: "id", type: "int", writable: true }],
    primaryKey: [0],
  };
  const options = { offset: 0, limit: 10, sort: [], filters: [], conjunction: "and" };
  assert.throws(() => browseStatement("mysql", table, { ...options, where: "id = 1 # x" }));
  assert.doesNotThrow(() => browseStatement("sqlserver", table, { ...options, where: "[id;x] = 1" }));
});

test("splitList handles quotes, blanks and trailing commas", () => {
  assert.deepEqual(splitList(" a , b,,c, "), ["a", "b", "c"]);
  assert.deepEqual(splitList('"x, y", "say ""hi""", ""'), ["x, y", 'say "hi"', ""]);
  assert.deepEqual(splitList(""), []);
});
