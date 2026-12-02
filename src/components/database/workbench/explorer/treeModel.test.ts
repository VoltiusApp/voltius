import { describe, expect, test } from "vitest";
import type { Loadable } from "@/stores/databaseCatalogStore";
import type { DbObject, ObjectKind, ObjectRef, TableDetails } from "@/lib/database/types";
import {
  buildTree,
  FILTER_FOLDER_LIMIT,
  initialExpansion,
  matchRange,
  nodeId,
  parentIndex,
  refFromKey,
  type TreeSource,
} from "./treeModel";

const ready = <T,>(data: T): Loadable<T> => ({ status: "ready", data });
const idle: Loadable<never> = { status: "idle" };

const table = (name: string, extra: Partial<DbObject> = {}): DbObject => ({
  schema: "public", name, kind: "table", editable: true, ...extra,
});

const orders: TableDetails = {
  ref: { schema: "public", name: "orders", kind: "table" },
  columns: [
    { name: "id", type: "integer", nullable: false, defaultValue: null, comment: null,
      collation: null, primaryKeyOrdinal: 1, writable: false, autoIncrement: true },
    { name: "customer_id", type: "integer", nullable: false, defaultValue: null, comment: null,
      collation: null, primaryKeyOrdinal: 0, writable: true, autoIncrement: false },
  ],
  primaryKey: ["id"],
  indexes: [{ name: "orders_pkey", columns: ["id"], unique: true, primary: true }],
  foreignKeys: [{ name: "orders_customer_fk", schema: "public", table: "orders",
    columns: ["customer_id"], refSchema: "public", refTable: "customers", refColumns: ["id"] }],
  referencedBy: [],
  constraints: [],
  triggers: [],
  comment: null,
};

function source(overrides: Partial<TreeSource> = {}): TreeSource {
  const objects: Record<string, Loadable<DbObject[]>> = {
    "public/table": ready([table("customers"), table("orders", { rowEstimate: 12000 })]),
    "public/view": ready([table("order_totals", { kind: "view" })]),
  };
  return {
    schemas: ready([{ name: "public", isDefault: true }, { name: "audit", isDefault: false }]),
    kinds: ["table", "view"] as ObjectKind[],
    objects: (schema, kind) => objects[schema + "/" + kind] ?? idle,
    details: (ref: ObjectRef) => (ref.name === "orders" ? ready(orders) : idle),
    pinned: [],
    recent: [],
    ...overrides,
  };
}

const labels = (rows: { kind: string; label: string }[]) => rows.map((r) => r.kind + ":" + r.label);

