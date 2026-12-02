import { describe, expect, it } from "vitest";
import { buildCatalog, completeSql, completionTarget, tableRefs, type Catalog } from "./sqlCompletion";

const catalog: Catalog = buildCatalog(
  {
    "public.orders": ["id", "customer_id", "total"],
    "public.customers": ["id", "name", "Email"],
    "sales.orders": ["order_no", "region"],
    "audit.log": ["id", "message"],
  },
  ["public", "sales", "audit"],
  "public",
);

function labels(sql: string, explicit = false, engine: "postgresql" | "mysql" | "sqlserver" = "postgresql") {
  const result = completeSql({ engine, statement: sql, offset: sql.length, catalog, functions: ["COUNT"], explicit });
  return result?.options.map((o) => o.label) ?? null;
}

describe("tableRefs", () => {
  it("returns tables with aliases from FROM and JOIN", () => {
    expect(tableRefs("postgresql", "SELECT * FROM orders o JOIN public.customers AS c ON c.id = o.customer_id")).toEqual([
      { schema: null, name: "orders", alias: "o" },
      { schema: "public", name: "customers", alias: "c" },
    ]);
  });

  it("reads comma separated FROM lists and ignores keywords as aliases", () => {
    expect(tableRefs("postgresql", "SELECT 1 FROM orders o, customers WHERE true")).toEqual([
      { schema: null, name: "orders", alias: "o" },
      { schema: null, name: "customers", alias: null },
    ]);
  });

  it("handles UPDATE and quoted identifiers", () => {
    expect(tableRefs("sqlserver", "UPDATE [dbo].[My Table] SET x = 1")).toEqual([
      { schema: "dbo", name: "My Table", alias: null },
    ]);
  });

  it("skips comments and strings", () => {
    expect(tableRefs("mysql", "SELECT 'FROM fake' -- FROM nope\nFROM orders # FROM hidden\n")).toEqual([
      { schema: null, name: "orders", alias: null },
    ]);
  });
});

describe("completionTarget", () => {
  it("splits qualifier chain and prefix", () => {
    expect(completionTarget("SELECT o.to")).toEqual({ qualifier: ["o"], prefix: "to" });
    expect(completionTarget('SELECT "sales".orders.')).toEqual({ qualifier: ["sales", "orders"], prefix: "" });
    expect(completionTarget("SELECT to")).toEqual({ qualifier: [], prefix: "to" });
  });
});

describe("completeSql", () => {
  it("completes columns through a table alias", () => {
    const sql = "SELECT o.";
    const result = completeSql({
      engine: "postgresql",
      statement: sql + " FROM orders o",
      offset: sql.length,
      catalog,
    });
    expect(result?.options.map((o) => o.label)).toEqual(["id", "customer_id", "total"]);
    expect(result?.from).toBe(sql.length);
  });

  it("resolves aliases of schema-qualified tables", () => {
    const sql = "SELECT s.";
    const result = completeSql({ engine: "postgresql", statement: sql + " FROM sales.orders s", offset: sql.length, catalog });
    expect(result?.options.map((o) => o.label)).toEqual(["order_no", "region"]);
  });

  it("completes columns of an unaliased table name and tables of a schema", () => {
    const sql = "SELECT customers.";
    const result = completeSql({ engine: "postgresql", statement: sql + " FROM customers", offset: sql.length, catalog });
    expect(result?.options.map((o) => o.label)).toEqual(["id", "name", "Email"]);
    expect(labels("SELECT * FROM audit.")).toEqual(["log"]);
  });

  it("quotes identifiers that need it", () => {
    const sql = "SELECT c.";
    const result = completeSql({ engine: "postgresql", statement: sql + " FROM customers c", offset: sql.length, catalog });
    expect(result?.options.find((o) => o.label === "Email")?.apply).toBe('"Email"');
  });

  it("prefers tables after FROM and columns of referenced tables elsewhere", () => {
    const afterFrom = completeSql({ engine: "postgresql", statement: "SELECT * FROM cu", offset: 16, catalog });
    expect(afterFrom?.options.filter((o) => o.kind === "column")).toEqual([]);
    const tables = afterFrom?.options.filter((o) => o.kind === "table").map((o) => o.label);
    expect(tables).toContain("customers");
    const sales = afterFrom?.options.find((o) => o.kind === "table" && o.detail === "sales");
    expect(sales?.apply).toBe("sales.orders");

    const sql = "SELECT to";
    const inSelect = completeSql({ engine: "postgresql", statement: sql + " FROM orders", offset: sql.length, catalog });
    const column = inSelect?.options.find((o) => o.label === "total");
    expect(column?.kind).toBe("column");
    expect(inSelect?.options.some((o) => o.kind === "function" && o.label === "COUNT")).toBe(false);
  });

  it("returns null without a prefix unless explicitly requested", () => {
    expect(labels("SELECT ")).toBeNull();
    expect(labels("SELECT ", true)).toContain("orders");
  });

  it("offers functions outside table positions", () => {
    const result = completeSql({
      engine: "postgresql",
      statement: "SELECT CO",
      offset: 9,
      catalog,
      functions: ["COUNT"],
    });
    expect(result?.options.some((o) => o.kind === "function" && o.label === "COUNT")).toBe(true);
  });
});
