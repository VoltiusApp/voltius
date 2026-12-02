// describeColumns / describeTable / objectDdl for the server engines with
// canned catalog rows.
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  describeColumns,
  describeTable,
  objectDdl,
} from "../../src/lib/database/metadata.ts";
import { fakeContext } from "./metadataFakes.mjs";

const orders = { schema: "app", name: "orders", kind: "table" };

const PG = [
  ["pg_get_partkeydef", ["k", "p"], [[null, "p"]]],
  ["format_type(a.atttypid", ["c"], [
    ["id", "integer", 0n, null, null, null, 1n, 1n, 1n],
    ["code", "character varying(20)", 1n, "'x'::character varying", "Code", "C", 0n, 1n, 0n],
    ["total", "numeric(12,2)", 1n, "GENERATED ALWAYS AS ((qty * price)) STORED", null, null, 0n, 0n, 0n],
    ["serial_no", "bigint", 0n, "nextval('orders_serial_no_seq'::regclass)", null, null, 0n, 1n, 1n],
    ["locked", "integer", 0n, null, null, null, 0n, 0n, 1n],
  ]],
  ["pg_catalog.pg_index ix", ["i"], [
    ["orders_pkey", 1n, 1n, "btree", "CREATE UNIQUE INDEX orders_pkey ON app.orders USING btree (id)", "id"],
    ["orders_code", 0n, 0n, "btree", "CREATE INDEX orders_code ON app.orders USING btree (code, lower((code)::text))", "code"],
    ["orders_code", 0n, 0n, "btree", "CREATE INDEX orders_code ON app.orders USING btree (code, lower((code)::text))", "lower((code)::text)"],
  ]],
  ["con.conparentid = 0 AND rn.nspname", ["f"], [["fk_line_order", "app", "lines", "order_id", "app", "orders", "id", "a", "d"]]],
  ["con.contype = 'f' AND n.nspname", ["f"], [
    ["fk_customer", "app", "orders", "customer_id", "app", "customers", "id", "a", "c"],
    ["fk_pair", "app", "orders", "a", "ref", "pairs", "a2", "r", "n"],
    ["fk_pair", "app", "orders", "b", "ref", "pairs", "b2", "r", "n"],
  ]],
  ["pg_get_constraintdef", ["c"], [
    ["orders_pkey", "p", "PRIMARY KEY (id)"],
    ["fk_customer", "f", "FOREIGN KEY (customer_id) REFERENCES app.customers(id) ON DELETE CASCADE"],
    ["chk_total", "c", "CHECK (total > 0::numeric)"],
    ["no_overlap", "x", "EXCLUDE USING gist (id WITH =)"],
    ["ctrig", "t", "TRIGGER"],
  ]],
  ["t.tgtype::int", ["t"], [["trg_audit", 23n, "CREATE TRIGGER trg_audit BEFORE INSERT OR UPDATE ON app.orders FOR EACH ROW EXECUTE FUNCTION audit()"]]],
  ["pg_total_relation_size", ["o"], [["orders", "Order table", 100n, 16384n, 1n, null]]],
];

test("PostgreSQL columns cover identity, serial, generated and collation", async () => {
  const { ctx, calls } = fakeContext("postgresql", PG);
  const columns = await describeColumns(ctx, orders);
  assert.deepEqual(calls[0].parameters, ["app", "orders"]);
  assert.deepEqual(columns[0], {
    name: "id", type: "integer", nullable: false, defaultValue: null, comment: null, collation: null,
    primaryKeyOrdinal: 1, writable: true, autoIncrement: true,
  });
  assert.equal(columns[1].collation, "C");
  assert.equal(columns[1].comment, "Code");
  assert.equal(columns[2].writable, false);
  assert.equal(columns[3].autoIncrement, true);
});

