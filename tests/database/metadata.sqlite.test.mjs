// Metadata functions against a real SQLite database (node:sqlite), including
// the table-rebuild recipe with enforced foreign keys.
import assert from "node:assert/strict";
import { test } from "node:test";
import { DatabaseSync } from "node:sqlite";
import {
  allColumns,
  createTableStatement,
  describeColumns,
  describeTable,
  designStatements,
  listDatabases,
  listObjects,
  listSchemas,
  objectDdl,
  searchCatalog,
  sqlTemplate,
  supportedKinds,
  tableActionStatements,
} from "../../src/lib/database/metadata.ts";
import { tableInfoFromDetails } from "../../src/lib/database/catalog.ts";
import { execAll, sqliteContext } from "./metadataFakes.mjs";

const PARENT = 'parent "p"';
const P = '"parent ""p"""';

function fixture(t) {
  const { db, ctx, calls } = sqliteContext();
  t.after(() => db.close());
  db.exec(`
    CREATE TABLE ${P} (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      code TEXT NOT NULL UNIQUE COLLATE NOCASE,
      qty INTEGER DEFAULT 0 CONSTRAINT qty_positive CHECK (qty >= 0),
      label TEXT,
      upper_label TEXT GENERATED ALWAYS AS (upper(label)) STORED
    );
    CREATE INDEX "idx label" ON ${P} (label);
    CREATE TABLE child (id INTEGER PRIMARY KEY, parent_id INTEGER, note TEXT,
      CONSTRAINT fk_child_parent FOREIGN KEY (parent_id) REFERENCES ${P} (id) ON DELETE CASCADE);
    CREATE TABLE audit (pid INTEGER REFERENCES ${P});
    CREATE TRIGGER trg_parent AFTER INSERT ON ${P} BEGIN INSERT INTO audit (pid) VALUES (new.id); END;
    CREATE VIEW v_parent AS SELECT id, code FROM ${P};
    CREATE TABLE wr (k TEXT PRIMARY KEY, v BLOB) WITHOUT ROWID;
    INSERT INTO ${P} (code, qty, label) VALUES ('a', 1, 'alpha'), ('b', 2, NULL);
    INSERT INTO child (parent_id, note) VALUES (1, 'one'), (2, 'two');
  `);
  return { db, ctx, calls };
}

const ref = { schema: "main", name: PARENT, kind: "table" };
const count = (db, sql) => Number(db.prepare(sql).get().n);

test("SQLite lists databases, schemas, kinds and objects", async (t) => {
  const { ctx, calls } = fixture(t);
  assert.deepEqual(supportedKinds("sqlite"), ["table", "view", "trigger"]);
  assert.deepEqual(await listDatabases(ctx), ["main"]);
  assert.deepEqual(await listSchemas(ctx), [{ name: "main", isDefault: true }]);
  const tables = await listObjects(ctx, "main", "table");
  assert.deepEqual(tables.map((o) => o.name), ["audit", "child", PARENT, "wr"]);
  assert.ok(tables.every((o) => o.editable && o.kind === "table" && o.schema === "main"));
  assert.deepEqual((await listObjects(ctx, "main", "table", "PAR")).map((o) => o.name), [PARENT]);
  assert.deepEqual(await listObjects(ctx, "main", "table", "100%_"), []);
  const [trigger] = await listObjects(ctx, "main", "trigger");
  assert.equal(trigger.parent, PARENT);
  assert.deepEqual((await listObjects(ctx, "main", "view")).map((o) => [o.name, o.editable]), [["v_parent", false]]);
  assert.deepEqual(await listObjects(ctx, "main", "function"), []);
  assert.ok(calls.every((c) => c.options.maxRows <= 5000));
});

test("SQLite columns expose collation, generated expressions and AUTOINCREMENT", async (t) => {
  const { ctx } = fixture(t);
  const columns = await describeColumns(ctx, ref);
  const by = Object.fromEntries(columns.map((c) => [c.name, c]));
  assert.deepEqual(columns.map((c) => c.name), ["id", "code", "qty", "label", "upper_label"]);
  assert.equal(by.id.autoIncrement, true);
  assert.equal(by.id.primaryKeyOrdinal, 1);
  assert.equal(by.code.collation, "NOCASE");
  assert.equal(by.code.nullable, false);
  assert.equal(by.qty.defaultValue, "0");
  assert.equal(by.upper_label.defaultValue, "GENERATED ALWAYS AS (upper(label)) STORED");
  assert.equal(by.upper_label.writable, false);
  assert.equal(by.label.writable, true);
});

