// Catalog lists for the server engines, against a fake Runner.
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  allColumns,
  listDatabases,
  listObjects,
  listSchemas,
  searchCatalog,
  supportedKinds,
} from "../../src/lib/database/metadata.ts";
import { ENGINES, fakeContext } from "./metadataFakes.mjs";

test("supported kinds per engine, in display order", () => {
  assert.deepEqual(
    Object.fromEntries(ENGINES.map((e) => [e, supportedKinds(e)])),
    {
      postgresql: ["table", "view", "materialized-view", "function", "procedure", "trigger", "sequence"],
      sqlserver: ["table", "view", "function", "procedure", "trigger", "sequence"],
      mysql: ["table", "view", "function", "procedure", "trigger"],
      mariadb: ["table", "view", "function", "procedure", "trigger", "sequence"],
      sqlite: ["table", "view", "trigger"],
    },
  );
  const kinds = supportedKinds("mysql");
  kinds.push("sequence");
  assert.equal(supportedKinds("mysql").length, 5, "returns a copy");
});

test("databases come from the engine catalog with bounded rows", async () => {
  const expected = { postgresql: "pg_database", sqlserver: "sys.databases", mysql: "information_schema.schemata", mariadb: "information_schema.schemata" };
  for (const [engine, from] of Object.entries(expected)) {
    const { ctx, calls } = fakeContext(engine, [[from, ["name"], [["app"], [new TextEncoder().encode("bin")], [null]]]]);
    assert.deepEqual(await listDatabases(ctx), ["app", "bin", ""]);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].options.maxRows, 5000);
    assert.deepEqual(calls[0].parameters, []);
  }
});

test("schemas mark the default and fall back to public/dbo", async () => {
  let { ctx, calls } = fakeContext("postgresql", [["pg_namespace", ["n", "d"], [["app", 0n], ["public", "0"], ["sales", "1"]]]]);
  assert.deepEqual(await listSchemas(ctx), [
    { name: "app", isDefault: false },
    { name: "public", isDefault: false },
    { name: "sales", isDefault: true },
  ]);
  assert.match(calls[0].sql, /current_schema\(\)/);
  assert.match(calls[0].sql, /!~ '\^pg_'/);
  ({ ctx } = fakeContext("postgresql", [["pg_namespace", ["n", "d"], [["app", 0n], ["public", null]]]]));
  assert.deepEqual((await listSchemas(ctx)).find((s) => s.isDefault).name, "public");
  ({ ctx } = fakeContext("sqlserver", [["sys.schemas", ["n", "d"], [["dbo", "f"], ["sales", 0]]]]));
  assert.deepEqual((await listSchemas(ctx)).find((s) => s.isDefault).name, "dbo");
  ({ ctx, calls } = fakeContext("mariadb", [["schemata", ["n", "d"], [["shop", 1n]]]]));
  assert.deepEqual(await listSchemas(ctx), [{ name: "shop", isDefault: true }]);
  assert.match(calls[0].sql, /DATABASE\(\) IS NULL/);
  ({ ctx } = fakeContext("mysql", []));
  assert.deepEqual(await listSchemas(ctx), []);
});

test("PostgreSQL tables carry statistics and filter case-insensitively", async () => {
  const rows = [
    ["orders", "Customer orders", 12n, "8192", "1", null],
    ["empty", null, -1n, null, 1n, null],
  ];
  const { ctx, calls } = fakeContext("postgresql", [["pg_class", ["n"], rows]]);
  const objects = await listObjects(ctx, "app", "table", "  Or_d%  ");
  assert.deepEqual(objects, [
    { schema: "app", name: "orders", kind: "table", editable: true, comment: "Customer orders", rowEstimate: 12, sizeBytes: 8192 },
    { schema: "app", name: "empty", kind: "table", editable: true },
  ]);
  assert.deepEqual(calls[0].parameters, ["app", "%or!_d!%%"]);
  assert.match(calls[0].sql, /c\.relkind IN \('r','p','f'\) AND LOWER\(c\.relname\) LIKE \? ESCAPE '!' ORDER BY c\.relname$/);
  assert.equal(calls[0].options.maxRows, 5000);
});