test("PostgreSQL describeTable assembles keys, indexes, FKs, constraints and triggers", async () => {
  const { ctx, calls } = fakeContext("postgresql", PG);
  const details = await describeTable(ctx, orders);
  assert.deepEqual(details.primaryKey, ["id"]);
  assert.deepEqual(details.indexes.map((i) => [i.name, i.columns, i.unique, i.primary, i.method]), [
    ["orders_pkey", ["id"], true, true, "btree"],
    ["orders_code", ["code", "lower((code)::text)"], false, false, "btree"],
  ]);
  assert.deepEqual(details.foreignKeys, [
    { name: "fk_customer", schema: "app", table: "orders", columns: ["customer_id"], refSchema: "app", refTable: "customers", refColumns: ["id"], onUpdate: "NO ACTION", onDelete: "CASCADE" },
    { name: "fk_pair", schema: "app", table: "orders", columns: ["a", "b"], refSchema: "ref", refTable: "pairs", refColumns: ["a2", "b2"], onUpdate: "RESTRICT", onDelete: "SET NULL" },
  ]);
  assert.equal(details.referencedBy[0].onDelete, "SET DEFAULT");
  assert.deepEqual(details.constraints.map((c) => c.type), ["primary", "foreign", "check", "exclusion", "other"]);
  assert.deepEqual(details.triggers.map((t) => [t.timing, t.events]), [["BEFORE", "INSERT OR UPDATE"]]);
  assert.equal(details.comment, "Order table");
  assert.equal(details.rowEstimate, 100);
  assert.equal(details.sizeBytes, 16384);
  assert.ok(calls.every((c) => c.options.maxRows === 5000));
  const meta = calls.find((c) => c.sql.includes("pg_total_relation_size"));
  assert.deepEqual(meta.parameters, ["app", "orders"]);
  assert.match(meta.sql, /AND c\.relname = \?/);
});

test("PostgreSQL views skip key lookups; unknown kinds have no structure", async () => {
  const { ctx, calls } = fakeContext("postgresql", PG);
  const view = await describeTable(ctx, { schema: "app", name: "v", kind: "view" });
  assert.deepEqual([view.indexes, view.foreignKeys, view.constraints, view.triggers], [[], [], [], []]);
  assert.equal(calls.length, 2);
});

test("PostgreSQL DDL is generated for tables and read for other objects", async () => {
  let { ctx } = fakeContext("postgresql", PG);
  const ddl = await objectDdl(ctx, orders);
  for (const part of [
    'CREATE TABLE "app"."orders" (\n  "id" integer GENERATED BY DEFAULT AS IDENTITY NOT NULL,',
    '"code" character varying(20) COLLATE "C" DEFAULT \'x\'::character varying,',
    '"total" numeric(12,2) GENERATED ALWAYS AS ((qty * price)) STORED',
    "\"serial_no\" bigint NOT NULL DEFAULT nextval('orders_serial_no_seq'::regclass)",
    '"locked" integer GENERATED ALWAYS AS IDENTITY NOT NULL',
    'CONSTRAINT "orders_pkey" PRIMARY KEY (id)',
    'CONSTRAINT "no_overlap" EXCLUDE USING gist (id WITH =)',
    "CREATE INDEX orders_code ON app.orders USING btree (code, lower((code)::text));",
    "COMMENT ON TABLE \"app\".\"orders\" IS E'Order table';",
    "COMMENT ON COLUMN \"app\".\"orders\".\"code\" IS E'Code';",
    "CREATE TRIGGER trg_audit BEFORE INSERT",
  ])
    assert.ok(ddl.includes(part), part);
  assert.ok(!ddl.includes("CREATE UNIQUE INDEX orders_pkey"), "constraint indexes are not repeated");
  assert.ok(!ddl.includes('CONSTRAINT "ctrig"'), "constraint triggers are not table constraints");

  ({ ctx } = fakeContext("postgresql", [
    ["pg_get_viewdef", ["d"], [["CREATE OR REPLACE VIEW app.v AS\n SELECT 1;"]]],
    ["pg_total_relation_size", ["o"], [["v", "View comment", null, null, 0n, null]]],
  ]));
  assert.equal(
    await objectDdl(ctx, { schema: "app", name: "v", kind: "view" }),
    "CREATE OR REPLACE VIEW app.v AS\n SELECT 1;\n\nCOMMENT ON VIEW \"app\".\"v\" IS E'View comment';\n",
  );
  ({ ctx } = fakeContext("postgresql", [["pg_get_functiondef", ["d"], [["CREATE FUNCTION f(a int) ... $f$\n"], ["CREATE FUNCTION f(a text) ... $f$"]]]]));
  assert.equal(await objectDdl(ctx, { schema: "app", name: "f", kind: "function" }), "CREATE FUNCTION f(a int) ... $f$;\n\nCREATE FUNCTION f(a text) ... $f$;\n");
  ({ ctx } = fakeContext("postgresql", [["pg_sequence s", ["s"], [["bigint", 1n, 1n, 9223372036854775807n, 10n, 1n, "1"]]]]));
  assert.equal(
    await objectDdl(ctx, { schema: "app", name: "s", kind: "sequence" }),
    'CREATE SEQUENCE "app"."s" AS bigint INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 10 CACHE 1 CYCLE;\n',
  );
  ({ ctx } = fakeContext("postgresql"));
  await assert.rejects(objectDdl(ctx, { schema: "app", name: "nope", kind: "trigger" }), /trigger app\.nope was not found/);
});

