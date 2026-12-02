import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { sqliteRunner } from "./sqliteRunner.mjs";
import {
  diffRows,
  diffSchemas,
  ER_LAYOUT,
  layoutEr,
  migrationSql,
  migrationSqlWith,
  normalizeDefault,
  snapshotSchema,
  snapshotSchemaWith,
} from "../../src/lib/database/schemaDiff.ts";
import { splitStatements } from "../../src/lib/database/sqlText.ts";

const column = (name, extra = {}) => ({
  name, type: "integer", nullable: true, defaultValue: null, comment: null, collation: null,
  primaryKeyOrdinal: 0, writable: true, autoIncrement: false, ...extra,
});
const index = (name, columns, extra = {}) => ({ name, columns, unique: false, primary: false, ...extra });
const fk = (name, columns, refTable, refColumns = ["id"], refSchema = "app") => ({ name, schema: "app", table: "", columns, refSchema, refTable, refColumns });
const table = (name, columns, extra = {}) => ({
  ref: { schema: "app", name, kind: "table" }, columns, primaryKey: [], indexes: [], foreignKeys: [],
  referencedBy: [], constraints: [], triggers: [], comment: null, ...extra,
});
const snapshot = (tables, views = [], engine = "postgresql", schema = "app") => ({ engine, schema, tables, views });

test("snapshotSchemaWith reads tables then views, sorted, with progress", async () => {
  const progress = [];
  const calls = [];
  const source = {
    supportedKinds: () => ["table", "view", "function"],
    listObjects: async (_ctx, schema, kind) => {
      calls.push(kind);
      return kind === "table"
        ? [{ schema, name: "b", kind }, { schema, name: "a", kind }]
        : [{ schema, name: "v", kind }];
    },
    describeTable: async (_ctx, ref) => table(ref.name, [column("id")]),
    objectDdl: async (_ctx, ref) => "CREATE VIEW " + ref.name + " AS SELECT 1",
  };
  const result = await snapshotSchemaWith(source, { engine: "postgresql", database: "d", run: async () => [] }, "app", (d, t) => progress.push([d, t]));
  assert.deepEqual(calls, ["table", "view"]);
  assert.deepEqual(result.tables.map((t) => t.ref.name), ["a", "b"]);
  assert.deepEqual(result.views, [{ name: "v", definition: "CREATE VIEW v AS SELECT 1" }]);
  assert.deepEqual(progress, [[0, 3], [1, 3], [2, 3], [3, 3]]);
});

test("diffSchemas: first argument is current, second is desired", () => {
  const current = snapshot([
    table("orders", [column("id", { primaryKeyOrdinal: 1 }), column("total", { type: "numeric(10,2)" }), column("legacy", { type: "text" })], {
      indexes: [index("orders_pkey", ["id"], { primary: true, unique: true }), index("old_idx", ["total"])],
      foreignKeys: [fk("orders_customer_fk", ["customer_id"], "customers")],
    }),
    table("gone", [column("id")]),
  ], [{ name: "v_same", definition: 'CREATE VIEW "app"."v_same" AS\n  SELECT 1;' }, { name: "v_old", definition: "x" }, { name: "v_changed", definition: "SELECT 1" }]);
  const desired = snapshot([
    table("orders", [column("id", { primaryKeyOrdinal: 1 }), column("total", { type: "NUMERIC(12, 2)", nullable: false }), column("note", { type: "text" })], {
      indexes: [index("pk_orders", ["id"], { primary: true, unique: true }), index("total_idx", ["total"], { unique: true })],
      foreignKeys: [fk("other_name", ["customer_id"], "customers")],
    }),
    table("fresh", [column("id")]),
  ], [{ name: "v_same", definition: "create view v_same as select 1" }, { name: "v_new", definition: "y" }, { name: "v_changed", definition: "SELECT 2" }]);
  const entries = diffSchemas(current, desired);
  assert.deepEqual(entries.map((e) => [e.kind, e.table ?? e.view, e.column?.name ?? e.column ?? e.index?.name ?? e.foreignKey?.name ?? ""]), [
    ["table-removed", "gone", ""],
    ["table-added", "fresh", ""],
    ["column-removed", "orders", "legacy"],
    ["column-added", "orders", "note"],
    ["column-changed", "orders", "total"],
    ["index-removed", "orders", "old_idx"],
    ["index-added", "orders", "total_idx"],
    ["view-removed", "v_old", ""],
    ["view-added", "v_new", ""],
    ["view-changed", "v_changed", ""],
  ]);
  const changed = entries.find((e) => e.kind === "column-changed");
  assert.equal(changed.before.type, "numeric(10,2)");
  assert.equal(changed.after.type, "NUMERIC(12, 2)");
  assert.deepEqual(diffSchemas(desired, desired), []);
  // Swapping the arguments swaps added and removed.
  assert.deepEqual(diffSchemas(desired, current).filter((e) => e.kind.startsWith("table")).map((e) => e.kind + ":" + e.table), ["table-removed:fresh", "table-added:gone"]);
});