test("object queries per engine and kind", async () => {
  const cases = [
    ["postgresql", "view", /relkind IN \('v'\)/],
    ["postgresql", "materialized-view", /relkind IN \('m'\)/],
    ["postgresql", "sequence", /relkind IN \('S'\)/],
    ["postgresql", "function", /prokind = 'f'.*GROUP BY p\.proname/s],
    ["postgresql", "procedure", /prokind = 'p'/],
    ["postgresql", "trigger", /NOT t\.tgisinternal/],
    ["sqlserver", "table", /sys\.partitions.*temporal_type/s],
    ["sqlserver", "view", /o\.type IN \('V'\)/],
    ["sqlserver", "function", /'FN','IF','TF','FS','FT'/],
    ["sqlserver", "procedure", /'P','PC'/],
    ["sqlserver", "sequence", /'SO'/],
    ["sqlserver", "trigger", /sys\.triggers.*parent_class = 1/s],
    ["mysql", "table", /table_type IN \('BASE TABLE','SYSTEM VERSIONED'\)/],
    ["mysql", "view", /table_type IN \('VIEW'\)/],
    ["mariadb", "sequence", /table_type IN \('SEQUENCE'\)/],
    ["mysql", "function", /routine_type = 'FUNCTION'/],
    ["mariadb", "procedure", /routine_type = 'PROCEDURE'/],
    ["mysql", "trigger", /information_schema\.triggers/],
  ];
  for (const [engine, kind, pattern] of cases) {
    const { ctx, calls } = fakeContext(engine, [[/./, ["n"], [["x", null, null, null, 0, kind === "trigger" ? "orders" : null]]]]);
    const [object] = await listObjects(ctx, "s", kind);
    assert.match(calls[0].sql, pattern, engine + " " + kind);
    assert.deepEqual(calls[0].parameters, ["s"]);
    assert.equal(object.kind, kind);
    assert.equal(object.editable, false);
    if (kind === "trigger") assert.equal(object.parent, "orders");
  }
  for (const [engine, kind] of [["mysql", "sequence"], ["sqlserver", "materialized-view"], ["mariadb", "materialized-view"]]) {
    const { ctx, calls } = fakeContext(engine);
    assert.deepEqual(await listObjects(ctx, "s", kind), []);
    assert.equal(calls.length, 0);
  }
});

test("SQL Server escapes LIKE brackets and MySQL marks InnoDB tables editable", async () => {
  let { ctx, calls } = fakeContext("sqlserver", [["sys.tables", ["n"], [["t", "note", 5n, 65536n, 1n, null]]]]);
  const [table] = await listObjects(ctx, "dbo", "table", "a[1]");
  assert.deepEqual(calls[0].parameters, ["dbo", "%a![1]%"]);
  assert.equal(table.sizeBytes, 65536);
  ({ ctx, calls } = fakeContext("mysql", [["information_schema.tables", ["n"], [["t", "", 3n, 100n, 0n, null]]]]));
  const [mysqlTable] = await listObjects(ctx, "shop", "table");
  assert.equal(mysqlTable.editable, false);
  assert.equal(mysqlTable.comment, undefined, "empty comments are dropped");
  assert.match(calls[0].sql, /UPPER\(engine\) = 'INNODB'/);
});

