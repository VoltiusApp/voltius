// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import type { TFunction } from "i18next";
import type { DbSchemaState, DbSessionState } from "@/stores/databaseStore";
import type { DbHostObjects } from "@/stores/databaseWorkbenchStore";
import { tableObjectKey } from "@/lib/database/schemaObjects";
import { dbSession, loaded, loadedSchemas, schemaNode, tableNode } from "@/lib/database/schemaTestFixtures";
import type { Snippet } from "@/types";
import { DATABASE_ITEM_LIMIT, databaseOmniItems, type DatabaseOmniInput, type DatabaseOmniItem } from "./omniDatabase";

const shop = loadedSchemas([schemaNode({
  tables: [tableNode("customers"), tableNode("order_lines"), tableNode("orders")],
  routines: [{ name: "order_total", kind: "function", arguments: "id bigint", returns: "numeric" }],
})]);
const key = (table: string, database: string | null = null) => tableObjectKey({ schema: "public", table }, "table", database);
const pending: DbSchemaState = { tree: null, loading: true, error: null };
const failed: DbSchemaState = { tree: null, loading: false, error: new Error("denied") };
const archive = loaded({ schemas: [schemaNode({ tables: [tableNode("orders_archive")] })] });

const NONE: DbHostObjects = { pinned: [], recent: [] };
const input = (over: Partial<DatabaseOmniInput> = {}): DatabaseOmniInput => ({ query: "ord", objects: NONE, snippets: [], ...over });
const query = (id: string, name: string, connection_id?: string): Snippet =>
  ({ id, name, steps: [{ kind: "script", content: "SELECT 1" }], database: connection_id ? { connection_id } : {}, tags: [] }) as unknown as Snippet;

const t = ((k: string) => k) as unknown as TFunction;
const itemsOf = (session: DbSessionState, given: DatabaseOmniInput) => databaseOmniItems(session, given, t);
const names = (items: DatabaseOmniItem[]) => items.map((i) => (i.kind === "db-object" ? i.saved.object.node.name : i.kind));
const searchMore = (items: DatabaseOmniItem[]) => items.find((i) => i.kind === "db-search-more");

describe("databaseOmniItems", () => {
  it("lists the matching objects best first, with where they sit and whether they are pinned", () => {
    const items = itemsOf(dbSession({ schemas: shop }), input({ objects: { pinned: [key("orders")], recent: [] } }));
    expect(names(items).slice(0, 3)).toEqual(["orders", "order_lines", "order_total"]);
    expect(items[0]).toMatchObject({ kind: "db-object", detail: "shop · public", mark: "pinned", saved: { state: "found", key: key("orders") } });
    expect(items[2]).toMatchObject({ detail: "shop · public · numeric", mark: null });
  });

  it("lists the pinned objects then the recent ones for an empty query, each once and at most eight", () => {
    const s = dbSession({ schemas: shop });
    const items = itemsOf(s, input({ query: " ", objects: { pinned: [key("customers")], recent: [key("orders"), key("customers")] } }));
    expect(items.map((i) => i.kind === "db-object" && [i.saved.object.node.name, i.mark])).toEqual([["customers", "pinned"], ["orders", "recent"]]);
    const many = Array.from({ length: 12 }, (_, n) => key(`t${n}`));
    expect(itemsOf(s, input({ query: "", objects: { pinned: [], recent: many } }))).toHaveLength(DATABASE_ITEM_LIMIT);
  });

  it("lists this host's saved queries and the global ones that match, after the objects", () => {
    const snippets = [query("q1", "Order totals", "c1"), query("q2", "Order backlog", "c2"), query("q3", "Order audit"), query("q4", "Users", "c1")];
    const items = itemsOf(dbSession({ schemas: shop }), input({ snippets }));
    expect(items.flatMap((i) => (i.kind === "db-query" ? [i.query.id] : []))).toEqual(["q3", "q1"]);
    expect(names(items).indexOf("db-query")).toBeGreaterThan(names(items).indexOf("order_total"));
  });

  it("offers to search the databases nothing can reach yet, only for a query and only when the host lists databases", () => {
    const s = dbSession({ schemas: shop });
    expect(searchMore(itemsOf(s, input()))).toEqual({ kind: "db-search-more", databases: ["billing", "crm"], progress: null, failed: 0 });
    expect(searchMore(itemsOf(s, input({ query: "" })))).toBeUndefined();
    expect(searchMore(itemsOf(dbSession({ schemas: shop, objectNames: { billing: archive, crm: archive } }), input()))).toBeUndefined();
    expect(searchMore(itemsOf(dbSession({ databases: null }), input()))).toBeUndefined();
    expect(searchMore(itemsOf(dbSession({ engine: "sqlite", databases: null }), input()))).toBeUndefined();
  });

  it("shows where a search is while it runs, counts the databases that failed, and lists what arrived", () => {
    const at = (objectNames: Record<string, DbSchemaState>) =>
      itemsOf(dbSession({ schemas: shop, objectNames, nameSearch: ["billing", "crm"] }), input());
    expect(searchMore(at({ billing: pending }))).toMatchObject({ databases: ["crm"], progress: { searching: 1, count: 2 }, failed: 0 });
    expect(searchMore(at({ billing: failed, crm: pending }))).toMatchObject({ databases: ["billing"], progress: { searching: 2, count: 2 }, failed: 1 });
    const done = at({ billing: failed, crm: archive });
    expect(searchMore(done)).toEqual({ kind: "db-search-more", databases: ["billing"], progress: null, failed: 1 });
    expect(done.find((i) => i.kind === "db-object" && i.saved.object.node.name === "orders_archive")).toMatchObject({ detail: "crm · public" });
  });
});