const MS = [
  ["sys.identity_columns", ["c"], [["id", "1", "1"]]],
  ["sys.computed_columns", ["c"], [
    ["id", "int", 0n, null, null, null, 1n, 0n, 1n],
    ["name", "nvarchar(50)", 1n, "(N'x')", "Name", "SQL_Latin1_General_CP1_CI_AS", 0n, 1n, 0n],
    ["total", "decimal(12,2)", 1n, "GENERATED ALWAYS AS ([qty]*(2)) STORED", null, null, 0n, 0n, 0n],
    ["qty", "int", 0n, "((0))", null, null, 0n, 1n, 0n],
  ]],
  ["is_included_column", ["i"], [
    ["PK_orders", 1n, 1n, "CLUSTERED", null, "id", 0n, 0n, 0n],
    ["IX_name", 0n, 0n, "NONCLUSTERED", "([name] IS NOT NULL)", "name", 0n, 1n, 0n],
    ["IX_name", 0n, 0n, "NONCLUSTERED", "([name] IS NOT NULL)", "qty", 1n, 0n, 0n],
    ["UQ_name", 1n, 0n, "NONCLUSTERED", null, "name", 0n, 0n, 1n],
    ["CCI", 0n, 0n, "CLUSTERED COLUMNSTORE", null, "qty", 0n, 0n, 0n],
  ]],
  ["WHERE rs.name = ?", ["f"], []],
  ["WHERE ps.name = ?", ["f"], [["FK_cust", "dbo", "orders", "customer_id", "dbo", "customers", "id", "NO_ACTION", "SET_NULL"]]],
  ["sys.check_constraints", ["c"], [["CK_qty", "check", "CHECK ([qty]>=(0))"], ["DF_qty", "other", "DEFAULT ((0)) FOR [qty]"]]],
  ["sys.trigger_events", ["t"], [
    ["trg", "AFTER", "INSERT", "CREATE TRIGGER trg ON dbo.orders AFTER INSERT, UPDATE AS SELECT 1"],
    ["trg", "AFTER", "UPDATE", "CREATE TRIGGER trg ON dbo.orders AFTER INSERT, UPDATE AS SELECT 1"],
  ]],
  ["sys.allocation_units", ["o"], [["orders", "Orders", 10n, 8192n, 1n, null]]],
];
const dboOrders = { schema: "dbo", name: "orders", kind: "table" };

test("SQL Server describeTable strips default parentheses and builds index DDL", async () => {
  const { ctx, calls } = fakeContext("sqlserver", MS);
  const details = await describeTable(ctx, dboOrders);
  assert.deepEqual(details.columns.map((c) => c.defaultValue), [null, "N'x'", "GENERATED ALWAYS AS ([qty]*(2)) STORED", "0"]);
  const index = details.indexes.find((i) => i.name === "IX_name");
  assert.deepEqual(index.columns, ["name"]);
  assert.equal(index.definition, "CREATE NONCLUSTERED INDEX [IX_name] ON [dbo].[orders] ([name] DESC) INCLUDE ([qty]) WHERE ([name] IS NOT NULL)");
  assert.equal(details.indexes.find((i) => i.name === "CCI").definition, "CREATE CLUSTERED COLUMNSTORE INDEX [CCI] ON [dbo].[orders]");
  assert.deepEqual(details.constraints.map((c) => [c.name, c.type, c.definition]), [
    ["PK_orders", "primary", "PRIMARY KEY CLUSTERED ([id])"],
    ["UQ_name", "unique", "UNIQUE ([name])"],
    ["FK_cust", "foreign", "FOREIGN KEY ([customer_id]) REFERENCES [dbo].[customers] ([id]) ON DELETE SET NULL"],
    ["CK_qty", "check", "CHECK ([qty]>=(0))"],
    ["DF_qty", "other", "DEFAULT ((0)) FOR [qty]"],
  ]);
  assert.deepEqual(details.triggers.map((t) => [t.name, t.events]), [["trg", "INSERT OR UPDATE"]]);
  assert.deepEqual(calls.find((c) => c.sql.includes("sys.check_constraints")).parameters, ["dbo", "orders", "dbo", "orders"]);
});