test("SQLite describeTable reads keys, indexes, FKs both ways, checks and triggers", async (t) => {
  const { ctx } = fixture(t);
  const details = await describeTable(ctx, ref);
  assert.deepEqual(details.primaryKey, ["id"]);
  const label = details.indexes.find((i) => i.name === "idx label");
  assert.deepEqual(label.columns, ["label"]);
  assert.match(label.definition, /CREATE INDEX "idx label"/);
  const unique = details.indexes.find((i) => i.unique && !i.definition);
  assert.deepEqual(unique.columns, ["code"]);
  const referencedBy = Object.fromEntries(details.referencedBy.map((fk) => [fk.table, fk]));
  assert.equal(referencedBy.child.name, "fk_child_parent");
  assert.equal(referencedBy.child.onDelete, "CASCADE");
  assert.deepEqual(referencedBy.audit.refColumns, ["id"]);
  assert.equal(referencedBy.audit.table, "audit");
  assert.ok(details.constraints.some((c) => c.type === "check" && c.definition === 'CONSTRAINT "qty_positive" CHECK (qty >= 0)'));
  assert.ok(details.constraints.some((c) => c.type === "primary" && c.definition === 'PRIMARY KEY ("id")'));
  assert.deepEqual(details.triggers.map((x) => [x.name, x.timing, x.events]), [["trg_parent", "AFTER", "INSERT"]]);
  assert.equal(details.comment, null);

  const child = await describeTable(ctx, { schema: "main", name: "child", kind: "table" });
  assert.deepEqual(child.foreignKeys.map((fk) => [fk.name, fk.columns, fk.refTable, fk.refColumns]), [
    ["fk_child_parent", ["parent_id"], PARENT, ["id"]],
  ]);
  const audit = await describeTable(ctx, { schema: "main", name: "audit", kind: "table" });
  assert.deepEqual(audit.foreignKeys[0].refColumns, ["id"]);
  assert.match(audit.foreignKeys[0].name, /^fk_audit_pid$/);

  const wr = await describeTable(ctx, { schema: "main", name: "wr", kind: "table" });
  assert.ok(wr.constraints.some((c) => c.type === "other" && c.definition === "WITHOUT ROWID"));

  const view = await describeTable(ctx, { schema: "main", name: "v_parent", kind: "view" });
  assert.deepEqual(view.columns.map((c) => c.name), ["id", "code"]);
  assert.deepEqual(view.indexes, []);

  const info = tableInfoFromDetails(details, true);
  assert.deepEqual(info.primaryKey, [0]);
  assert.deepEqual(info.columns.map((c) => c.writable), [true, true, true, true, false]);
  assert.ok(tableInfoFromDetails(details, false).columns.every((c) => !c.writable));
  assert.deepEqual(tableInfoFromDetails({ ...details, primaryKey: ["id", "missing"] }, true).primaryKey, []);
});

test("SQLite DDL, completion columns and catalog search", async (t) => {
  const { ctx } = fixture(t);
  const ddl = await objectDdl(ctx, ref);
  assert.match(ddl, /^CREATE TABLE "parent ""p"""/);
  assert.match(ddl, /CREATE INDEX "idx label"/);
  assert.match(ddl, /CREATE TRIGGER trg_parent/);
  assert.match(await objectDdl(ctx, { schema: "main", name: "v_parent", kind: "view" }), /^CREATE VIEW v_parent/);
  await assert.rejects(objectDdl(ctx, { schema: "main", name: "missing", kind: "table" }), /not found/);
  const columns = await allColumns(ctx);
  assert.deepEqual(columns["main.child"], ["id", "parent_id", "note"]);
  assert.deepEqual(columns["main.v_parent"], ["id", "code"]);
  assert.equal(Object.keys(await allColumns(ctx, 1)).length, 1);
  const hits = await searchCatalog(ctx, "parent");
  assert.equal(hits[0].object.name, PARENT);
  assert.ok(hits.some((h) => h.column === "parent_id" && h.object.name === "child"));
  assert.deepEqual(await searchCatalog(ctx, "   "), []);
});