test("diffSchemas compares foreign keys by target and action, schemas and engines loosely", () => {
  const withFk = (schema, refSchema, onDelete) =>
    snapshot([table("a", [column("b_id")], { foreignKeys: [{ ...fk("x", ["b_id"], "b", ["id"], refSchema), onDelete }] })], [], "postgresql", schema);
  assert.deepEqual(diffSchemas(withFk("app", "app", "NO ACTION"), withFk("prod", "prod", undefined)), []);
  assert.deepEqual(diffSchemas(withFk("app", "app", "CASCADE"), withFk("app", "app", "RESTRICT")).map((e) => e.kind), ["foreign-key-removed", "foreign-key-added"]);
  const pg = snapshot([table("T", [column("ID", { type: "integer" }), column("d", { type: "timestamp with time zone", defaultValue: "now()" })])], [], "postgresql");
  const mysql = snapshot([table("t", [column("id", { type: "int(11)" }), column("d", { type: "datetime", defaultValue: "CURRENT_TIMESTAMP" })])], [], "mysql");
  assert.deepEqual(diffSchemas(pg, mysql), []);
  assert.equal(normalizeDefault("((0))"), "0");
  assert.equal(normalizeDefault("'Active'::character varying"), "'Active'");
  assert.equal(normalizeDefault("NOW()"), "now()");
  assert.equal(normalizeDefault(null), "");
});

test("migrationSqlWith orders phases and rebuilds the current table for the builders", () => {
  const calls = [];
  const build = {
    createTableStatement: (engine, schema, name, changes) => {
      calls.push(["create", name, changes.map((c) => c.kind)]);
      return ["CREATE TABLE " + name + " (...)"];
    },
    designStatements: (engine, ref, changes, current) => {
      calls.push(["design", ref.name, changes.map((c) => c.kind), current.columns.map((c) => c.name), current.foreignKeys.length]);
      return changes.map((c) => "ALTER " + ref.schema + "." + ref.name + " " + c.kind + ";");
    },
    tableActionStatements: (engine, ref, action) => {
      calls.push(["action", ref.name, ref.kind, action.kind]);
      return ["DROP " + ref.kind.toUpperCase() + " " + ref.name];
    },
  };
  const current = snapshot([
    table("parent", [column("id")]),
    table("child", [column("id"), column("parent_id"), column("old")], { foreignKeys: [fk("child_old_fk", ["old"], "parent")] }),
    table("gone", [column("id")]),
  ], [{ name: "v", definition: "CREATE VIEW app.v AS SELECT 1" }], "postgresql", "app");
  const desired = snapshot([
    table("parent", [column("id")]),
    table("child", [column("id", { autoIncrement: true }), column("parent_id", { nullable: false }), column("extra", { autoIncrement: true })], { foreignKeys: [fk("child_parent_fk", ["parent_id"], "parent", ["id"], "src")] }),
    table("kid", [column("id"), column("child_id")], { foreignKeys: [fk("kid_child_fk", ["child_id"], "child", ["id"], "src")], indexes: [index("kid_child", ["child_id"])] }),
  ], [{ name: "v", definition: "CREATE VIEW src.v AS SELECT 2 FROM src.child" }], "postgresql", "src");
  const diff = diffSchemas(current, desired);
  const sql = migrationSqlWith(build, "postgresql", "app", diff, desired);
  assert.deepEqual(calls, [
    ["design", "child", ["drop-foreign-key"], ["id", "parent_id", "old"], 1],
    ["action", "v", "view", "drop"],
    ["action", "gone", "table", "drop"],
    ["create", "kid", ["add-column", "add-column", "add-index"]],
    ["design", "child", ["drop-column", "add-column", "alter-column"], ["id", "parent_id", "old"], 0],
    ["design", "child", ["add-foreign-key"], ["id", "parent_id", "extra"], 0],
    ["design", "kid", ["add-foreign-key"], ["id", "child_id"], 0],
  ]);
  assert.match(sql, /^-- Migration for app/);
  assert.match(sql, /CREATE VIEW "app"\.v AS SELECT 2 FROM "app"\.child;/);
  assert.match(sql, /\n-- child\.id: auto increment differs, adjust it manually\n$/);
  assert.ok(sql.indexOf("DROP TABLE gone;") < sql.indexOf("CREATE TABLE kid (...);"));
  const fkCall = [];
  migrationSqlWith({ ...build, designStatements: (e, r, changes) => (fkCall.push(...changes.filter((c) => c.kind === "add-foreign-key")), []) }, "postgresql", "app", diff, desired);
  assert.deepEqual(fkCall.map((c) => c.refSchema), ["app", "app"], "references into the desired schema point at the target schema");
  const tsql = migrationSqlWith(build, "sqlserver", "dbo", [{ kind: "view-added", view: "v" }], { ...desired, schema: "src" });
  assert.match(tsql, /\nGO\nCREATE VIEW \[dbo\]\.v AS SELECT 2 FROM \[dbo\]\.child\nGO\n/);
  assert.match(migrationSqlWith(build, "postgresql", "app", [], desired), /-- No differences\./);
});