test("allColumns parses aggregated column lists per engine", async () => {
  const cases = [
    ["postgresql", [["public", "t", '["a","b"]']], /json_agg\(a\.attname ORDER BY a\.attnum\).*LIMIT \?$/s],
    ["sqlserver", [["dbo", "t", '[{"n":"a"},{"n":"b"}]']], /^SELECT TOP \(\?\).*FOR JSON PATH/s],
    ["mysql", [["shop", "t", '["a", "b"]']], /JSON_ARRAYAGG\(c\.column_name\).*DATABASE\(\).*LIMIT \?$/s],
    ["mariadb", [["shop", "t", '["a", "b"]']], /JSON_ARRAYAGG/],
  ];
  for (const [engine, rows, pattern] of cases) {
    const { ctx, calls } = fakeContext(engine, [[/./, ["s", "t", "c"], [...rows, ["s", "broken", "{not json"], ["s", "none", null]]]]);
    const columns = await allColumns(ctx, 10);
    assert.deepEqual(columns[rows[0][0] + ".t"], ["a", "b"], engine);
    assert.deepEqual(columns["s.broken"], []);
    assert.deepEqual(columns["s.none"], []);
    assert.match(calls[0].sql, pattern);
    assert.deepEqual(calls[0].parameters, [10n]);
    assert.equal(calls[0].options.maxRows, 10);
  }
  const { ctx, calls } = fakeContext("postgresql");
  await allColumns(ctx);
  await allColumns(ctx, 1e9);
  await allColumns(ctx, -5);
  assert.deepEqual(calls.map((c) => c.parameters[0]), [2000n, 5000n, 1n]);
});

test("searchCatalog ranks prefix matches and returns objects before columns", async () => {
  const { ctx, calls } = fakeContext("postgresql", [
    [/a\.attname AS col/, ["s", "n", "k", "e", "col"], [["app", "orders", "table", 1n, "order_id"]]],
    [/UNION SELECT/, ["s", "n", "k", "e"], [["app", "orders", "table", "1"], ["app", "order_total", "function", 0n], ["app", "x", "bogus", 0n]]],
  ]);
  const hits = await searchCatalog(ctx, " Ord ", 10);
  assert.deepEqual(hits, [
    { object: { schema: "app", name: "orders", kind: "table", editable: true } },
    { object: { schema: "app", name: "order_total", kind: "function", editable: false } },
    { object: { schema: "app", name: "orders", kind: "table", editable: true }, column: "order_id" },
  ]);
  assert.deepEqual(calls[0].parameters, ["%ord%", "%ord%", "ord%", 10n]);
  assert.match(calls[0].sql, /ORDER BY CASE WHEN LOWER\(x\.n\) LIKE \? ESCAPE '!' THEN 0 ELSE 1 END, LENGTH\(x\.n\), x\.n LIMIT \?$/);
  assert.deepEqual(calls[1].parameters, ["%ord%", "ord%", 10n]);
});

test("searchCatalog per engine binds TOP first on SQL Server and normalizes MySQL collations", async () => {
  let { ctx, calls } = fakeContext("sqlserver");
  await searchCatalog(ctx, "x", 3);
  assert.match(calls[0].sql, /^SELECT TOP \(\?\) \* FROM \(/);
  assert.deepEqual(calls[0].parameters, [3n, "%x%", "x%"]);
  assert.match(calls[0].sql, /LEN\(x\.n\)/);
  ({ ctx, calls } = fakeContext("mariadb"));
  await searchCatalog(ctx, "x");
  assert.match(calls[0].sql, /CONVERT\(table_name USING utf8mb4\)/);
  assert.deepEqual(calls[0].parameters, ["%x%", "%x%", "x%", 50n]);
  ({ ctx, calls } = fakeContext("postgresql", [[/./, ["s", "n", "k", "e"], [["a", "b", "table", 1n], ["a", "c", "view", 0n]]]]));
  assert.equal((await searchCatalog(ctx, "b", 2)).length, 2);
  assert.equal(calls.length, 1, "skips the column query when objects fill the limit");
  ({ ctx, calls } = fakeContext("mysql"));
  assert.deepEqual(await searchCatalog(ctx, ""), []);
  assert.equal(calls.length, 0);
});