test("simple SQLite changes use ALTER TABLE and CREATE INDEX", async (t) => {
  const { db, ctx } = fixture(t);
  const current = await describeTable(ctx, ref);
  const statements = designStatements("sqlite", ref, [
    { kind: "add-column", column: { name: "note", type: "TEXT", nullable: true, defaultValue: "'n/a'", primaryKey: false, autoIncrement: false, comment: "ignored" } },
    { kind: "rename-column", column: "label", to: "title" },
    { kind: "add-index", name: "by note", columns: ["note"], unique: false },
    { kind: "table-comment", comment: "SQLite has no comments" },
  ], current);
  assert.deepEqual(statements, [
    `ALTER TABLE "main".${P} ADD COLUMN "note" TEXT DEFAULT 'n/a'`,
    `ALTER TABLE "main".${P} RENAME COLUMN "label" TO "title"`,
    `CREATE INDEX "main"."by note" ON ${P} ("note")`,
  ]);
  execAll(db, statements);
  assert.equal(db.prepare(`SELECT title, note FROM ${P} WHERE id = 1`).get().title, "alpha");
});

const rebuild = [
  { kind: "alter-column", column: "qty", type: "NUMERIC", nullable: false, defaultValue: "5" },
  { kind: "rename-column", column: "label", to: "title" },
  { kind: "add-column", column: { name: "created", type: "TEXT", nullable: false, defaultValue: "CURRENT_TIMESTAMP", primaryKey: false, autoIncrement: false, comment: null } },
];

test("SQLite rebuild refuses to fire ON DELETE CASCADE inside a transaction", async (t) => {
  const { db, ctx } = fixture(t);
  const statements = designStatements("sqlite", ref, rebuild, await describeTable(ctx, ref));
  assert.equal(statements[0], "PRAGMA foreign_keys = OFF");
  db.exec("BEGIN");
  assert.throws(() => execAll(db, statements), /CHECK constraint failed: Tables referencing parent "p" use ON DELETE actions/);
  db.exec("ROLLBACK");
  assert.equal(count(db, "SELECT count(*) AS n FROM child"), 2);
  assert.equal(count(db, `SELECT count(*) AS n FROM ${P}`), 2);
});

test("SQLite rebuild keeps data, children, generated columns, checks, indexes and triggers", async (t) => {
  const { db, ctx } = fixture(t);
  const statements = designStatements("sqlite", ref, rebuild, await describeTable(ctx, ref));
  const audited = count(db, "SELECT count(*) AS n FROM audit");
  execAll(db, statements); // auto-commit mode: foreign_keys = OFF takes effect
  assert.equal(count(db, "SELECT count(*) AS n FROM audit"), audited, "copying rows back fires no trigger");
  assert.equal(Number(db.prepare("PRAGMA foreign_keys").get().foreign_keys), 1);
  assert.equal(count(db, "SELECT count(*) AS n FROM child"), 2);
  const rows = db.prepare(`SELECT id, code, qty, title, upper_label, created FROM ${P} ORDER BY id`).all();
  assert.deepEqual(rows.map((r) => [r.id, r.code, r.qty, r.title, r.upper_label]), [
    [1, "a", 1, "alpha", "ALPHA"],
    [2, "b", 2, null, null],
  ]);
  assert.ok(rows.every((r) => typeof r.created === "string"));
  const sql = db.prepare("SELECT sql FROM sqlite_schema WHERE name = ?").get(PARENT).sql;
  assert.match(sql, /"id" INTEGER PRIMARY KEY AUTOINCREMENT/);
  assert.match(sql, /COLLATE NOCASE/);
  assert.match(sql, /"qty" NUMERIC NOT NULL DEFAULT 5/);
  assert.match(sql, /CHECK \(qty >= 0\)/);
  assert.match(sql, /GENERATED ALWAYS AS \(upper\("?title"?\)\) STORED/);
  assert.equal(db.prepare("SELECT \"table\" AS t FROM pragma_foreign_key_list('child')").get().t, PARENT);
  assert.ok(db.prepare("SELECT 1 FROM sqlite_schema WHERE name = 'idx label'").get());
  db.exec(`INSERT INTO ${P} (code, title) VALUES ('c', 'gamma')`);
  assert.equal(count(db, "SELECT count(*) AS n FROM audit"), audited + 1, "trigger was recreated");
  assert.throws(() => db.exec(`INSERT INTO ${P} (code, qty) VALUES ('d', -1)`), /CHECK constraint failed/);
  assert.throws(() => db.exec(`INSERT INTO ${P} (code) VALUES ('A')`), /UNIQUE constraint failed/);
  assert.equal(db.prepare("SELECT count(*) AS n FROM v_parent").get().n, 3);
  assert.equal(count(db, "SELECT count(*) AS n FROM sqlite_schema WHERE name LIKE '_voltius%'"), 0);
});