describe("buildTree", () => {
  test("shows collapsed schemas until the user expands them", () => {
    const { rows, wanted } = buildTree(source(), { expanded: new Set(), filter: "" });
    expect(labels(rows)).toEqual(["schema:public", "schema:audit"]);
    expect(wanted.objects).toEqual([]);
  });

  test("lists kind folders and objects of an expanded schema and requests their data", () => {
    const expanded = new Set([nodeId.schema("public"), nodeId.folder("public", "table")]);
    const { rows, wanted } = buildTree(source(), { expanded, filter: "" });
    expect(labels(rows)).toEqual([
      "schema:public", "folder:table", "object:customers", "object:orders", "folder:view",
      "schema:audit",
    ]);
    expect(rows[1]).toMatchObject({ expanded: true, count: 2, depth: 1 });
    expect(rows[2]).toMatchObject({ depth: 2, expandable: true });
    expect(wanted.objects).toEqual([{ schema: "public", kind: "table" }]);
  });

  test("shows a loading row for a folder whose objects are not loaded yet", () => {
    const expanded = new Set([nodeId.schema("audit"), nodeId.folder("audit", "table")]);
    const { rows } = buildTree(source(), { expanded, filter: "" });
    expect(rows.find((r) => r.kind === "status")).toMatchObject({ status: "loading", depth: 2 });
  });

  test("offers a retry when loading failed", () => {
    const failing = source({ objects: () => ({ status: "error", error: "denied" }) });
    const expanded = new Set([nodeId.schema("public"), nodeId.folder("public", "table")]);
    const status = buildTree(failing, { expanded, filter: "" }).rows.find((r) => r.kind === "status");
    expect(status).toMatchObject({
      status: "error", error: "denied",
      retry: { kind: "objects", schema: "public", objectKind: "table" },
    });
  });

  test("expands a table into columns, indexes and foreign keys", () => {
    const ref = { schema: "public", name: "orders", kind: "table" as const };
    const expanded = new Set([
      nodeId.schema("public"), nodeId.folder("public", "table"), nodeId.object(ref),
      nodeId.group(ref, "foreign-keys"),
    ]);
    const { rows, wanted } = buildTree(source(), { expanded, filter: "" });
    expect(labels(rows)).toContain("column:customer_id");
    const fkColumn = rows.find((r) => r.kind === "column" && r.label === "customer_id");
    expect(fkColumn).toMatchObject({ foreignKey: true, depth: 3 });
    expect(labels(rows)).toContain("group:indexes");
    expect(labels(rows)).toContain("foreign-key:orders_customer_fk");
    expect(labels(rows)).not.toContain("index:orders_pkey");
    expect(wanted.details).toEqual([expect.objectContaining({ name: "orders" })]);
  });

  test("filter keeps matching loaded objects with forced-open ancestors and highlights", () => {
    const { rows } = buildTree(source(), { expanded: new Set(), filter: "ORD" });
    // The audit schema's lists are still loading, so a loading row closes the list.
    expect(labels(rows)).toEqual(["schema:public", "folder:table", "object:orders", "folder:view",
      "object:order_totals", "status:"]);
    expect(rows[0].expanded).toBe(true);
    expect(rows[2].match).toEqual([0, 3]);
    expect(rows[1]).toMatchObject({ count: 1 });
  });

  test("filter finds objects through loaded column names", () => {
    const { rows } = buildTree(source(), { expanded: new Set(), filter: "customer_id" });
    expect(labels(rows)).toEqual(["schema:public", "folder:table", "object:orders",
      "column:customer_id", "status:"]);
    expect(rows[3].match).toEqual([0, 11]);
  });

  test("filter loads the object lists of every schema, so collapsed schemas are searched too", () => {
    const { wanted, filterLoadsAll } = buildTree(source(), { expanded: new Set(), filter: "ord" });
    expect(filterLoadsAll).toBe(true);
    expect(wanted.objects).toEqual([
      { schema: "public", kind: "table" }, { schema: "public", kind: "view" },
      { schema: "audit", kind: "table" }, { schema: "audit", kind: "view" },
    ]);
  });

  test("filter shows a loading row until every list arrived, then reports no matches", () => {
    const loading = buildTree(source(), { expanded: new Set(), filter: "zzz" }).rows;
    expect(loading).toEqual([expect.objectContaining({ kind: "status", status: "loading", depth: 0 })]);
    const loaded = source({ objects: (schema, kind) => (schema === "public" && kind === "table" ? ready([table("orders")]) : ready([])) });
    const none = buildTree(loaded, { expanded: new Set(), filter: "zzz" }).rows;
    expect(none).toEqual([expect.objectContaining({ kind: "status", status: "empty", depth: 0 })]);
  });

  test("filter shows a list that failed to load with its retry instead of reporting no match", () => {
    const failing = source({ objects: (schema, kind) => (schema === "audit" && kind === "table" ? { status: "error", error: "denied" } : ready([])) });
    const { rows } = buildTree(failing, { expanded: new Set(), filter: "zzz" });
    expect(labels(rows)).toEqual(["schema:audit", "folder:table", "status:"]);
    expect(rows[2]).toMatchObject({ status: "error", retry: { kind: "objects", schema: "audit", objectKind: "table" } });
  });

  test("filter over very many folders only searches lists that are already loaded", () => {
    // The fixture offers two object kinds per schema.
    const count = Math.floor(FILTER_FOLDER_LIMIT / 2) + 1;
    const schemas = Array.from({ length: count }, (_, i) => ({ name: "s" + i, isDefault: i === 0 }));
    const { rows, wanted, filterLoadsAll } = buildTree(source({ schemas: ready(schemas) }), { expanded: new Set(), filter: "ord" });
    expect(filterLoadsAll).toBe(false);
    expect(wanted.objects).toEqual([]);
    expect(rows).toEqual([expect.objectContaining({ kind: "status", status: "empty" })]);
  });

  test("a schema whose name matches renders unfiltered", () => {
    const { rows } = buildTree(source(), { expanded: new Set(), filter: "aud" });
    expect(labels(rows)).toEqual(["schema:audit"]);
    expect(rows[0].match).toEqual([0, 3]);
  });

  test("pinned and recent sections list their objects and follow the filter", () => {
    const pinned = [{ schema: "public", name: "orders", kind: "table" as const }];
    const recent = [{ schema: "public", name: "customers", kind: "table" as const }];
    const expanded = new Set([nodeId.section("pinned"), nodeId.section("recent")]);
    const all = buildTree(source({ pinned, recent }), { expanded, filter: "" }).rows;
    expect(labels(all).slice(0, 4)).toEqual([
      "section:pinned", "shortcut:orders", "section:recent", "shortcut:customers",
    ]);
    const filtered = buildTree(source({ pinned, recent }), { expanded: new Set(), filter: "cust" }).rows;
    expect(labels(filtered).slice(0, 2)).toEqual(["section:recent", "shortcut:customers"]);
  });

  test("reports the schema list state", () => {
    const loading = buildTree(source({ schemas: { status: "loading" } }), { expanded: new Set(), filter: "" });
    expect(loading.rows).toEqual([expect.objectContaining({ kind: "status", status: "loading" })]);
    const empty = buildTree(source({ schemas: ready([]) }), { expanded: new Set(), filter: "" });
    expect(empty.rows).toEqual([expect.objectContaining({ kind: "status", status: "empty" })]);
  });
});

