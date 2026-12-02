import { describe, expect, it } from "vitest";
import type { ColumnInfo, TableDetails } from "@/lib/database/types";
import { editableTableFor, representativeSql, resolveSource, simpleSelectSource } from "./editableResult";

function column(name: string, primaryKeyOrdinal = 0, extra: Partial<ColumnInfo> = {}): ColumnInfo {
  return {
    name,
    type: "integer",
    nullable: primaryKeyOrdinal === 0,
    defaultValue: null,
    comment: null,
    collation: null,
    primaryKeyOrdinal,
    writable: true,
    autoIncrement: false,
    ...extra,
  };
}

const details: TableDetails = {
  ref: { schema: "public", name: "orders", kind: "table" },
  columns: [column("id", 1), column("customer_id"), column("total"), column("created", 0, { writable: false })],
  primaryKey: ["id"],
  indexes: [],
  foreignKeys: [
    { name: "fk", schema: "public", table: "orders", columns: ["customer_id"], refSchema: "public", refTable: "customers", refColumns: ["id"] },
  ],
  referencedBy: [],
  constraints: [],
  triggers: [],
  comment: null,
};

describe("simpleSelectSource", () => {
  it.each([
    ["SELECT * FROM orders", { schema: null, name: "orders" }],
    ["select id, total from public.orders where total > 5 order by id limit 10;", { schema: "public", name: "orders" }],
    ["SELECT o.id, o.* FROM orders AS o WHERE o.id IN (SELECT id FROM x JOIN y ON true)", { schema: null, name: "orders" }],
    ['SELECT "Id" FROM "Sales"."Orders"', { schema: "Sales", name: "Orders" }],
    ["SELECT * FROM Orders", { schema: null, name: "orders" }],
  ])("accepts %s", (sql, expected) => {
    expect(simpleSelectSource("postgresql", sql)).toEqual(expected);
  });

  it("keeps identifier case on other engines and skips TOP", () => {
    expect(simpleSelectSource("sqlserver", "SELECT TOP (50) * FROM [dbo].[Orders]")).toEqual({ schema: "dbo", name: "Orders" });
    expect(simpleSelectSource("sqlserver", "SELECT TOP 5 Id FROM db.dbo.Orders")).toEqual({ schema: "dbo", name: "Orders" });
    expect(simpleSelectSource("mysql", "SELECT * FROM `shop`.`Orders`")).toEqual({ schema: "shop", name: "Orders" });
  });

  it.each([
    "SELECT count(*) FROM orders",
    "SELECT id AS key FROM orders",
    "SELECT DISTINCT id FROM orders",
    "SELECT * FROM orders o JOIN customers c ON c.id = o.customer_id",
    "SELECT * FROM orders, customers",
    "SELECT customer_id FROM orders GROUP BY customer_id",
    "SELECT * FROM orders UNION SELECT * FROM orders",
    "SELECT * FROM (SELECT * FROM orders) x",
    "WITH x AS (SELECT 1) SELECT * FROM x",
    "UPDATE orders SET total = 1",
    "SELECT 1",
    "SELECT * FROM orders; DELETE FROM orders",
  ])("rejects %s", (sql) => {
    expect(simpleSelectSource("postgresql", sql)).toBeNull();
  });
});

describe("resolveSource", () => {
  const keys = ["public.orders", "sales.orders", "public.customers", "audit.Log"];
  it("uses the only schema holding the table and its catalog spelling", () => {
    expect(resolveSource({ schema: null, name: "customers" }, keys, "public")).toEqual({ schema: "public", name: "customers" });
    expect(resolveSource({ schema: null, name: "log" }, keys, "public")).toEqual({ schema: "audit", name: "Log" });
  });
  it("prefers the default schema when the name is ambiguous or unknown", () => {
    expect(resolveSource({ schema: null, name: "orders" }, keys, "public")).toEqual({ schema: "public", name: "orders" });
    expect(resolveSource({ schema: null, name: "fresh" }, keys, "public")).toEqual({ schema: "public", name: "fresh" });
  });
  it("keeps an explicit schema", () => {
    expect(resolveSource({ schema: "sales", name: "ORDERS" }, keys, "public")).toEqual({ schema: "sales", name: "orders" });
  });
});

describe("editableTableFor", () => {
  it("maps result columns by name and builds the grid table", () => {
    const mapping = editableTableFor(details, ["total", "id", "customer_id"], true);
    expect(mapping.editable).toBe(true);
    if (!mapping.editable) return;
    expect(mapping.table).toEqual({
      schema: "public",
      name: "orders",
      columns: [
        { name: "total", writable: true },
        { name: "id", writable: true },
        { name: "customer_id", writable: true },
      ],
      primaryKey: [1],
    });
    expect(mapping.columns[2].foreignKey).toEqual({ schema: "public", table: "customers", column: "id" });
    expect(mapping.columns[1].primaryKeyOrdinal).toBe(1);
  });

  it("matches column names case-insensitively", () => {
    expect(editableTableFor(details, ["ID", "TOTAL"], true).editable).toBe(true);
  });

  it("explains why a result stays read-only", () => {
    expect(editableTableFor(details, ["total"], true)).toMatchObject({ editable: false, reason: "keyMissing" });
    expect(editableTableFor(details, ["id", "nope"], true)).toMatchObject({ editable: false, reason: "columns" });
    expect(editableTableFor(details, ["id", "id"], true)).toMatchObject({ editable: false, reason: "columns" });
    expect(editableTableFor({ ...details, primaryKey: [] }, ["id"], true)).toMatchObject({ editable: false, reason: "noPrimaryKey" });
    const readOnly = editableTableFor(details, ["id", "created"], false);
    expect(readOnly).toMatchObject({ editable: false, reason: "session" });
    expect(readOnly.columns?.every((c) => !c.writable)).toBe(true);
  });

  it("keeps generated columns read-only", () => {
    const mapping = editableTableFor(details, ["id", "created"], true);
    expect(mapping.columns?.[1].writable).toBe(false);
  });
});

describe("representativeSql", () => {
  const mapping = editableTableFor(details, ["id", "total"], true);
  if (!mapping.editable) throw Error("expected editable");
  it("describes each edit kind as a writing statement", () => {
    expect(representativeSql("postgresql", mapping.table, { kind: "delete", original: [1n, 2] })).toBe(
      'DELETE FROM "public"."orders" WHERE "id" = ?',
    );
    expect(
      representativeSql("mysql", mapping.table, { kind: "update", original: [1n, 2], values: new Map([[1, 3]]) }),
    ).toBe("UPDATE `public`.`orders` SET `total` = ? WHERE `id` = ?");
    expect(representativeSql("sqlserver", mapping.table, { kind: "insert", values: new Map() })).toBe(
      "INSERT INTO [public].[orders] DEFAULT VALUES",
    );
  });
});