test("SQLite rebuild runs inside a transaction when children use NO ACTION", async (t) => {
  const { db, ctx } = fixture(t);
  db.exec("DROP TABLE child");
  db.exec(`INSERT INTO audit (pid) VALUES (1), (2)`);
  const current = await describeTable(ctx, ref);
  const statements = designStatements("sqlite", ref, [
    { kind: "set-primary-key", columns: ["id"] },
    { kind: "drop-index", name: current.indexes.find((i) => i.unique && !i.definition).name },
    { kind: "rename-table", to: "renamed" },
  ], current);
  assert.ok(!statements.some((s) => s.includes("_voltius_fk_guard")));
  db.exec("BEGIN");
  execAll(db, statements);
  db.exec("COMMIT");
  assert.equal(count(db, "SELECT count(*) AS n FROM renamed"), 2);
  assert.equal(db.prepare("SELECT \"table\" AS t FROM pragma_foreign_key_list('audit')").get().t, "renamed");
  db.exec(`INSERT INTO renamed (code) VALUES ('a')`); // UNIQUE dropped
  assert.equal(count(db, "SELECT count(*) AS n FROM pragma_foreign_key_check"), 0);
});

test("SQLite rebuild adds and drops foreign keys and a primary key column", async (t) => {
  const { db, ctx } = fixture(t);
  const childRef = { schema: "main", name: "child", kind: "table" };
  let current = await describeTable(ctx, childRef);
  let statements = designStatements("sqlite", childRef, [
    { kind: "drop-foreign-key", name: "fk_child_parent" },
    { kind: "add-foreign-key", name: "fk_note", columns: ["parent_id"], refSchema: "main", refTable: "audit", refColumns: ["pid"], onDelete: "set null" },
    { kind: "drop-column", column: "note" },
  ], current);
  assert.ok(statements.some((s) => s.includes('CONSTRAINT "fk_note" FOREIGN KEY ("parent_id") REFERENCES "audit" ("pid") ON DELETE SET NULL')));
  db.exec("CREATE UNIQUE INDEX audit_pid ON audit (pid)"); // audit holds 1 and 2 from the trigger
  db.exec("BEGIN");
  execAll(db, statements);
  db.exec("COMMIT");
  current = await describeTable(ctx, childRef);
  assert.deepEqual(current.columns.map((c) => c.name), ["id", "parent_id"]);
  assert.deepEqual(current.foreignKeys.map((fk) => [fk.name, fk.refTable, fk.onDelete]), [["fk_note", "audit", "SET NULL"]]);
  statements = designStatements("sqlite", childRef, [
    { kind: "add-column", column: { name: "tenant", type: "TEXT", nullable: false, defaultValue: "'t1'", primaryKey: true, autoIncrement: false, comment: null } },
  ], current);
  execAll(db, statements);
  const after = await describeTable(ctx, childRef);
  assert.deepEqual(after.primaryKey, ["id", "tenant"]);
  assert.deepEqual(db.prepare("SELECT tenant FROM child ORDER BY id").all().map((r) => r.tenant), ["t1", "t1"]);
});

test("SQLite collapses key removal, column drop and new key into ONE rebuild", async (t) => {
  const { db, ctx } = fixture(t);
  const childRef = { schema: "main", name: "child", kind: "table" };
  const statements = designStatements("sqlite", childRef, [
    { kind: "set-primary-key", columns: [] },
    { kind: "drop-column", column: "id" },
    { kind: "set-primary-key", columns: ["parent_id"] },
  ], await describeTable(ctx, childRef));
  assert.equal(statements.filter((s) => s.startsWith('CREATE TABLE "main"."child"')).length, 1);
  assert.equal(statements.filter((s) => s === 'DROP TABLE "main"."child"').length, 1);
  db.exec("BEGIN");
  execAll(db, statements);
  db.exec("COMMIT");
  const after = await describeTable(ctx, childRef);
  assert.deepEqual(after.columns.map((c) => c.name), ["parent_id", "note"]);
  assert.deepEqual(after.primaryKey, ["parent_id"]);
  assert.deepEqual(after.foreignKeys.map((fk) => fk.name), ["fk_child_parent"]);
  assert.deepEqual(db.prepare("SELECT parent_id, note FROM child ORDER BY parent_id").all().map((r) => [r.parent_id, r.note]), [[1, "one"], [2, "two"]]);

  // Keeping the AUTOINCREMENT column in a composite key drops the keyword.
  const keyed = designStatements("sqlite", ref, [{ kind: "set-primary-key", columns: ["id", "code"] }], await describeTable(ctx, ref));
  execAll(db, keyed);
  const parent = await describeTable(ctx, ref);
  assert.deepEqual(parent.primaryKey, ["id", "code"]);
  assert.equal(parent.columns[0].autoIncrement, false);
  assert.equal(count(db, "SELECT count(*) AS n FROM child"), 2);
});