test("SQL Server DDL uses GO batches and keeps identity seeds", async () => {
  let { ctx } = fakeContext("sqlserver", MS);
  const ddl = await objectDdl(ctx, dboOrders);
  for (const part of [
    "CREATE TABLE [dbo].[orders] (\n  [id] int NOT NULL IDENTITY(1,1),",
    "[name] nvarchar(50) COLLATE SQL_Latin1_General_CP1_CI_AS NULL DEFAULT N'x',",
    "[total] AS ([qty]*(2)) PERSISTED",
    "[qty] int NOT NULL DEFAULT 0",
    "CONSTRAINT [PK_orders] PRIMARY KEY CLUSTERED ([id])",
    "CONSTRAINT [CK_qty] CHECK ([qty]>=(0))",
    "\nGO\n\nCREATE NONCLUSTERED INDEX [IX_name]",
    "EXEC sys.sp_addextendedproperty @name = N'MS_Description', @value = N'Orders'",
    "CREATE TRIGGER trg ON dbo.orders",
  ])
    assert.ok(ddl.includes(part), part);
  assert.ok(!ddl.includes("CONSTRAINT [DF_qty]"));
  assert.ok(ddl.endsWith("\nGO\n"));
  ({ ctx } = fakeContext("sqlserver", [["OBJECT_DEFINITION(o.object_id)", ["d"], [[null]]]]));
  assert.match(await objectDdl(ctx, { schema: "dbo", name: "p", kind: "procedure" }), /^-- The definition of \[dbo\]\.\[p\] is encrypted/);
  ({ ctx } = fakeContext("sqlserver", [["sys.sequences", ["s"], [["bigint", "1", "1", "1", "100", 0n, 1n, null]]]]));
  assert.equal(await objectDdl(ctx, { schema: "dbo", name: "s", kind: "sequence" }), "CREATE SEQUENCE [dbo].[s] AS bigint START WITH 1 INCREMENT BY 1 MINVALUE 1 MAXVALUE 100 NO CYCLE CACHE\nGO\n");
});

const MY = (engine) => [
  ["c.generation_expression", ["c"], [
    ["id", "int unsigned", 0n, null, "", null, 1n, "auto_increment", ""],
    ["name", "varchar(20)", 1n, engine === "mariadb" ? "'it''s'" : "it's", "Name", "utf8mb4_0900_ai_ci", 0n, "", ""],
    ["created", "timestamp", 1n, engine === "mariadb" ? "current_timestamp()" : "CURRENT_TIMESTAMP", "", null, 0n, "DEFAULT_GENERATED on update CURRENT_TIMESTAMP", ""],
    ["uid", "char(36)", 1n, "uuid()", "", null, 0n, "DEFAULT_GENERATED", ""],
    ["qty", "int", 0n, "0", "", null, 0n, "", ""],
    ["total", "decimal(10,2)", 1n, null, "", null, 0n, "STORED GENERATED", "(`qty` * 2)"],
    ["note", "text", 1n, engine === "mariadb" ? "NULL" : null, "", null, 0n, "", ""],
  ]],
  ["information_schema.statistics", ["i"], [["PRIMARY", 1n, 1n, "BTREE", null, "id"], ["uq_name", 1n, 0n, "BTREE", null, "name"]]],
  ["k.referenced_table_schema = ?", ["f"], []],
  ["AND k.table_schema = ?", ["f"], [["fk_c", "shop", "orders", "cid", "shop", "customers", "id", "RESTRICT", "CASCADE"]]],
  ["check_constraints", new Error("Unknown table 'CHECK_CONSTRAINTS'")],
  ["table_constraints", ["c"], [["PRIMARY", "PRIMARY KEY", null], ["uq_name", "UNIQUE", null], ["fk_c", "FOREIGN KEY", null], ["chk", "CHECK", null]]],
  ["information_schema.triggers", ["t"], [["trg", "BEFORE", "INSERT", "BEGIN SET NEW.qty = 1; END"]]],
  ["information_schema.tables", ["o"], [["orders", "Orders", 5n, 32768n, 1n, null]]],
  ["SHOW CREATE TABLE", ["Table", "Create Table"], [["orders", "CREATE TABLE `orders` (`id` int)"]]],
];
const shopOrders = { schema: "shop", name: "orders", kind: "table" };