describe("helpers", () => {
  test("matchRange distinguishes no filter from no match and ignores accents", () => {
    expect(matchRange("orders", "")).toBeUndefined();
    expect(matchRange("orders", "x")).toBeNull();
    expect(matchRange("Bestellübersicht", "uber")).toEqual([7, 11]);
  });

  test("refFromKey parses objectKey strings and rejects garbage", () => {
    expect(refFromKey(JSON.stringify(["public", "orders", "table"]))).toEqual({
      schema: "public", name: "orders", kind: "table",
    });
    expect(refFromKey("nope")).toBeNull();
    expect(refFromKey("[1,2,3]")).toBeNull();
  });

  test("initialExpansion opens the only schema and its tables", () => {
    expect(initialExpansion([{ name: "dbo", isDefault: true }])).toEqual([
      nodeId.section("pinned"), nodeId.section("recent"), nodeId.schema("dbo"),
      nodeId.folder("dbo", "table"),
    ]);
  });

  test("initialExpansion keeps the default schema's tables closed when other schemas exist", () => {
    // A large public schema would otherwise push every other schema out of view.
    expect(initialExpansion([{ name: "public", isDefault: true }, { name: "shop", isDefault: false }])).toEqual([
      nodeId.section("pinned"), nodeId.section("recent"), nodeId.schema("public"),
    ]);
  });

  test("parentIndex walks to the closest shallower row", () => {
    const rows = [{ depth: 0 }, { depth: 1 }, { depth: 2 }, { depth: 2 }, { depth: 1 }];
    expect(parentIndex(rows, 3)).toBe(1);
    expect(parentIndex(rows, 4)).toBe(0);
    expect(parentIndex(rows, 0)).toBe(-1);
  });
});