test("SQLite designer rejects unsafe fragments and impossible AUTOINCREMENT", async (t) => {
  const { ctx } = fixture(t);
  const current = await describeTable(ctx, ref);
  const add = (column) => designStatements("sqlite", ref, [{ kind: "add-column", column: { name: "x", type: "TEXT", nullable: true, defaultValue: null, primaryKey: false, autoIncrement: false, comment: null, ...column } }], current);
  assert.throws(() => add({ type: "TEXT); DROP TABLE child; --" }), /unbalanced/);
  assert.throws(() => add({ type: "TEXT; DROP TABLE child" }), /must not contain ';'/);
  assert.throws(() => add({ defaultValue: "1 -- comment" }), /must not contain comments/);
  assert.throws(() => add({ defaultValue: "1, y INTEGER" }), /top-level ','/);
  assert.throws(() => add({ nullable: false, defaultValue: "(1" }), /unbalanced|unterminated/);
  assert.throws(() => add({ autoIncrement: true }), /AUTOINCREMENT only on a single INTEGER PRIMARY KEY/);
  assert.throws(() => designStatements("sqlite", ref, [{ kind: "rename-column", column: "missing", to: "x" }, { kind: "set-primary-key", columns: ["missing"] }], current), /does not exist/);
  assert.throws(() => designStatements("sqlite", { ...ref, kind: "view" }, [], current), /Only tables/);
});

test("SQLite CREATE TABLE, table actions and templates execute", async (t) => {
  const { db } = fixture(t);
  const create = createTableStatement("sqlite", "main", "new table", [
    { kind: "add-column", column: { name: "id", type: "INTEGER", nullable: false, defaultValue: null, primaryKey: true, autoIncrement: true, comment: null } },
    { kind: "add-column", column: { name: "name", type: "TEXT", nullable: false, defaultValue: "'x'", primaryKey: false, autoIncrement: false, comment: null } },
    { kind: "add-column", column: { name: "made", type: "TEXT", nullable: true, defaultValue: "datetime('now')", primaryKey: false, autoIncrement: false, comment: null } },
    { kind: "add-foreign-key", name: "fk_new_parent", columns: ["id"], refSchema: "main", refTable: PARENT, refColumns: ["id"], onDelete: "CASCADE" },
    { kind: "add-index", name: "new by name", columns: ["name"], unique: true },
  ]);
  assert.match(create[0], /"id" INTEGER PRIMARY KEY AUTOINCREMENT NOT NULL/);
  assert.match(create[0], /"made" TEXT DEFAULT \(datetime\('now'\)\)/);
  execAll(db, create);
  db.exec(`INSERT INTO "new table" (id) VALUES (1)`);
  assert.equal(db.prepare(`SELECT name FROM "new table"`).get().name, "x");
  const table = { schema: "main", name: "new table", kind: "table" };
  for (const kind of ["select", "count"]) db.prepare(sqlTemplate("sqlite", table, ["id", "name"], kind)).all();
  execAll(db, tableActionStatements("sqlite", table, { kind: "duplicate", to: "copy", withData: true }));
  assert.equal(count(db, 'SELECT count(*) AS n FROM "copy"'), 1);
  execAll(db, tableActionStatements("sqlite", table, { kind: "truncate" }));
  execAll(db, tableActionStatements("sqlite", table, { kind: "rename", to: "renamed" }));
  execAll(db, tableActionStatements("sqlite", { ...table, name: "renamed" }, { kind: "drop" }));
  assert.equal(db.prepare("SELECT count(*) AS n FROM sqlite_schema WHERE name = 'renamed'").get().n, 0);
  assert.throws(() => tableActionStatements("sqlite", { ...table, kind: "view" }, { kind: "rename", to: "x" }), /only rename tables/);
});