test("SQLite: snapshot, diff, migrate with the real builders and converge", async (t) => {
  const currentDb = new DatabaseSync(":memory:");
  const desiredDb = new DatabaseSync(":memory:");
  t.after(() => {
    currentDb.close();
    desiredDb.close();
  });
  currentDb.exec(`CREATE TABLE customers (id INTEGER PRIMARY KEY, name TEXT);
    CREATE TABLE orders (id INTEGER PRIMARY KEY, total REAL, legacy TEXT);
    CREATE TABLE obsolete (id INTEGER PRIMARY KEY);
    INSERT INTO orders VALUES (1, 9.5, 'x');`);
  desiredDb.exec(`CREATE TABLE customers (id INTEGER PRIMARY KEY, name TEXT NOT NULL DEFAULT '');
    CREATE TABLE orders (id INTEGER PRIMARY KEY, total REAL, customer_id INTEGER REFERENCES customers(id));
    CREATE INDEX orders_customer ON orders(customer_id);
    CREATE TABLE notes (id INTEGER PRIMARY KEY, order_id INTEGER REFERENCES orders(id), body TEXT);
    CREATE VIEW order_totals AS SELECT id, total FROM orders;`);
  const ctx = (db) => ({ engine: "sqlite", database: "main", run: sqliteRunner(db) });
  const before = await snapshotSchema(ctx(currentDb), "main");
  const desired = await snapshotSchema(ctx(desiredDb), "main");
  assert.deepEqual(desired.tables.map((t) => t.ref.name), ["customers", "notes", "orders"]);
  const diff = diffSchemas(before, desired);
  assert.ok(diff.length > 0);
  const sql = migrationSql("sqlite", "main", diff, desired);
  for (const statement of splitStatements("sqlite", sql)) currentDb.exec(statement.text);
  const after = await snapshotSchema(ctx(currentDb), "main");
  assert.deepEqual(diffSchemas(after, desired), [], sql);
  assert.deepEqual({ ...currentDb.prepare("SELECT id, total FROM orders").get() }, { id: 1, total: 9.5 });
});

test("diffRows: added only in the second argument, changed before = first", () => {
  const current = [
    [1n, "a", 1.5],
    [2n, "b", null],
    [3n, "c", "5.00"],
    [4n, "gone", 0],
  ];
  const desired = [
    [1, "a", 1.5],
    [2n, "B", null],
    [3n, "c", 5n],
    [5n, "new", true],
  ];
  assert.deepEqual(diffRows([0], current, desired), [
    { kind: "changed", key: "[2]", before: current[1], after: desired[1], columns: [1] },
    { kind: "added", key: "[5]", row: desired[3] },
    { kind: "removed", key: "[4]", row: current[3] },
  ]);
  assert.deepEqual(diffRows([0], desired, desired), []);
});

