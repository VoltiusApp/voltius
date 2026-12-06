// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import type { DbSchemaTree } from "@/services/database";
import type { DbSchemaState } from "@/stores/databaseStore";
import { moreDatabases, searchObjects, unsearchedDatabases } from "./objectSearch";
import { dbSession as session, loaded, schemaNode, tableNode } from "./schemaTestFixtures";

const tree = (...tables: string[]): DbSchemaTree => ({ schemas: [schemaNode({ tables: tables.map((name) => tableNode(name)) })] });

const shop = loaded({
  schemas: [schemaNode({
    tables: [tableNode("customer_orders"), tableNode("order_lines"), tableNode("orders"), tableNode("products")],
    routines: [{ name: "order_total", kind: "function", arguments: "id bigint", returns: "numeric" }],
  })],
});

describe("searchObjects", () => {
  it("ranks exact, prefix, word start, then substring; tables before other kinds, then shorter names", () => {
    const s = session({ schemas: { "": shop } });
    expect(searchObjects(s, "ord").map((m) => m.object.node.name)).toEqual(["orders", "order_lines", "order_total", "customer_orders"]);
    expect(searchObjects(s, "ORDERS").map((m) => m.object.node.name)).toEqual(["orders", "customer_orders"]);
    expect(searchObjects(s, "rder").map((m) => m.object.node.name)).toEqual(["orders", "order_lines", "customer_orders", "order_total"]);
    expect(searchObjects(session({ schemas: { "": loaded(tree("CustomerOrders", "reorders")) } }), "ord").map((m) => m.object.node.name))
      .toEqual(["CustomerOrders", "reorders"]);
  });

  it("returns nothing for an empty query and stops at the limit", () => {
    const s = session({ schemas: { "": shop } });
    expect(searchObjects(s, "  ")).toEqual([]);
    expect(searchObjects(s, "o", 2)).toHaveLength(2);
  });

  it("keys each match by its database, the host's own as null", () => {
    const s = session({ schemas: { "": shop }, objectNames: { billing: loaded(tree("orders")) } });
    const orders = searchObjects(s, "orders").filter((m) => m.object.node.name === "orders");
    expect(orders.map((m) => [m.database, m.databaseName])).toEqual([[null, "shop"], ["billing", "billing"]]);
    expect(orders[1].key).toEqual({ database: "billing", schema: "public", kind: "table", name: "orders", arguments: null, table: null });
  });

  it("searches names-only trees once, the loaded schema winning over them", () => {
    const s = session({
      schemas: { billing: loaded(tree("invoices")) },
      objectNames: { billing: loaded(tree("invoices_stale")), crm: loaded(tree("invoice_contacts")) },
    });
    expect(searchObjects(s, "invoice").map((m) => [m.database, m.object.node.name])).toEqual([
      ["billing", "invoices"], ["crm", "invoice_contacts"],
    ]);
  });
});

describe("unsearchedDatabases", () => {
  it("lists the databases with neither a schema nor names loaded", () => {
    const s = session({ schemas: { "": shop }, objectNames: { crm: loaded(tree("contacts")), billing: { tree: null, loading: false, error: new Error("x") } } });
    expect(unsearchedDatabases(s)).toEqual(["billing"]);
  });

  it("leaves out the databases whose names or schema are loading", () => {
    const pending = { tree: null, loading: true, error: null };
    const s = session({ schemas: { "": shop, crm: pending }, objectNames: { billing: pending } });
    expect(unsearchedDatabases(s)).toEqual([]);
  });

  it("is nothing when the host lists no databases", () => {
    expect(unsearchedDatabases(session({ databases: null }))).toEqual([]);
    expect(unsearchedDatabases(session({ engine: "sqlite", databases: { default: "main", names: ["main", "aux"], complete: true } }))).toEqual([]);
    expect(unsearchedDatabases(session({ databases: { default: "shop", names: ["shop", "billing"], complete: false } }))).toEqual([]);
  });
});

describe("moreDatabases", () => {
  const pending = { tree: null, loading: true, error: null };
  const failed = { tree: null, loading: false, error: new Error("denied") };

  it("offers the databases a search could still reach", () => {
    expect(moreDatabases(session({ schemas: { "": shop } }))).toEqual({ databases: ["billing", "crm"], progress: null, failed: 0 });
    expect(moreDatabases(session({ schemas: { "": shop }, objectNames: { billing: loaded(tree()), crm: loaded(tree()) } }))).toBeNull();
  });

  it("is null when the host lists no databases, its own schema unloaded or not", () => {
    expect(moreDatabases(session({ databases: null }))).toBeNull();
    expect(moreDatabases(session({ engine: "sqlite", databases: null, nameSearch: [null], objectNames: { "": pending } }))).toBeNull();
  });

  it("follows the search under way, then counts the databases it couldn't search", () => {
    const at = (objectNames: Record<string, DbSchemaState>) => moreDatabases(session({ schemas: { "": shop }, objectNames, nameSearch: ["billing", "crm"] }));
    expect(at({ billing: pending })).toEqual({ databases: ["crm"], progress: { searching: 1, count: 2 }, failed: 0 });
    expect(at({ billing: failed, crm: pending })).toEqual({ databases: ["billing"], progress: { searching: 2, count: 2 }, failed: 1 });
    expect(at({ billing: failed, crm: loaded(tree("contacts")) })).toEqual({ databases: ["billing"], progress: null, failed: 1 });
  });
});