test("MySQL/MariaDB columns normalize defaults and generated columns", async () => {
  for (const engine of ["mysql", "mariadb"]) {
    const { ctx } = fakeContext(engine, MY(engine));
    const columns = await describeColumns(ctx, shopOrders);
    assert.deepEqual(columns.map((c) => c.defaultValue), [
      null,
      "'it''s'",
      engine === "mariadb" ? "current_timestamp()" : "CURRENT_TIMESTAMP",
      engine === "mariadb" ? "uuid()" : "(uuid())",
      "0",
      "GENERATED ALWAYS AS ((`qty` * 2)) STORED",
      null,
    ], engine);
    assert.deepEqual(columns.map((c) => c.writable), [false, true, true, true, true, false, true]);
    assert.equal(columns[0].autoIncrement, true);
    assert.equal(columns[0].comment, null);
    assert.equal(columns[1].collation, "utf8mb4_0900_ai_ci");
  }
});

test("MySQL describeTable falls back when CHECK_CONSTRAINTS is missing", async () => {
  const { ctx, calls } = fakeContext("mysql", MY("mysql"));
  const details = await describeTable(ctx, shopOrders);
  assert.deepEqual(details.constraints.map((c) => [c.name, c.type, c.definition]), [
    ["PRIMARY", "primary", "PRIMARY KEY (`id`)"],
    ["uq_name", "unique", "UNIQUE (`name`)"],
    ["fk_c", "foreign", "FOREIGN KEY (`cid`) REFERENCES `shop`.`customers` (`id`) ON DELETE CASCADE ON UPDATE RESTRICT"],
  ]);
  assert.ok(calls.some((c) => c.sql.includes("tc.constraint_type, NULL")), "fallback query ran");
  assert.equal(details.triggers[0].definition, "CREATE TRIGGER `trg` BEFORE INSERT ON `shop`.`orders` FOR EACH ROW BEGIN SET NEW.qty = 1; END");
  assert.equal(details.rowEstimate, 5);
});

test("MariaDB CHECK clauses are scoped by table and get parentheses", async () => {
  const answers = MY("mariadb").map((a) =>
    a[0] === "check_constraints" ? ["check_constraints", ["c"], [["chk", "CHECK", "`qty` >= 0"], ["chk2", "CHECK", "(`qty` < 9)"]]] : a,
  );
  const { ctx, calls } = fakeContext("mariadb", answers);
  const details = await describeTable(ctx, shopOrders);
  assert.deepEqual(details.constraints.map((c) => c.definition), ["CHECK (`qty` >= 0)", "CHECK (`qty` < 9)"]);
  assert.match(calls.find((c) => c.sql.includes("check_constraints")).sql, /cc\.table_name = tc\.table_name/);
});

test("MySQL DDL uses SHOW CREATE and wraps compound bodies in DELIMITER", async () => {
  let { ctx, calls } = fakeContext("mysql", MY("mysql"));
  assert.equal(
    await objectDdl(ctx, shopOrders),
    "CREATE TABLE `orders` (`id` int);\n\nDELIMITER $$\nCREATE TRIGGER `trg` BEFORE INSERT ON `shop`.`orders` FOR EACH ROW BEGIN SET NEW.qty = 1; END$$\nDELIMITER ;\n",
  );
  assert.equal(calls.find((c) => c.sql.startsWith("SHOW")).sql, "SHOW CREATE TABLE `shop`.`orders`");
  ({ ctx, calls } = fakeContext("mariadb", [["SHOW CREATE FUNCTION", ["Function", "sql_mode", "Create Function"], [["f", "", "CREATE FUNCTION `f`() RETURNS int RETURN 1"]]]]));
  assert.equal(await objectDdl(ctx, { schema: "shop", name: "f`x", kind: "function" }), "CREATE FUNCTION `f`() RETURNS int RETURN 1;\n");
  assert.equal(calls[0].sql, "SHOW CREATE FUNCTION `shop`.`f``x`");
  ({ ctx } = fakeContext("mysql", [["SHOW CREATE PROCEDURE", ["Procedure", "sql_mode", "Create Procedure"], [["p", "", null]]]]));
  assert.match(await objectDdl(ctx, { schema: "shop", name: "p", kind: "procedure" }), /^-- The definition of `shop`\.`p` is not visible/);
  ({ ctx } = fakeContext("mysql", [["SHOW CREATE TRIGGER", ["Trigger", "sql_mode", "SQL Original Statement"], [["t", "", "CREATE TRIGGER t BEFORE INSERT ON o FOR EACH ROW SET NEW.a = 1"]]]]));
  assert.equal(await objectDdl(ctx, { schema: "shop", name: "t", kind: "trigger" }), "CREATE TRIGGER t BEFORE INSERT ON o FOR EACH ROW SET NEW.a = 1;\n");
  ({ ctx } = fakeContext("mysql"));
  await assert.rejects(objectDdl(ctx, { schema: "shop", name: "m", kind: "materialized-view" }), /not found/);
});