test("diffRows keys tell NULL, text, numbers and bytes apart and pair duplicates", () => {
  const rows = [[null], ["null"], ["1"], [1n], [new Uint8Array([1])], [new Uint8Array([1])]];
  assert.deepEqual(diffRows([0], rows, rows), []);
  const keys = diffRows([0], [], rows).map((d) => d.key);
  assert.equal(new Set(keys.slice(0, 5)).size, 5);
  assert.equal(keys[4], '[{"hex":"01"}]');
  assert.deepEqual(diffRows([0], [[9007199254740993n, 1]], [[9007199254740992n, 1]]).map((d) => d.kind), ["added", "removed"]);
  assert.deepEqual(diffRows([0, 1], [["a,b", "c"]], [["a", "b,c"]]).map((d) => d.kind), ["added", "removed"]);
  assert.deepEqual(diffRows([], [[1n, "x"]], [[1n, "x"], [2n, "y"]]), [{ kind: "added", key: '[2,"y"]', row: [2n, "y"] }]);
  assert.deepEqual(diffRows([0], [[1n, true], [1n, null]], [[1n, 1n]]), [
    { kind: "removed", key: "[1]", row: [1n, null] },
  ]);
  assert.deepEqual(diffRows([0], [[1n, new Uint8Array([1, 2])]], [[1n, new Uint8Array([1, 3]), "extra"]])[0].columns, [1, 2]);
});

test("layoutEr places referenced tables left, isolated tables in a grid, deterministically", () => {
  const tables = [
    table("order_items", [column("id"), column("order_id"), column("product_id")], { foreignKeys: [fk("oi_o", ["order_id"], "orders"), fk("oi_p", ["product_id"], "products")] }),
    table("orders", [column("id"), column("customer_id")], { foreignKeys: [fk("o_c", ["customer_id"], "customers")] }),
    table("customers", Array.from({ length: 40 }, (_, i) => column("c" + i)), { foreignKeys: [fk("self", ["c1"], "customers")] }),
    table("products", [column("id")]),
    table("audit", [column("id")]),
    table("settings", [column("key", { type: "character varying(255)" })]),
    table("cycle_a", [column("b_id")], { foreignKeys: [fk("ab", ["b_id"], "cycle_b")] }),
    table("cycle_b", [column("a_id")], { foreignKeys: [fk("ba", ["a_id"], "cycle_a"), fk("missing", ["x"], "nowhere")] }),
  ];
  const layout = layoutEr(tables);
  const node = (name) => layout.nodes.find((n) => n.id === "app." + name);
  assert.equal(layout.nodes.length, 8);
  assert.ok(node("customers").x < node("orders").x && node("orders").x < node("order_items").x);
  assert.ok(node("products").x < node("order_items").x);
  assert.ok(node("audit").y > Math.max(node("orders").y + node("orders").height, node("customers").y + node("customers").height));
  assert.equal(node("customers").height, ER_LAYOUT.header + ER_LAYOUT.maxRows * ER_LAYOUT.row + ER_LAYOUT.footer + ER_LAYOUT.padding);
  assert.equal(node("products").height, ER_LAYOUT.header + ER_LAYOUT.row + ER_LAYOUT.padding);
  assert.ok(node("settings").width > node("products").width);
  assert.deepEqual(layout.edges.map((e) => e.from + ">" + e.to).sort(), [
    "app.customers>app.customers",
    "app.cycle_a>app.cycle_b",
    "app.cycle_b>app.cycle_a",
    "app.order_items>app.orders",
    "app.order_items>app.products",
    "app.orders>app.customers",
  ]);
  assert.equal(new Set(layout.edges.map((e) => e.id)).size, layout.edges.length);
  for (const a of layout.nodes)
    for (const b of layout.nodes)
      if (a !== b) assert.ok(a.x + a.width <= b.x || b.x + b.width <= a.x || a.y + a.height <= b.y || b.y + b.height <= a.y, a.id + " overlaps " + b.id);
  for (const n of layout.nodes) assert.ok(n.x + n.width <= layout.width && n.y + n.height <= layout.height);
  assert.deepEqual(layoutEr([...tables].reverse()), layout);
  assert.deepEqual(layoutEr([]), { nodes: [], edges: [], width: 0, height: 0 });
});
