import { describe, expect, test } from "vitest";
import type { ColumnInfo, ForeignKeyInfo, TableDetails } from "@/lib/database/types";
import { MAX_NEIGHBOURS, edgePath, neighbourhood } from "./relationsGraph";

const col = (name: string, pk = 0): ColumnInfo => ({
  name,
  type: "int",
  nullable: false,
  defaultValue: null,
  comment: null,
  collation: null,
  primaryKeyOrdinal: pk,
  writable: true,
  autoIncrement: false,
});

const fk = (table: string, columns: string[], refTable: string, refColumns: string[], name = "fk_" + table + "_" + refTable): ForeignKeyInfo => ({
  name,
  schema: "public",
  table,
  columns,
  refSchema: "public",
  refTable,
  refColumns,
});

function orders(patch: Partial<TableDetails> = {}): TableDetails {
  return {
    ref: { schema: "public", name: "orders", kind: "table" },
    columns: [col("id", 1), col("customer_id"), col("note")],
    primaryKey: ["id"],
    indexes: [],
    foreignKeys: [fk("orders", ["customer_id"], "customers", ["id"])],
    referencedBy: [fk("order_items", ["order_id"], "orders", ["id"])],
    constraints: [],
    triggers: [],
    comment: null,
    ...patch,
  };
}

describe("neighbourhood", () => {
  test("keeps only key columns and adds one stub per related table", () => {
    const { tables, hidden } = neighbourhood(orders());
    expect(hidden).toBe(0);
    expect(tables.map((t) => t.ref.name)).toEqual(["orders", "customers", "order_items"]);
    expect(tables[0].columns.map((c) => c.name)).toEqual(["id", "customer_id"]);
    expect(tables[0].foreignKeys).toHaveLength(1);
    expect(tables[1].columns.map((c) => c.name)).toEqual(["id"]);
    expect(tables[2].columns.map((c) => c.name)).toEqual(["order_id"]);
    expect(tables[2].foreignKeys[0].refTable).toBe("orders");
  });

  test("self references do not create a second box", () => {
    const self = fk("orders", ["parent_id"], "orders", ["id"]);
    const { tables } = neighbourhood(orders({ foreignKeys: [self], referencedBy: [self] }));
    expect(tables.map((t) => t.ref.name)).toEqual(["orders"]);
  });

  test("caps the number of neighbours", () => {
    const many = Array.from({ length: MAX_NEIGHBOURS + 3 }, (_, i) => fk("t" + i, ["order_id"], "orders", ["id"]));
    const { tables, hidden } = neighbourhood(orders({ foreignKeys: [], referencedBy: many }));
    expect(tables).toHaveLength(MAX_NEIGHBOURS + 1);
    expect(hidden).toBe(3);
  });
});

describe("edgePath", () => {
  const box = (x: number) => ({ x, y: 0, width: 100, height: 40 });
  test("connects facing sides", () => {
    expect(edgePath(box(0), box(300)).startsWith("M 100 20")).toBe(true);
    expect(edgePath(box(300), box(0)).startsWith("M 300 20")).toBe(true);
  });
  test("draws a loop for self references", () => {
    const b = box(0);
    expect(edgePath(b, b)).toContain("C");
  });
});
