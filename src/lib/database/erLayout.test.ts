import * as dagre from "@dagrejs/dagre";
import { describe, expect, it } from "vitest";
import type { DbColumnDetail, DbConstraintDetail, DbSchemaSnapshot, DbSnapshotObject } from "@/services/database";
import { ER_GEOMETRY, defaultSelection, edgePath, erId, layoutEr, type ErLayout, type ErOptions } from "./erLayout";

const column = (name: string, over: Partial<DbColumnDetail> = {}): DbColumnDetail =>
  ({ name, type_name: "integer", nullable: false, default: null, primary_key: false, extra: null, comment: null, ...over });
const pk = (name: string) => column(name, { primary_key: true });

const foreignKey = (
  columns: string[], table: string, targetColumns: string[], schema = "public",
): DbConstraintDetail => ({
  name: `${columns.join("_")}_fkey`,
  kind: "foreign_key",
  columns,
  definition: "",
  references: { schema, table, columns: targetColumns, on_delete: "CASCADE", on_update: null },
});

const table = (
  name: string, columns: DbColumnDetail[], constraints: DbConstraintDetail[] = [], over: { schema?: string; view?: boolean } = {},
): DbSnapshotObject => ({
  table: { schema: over.schema ?? "public", table: name, qualify: false },
  view: over.view ?? false,
  details: { columns, indexes: [], constraints, comment: null, ddl: "" },
});

const snapshot = (objects: DbSnapshotObject[], engine: DbSchemaSnapshot["engine"] = "postgres"): DbSchemaSnapshot =>
  ({ engine, schema: objects[0]?.table.schema ?? "public", objects, types: [] });

const id = (name: string, schema = "public") => erId(schema, name);
const everything = (s: DbSchemaSnapshot) => new Set(s.objects.map((object) => erId(object.table.schema, object.table.table)));
const layout = (s: DbSchemaSnapshot, over: Partial<ErOptions> = {}) =>
  layoutEr(dagre, s, { selected: everything(s), keysOnly: false, ...over });
const node = (l: ErLayout, name: string, schema = "public") => {
  const found = l.nodes.find((n) => n.id === id(name, schema));
  if (!found) throw new Error(`no node ${name}`);
  return found;
};
const points = (path: string) => (path.match(/-?\d+(\.\d+)?/g) ?? []).map(Number);

const customers = table("customers", [pk("id"), column("name", { type_name: "text", nullable: true })]);
const orders = table(
  "orders",
  [pk("id"), column("customer_id"), column("note", { type_name: "text", nullable: true })],
  [foreignKey(["customer_id"], "customers", ["id"])],
);
const shop = snapshot([customers, orders]);

describe("layoutEr", () => {
  it("deterministic", () => {
    const tags = table("tags", [pk("id")]);
    const first = layout(snapshot([customers, orders, tags]));
    expect(layout(snapshot([customers, orders, tags]))).toEqual(first);
    expect(layout(snapshot([tags, orders, customers]))).toEqual(first);
  });

  it("views are left out", () => {
    const totals = table("totals", [column("total")], [], { view: true });
    const l = layout(snapshot([customers, orders, totals]));
    expect(l.nodes.map((n) => n.table)).toEqual(["customers", "orders"]);
  });

  it("stub for a target outside the snapshot", () => {
    const billed = table("orders", [pk("id"), column("invoice_id")], [foreignKey(["invoice_id"], "invoices", ["id"], "billing")]);
    const l = layout(snapshot([billed]));
    const stub = node(l, "invoices", "billing");
    expect(stub).toMatchObject({ stub: true, columns: [], more: 0, schema: "billing", table: "invoices" });
    expect(node(l, "orders").stub).toBe(false);
    expect(l.edges).toEqual([expect.objectContaining({ from: id("orders"), to: id("invoices", "billing"), fromRows: [1], toRows: [] })]);
  });

  it("leaves out a key to a table that is not selected", () => {
    const l = layout(shop, { selected: new Set([id("orders")]) });
    expect(l.nodes.map((n) => n.table)).toEqual(["orders"]);
    expect(l.edges).toEqual([]);
  });

  it("reports the key's name, rules and whether it is optional", () => {
    const l = layout(shop);
    expect(l.edges).toEqual([{
      id: expect.any(String), from: id("orders"), to: id("customers"), fromRows: [1], toRows: [0],
      name: "customer_id_fkey", onDelete: "CASCADE", onUpdate: null, optional: false,
    }]);
  });

  it("self reference gives one edge from == to", () => {
    const employees = table(
      "employees",
      [pk("id"), column("manager_id", { nullable: true })],
      [foreignKey(["manager_id"], "employees", ["id"])],
    );
    const l = layout(snapshot([employees]));
    expect(l.edges).toHaveLength(1);
    const [edge] = l.edges;
    expect(edge.from).toBe(edge.to);
    expect(edge.optional).toBe(true);

    const box = node(l, "employees");
    const [x1, y1, , , , , x2, y2] = points(edgePath(l, edge));
    expect(x1).toBe(box.x + box.width);
    expect(x2).toBe(box.x + box.width);
    expect(y1).toBe(box.y + ER_GEOMETRY.header + ER_GEOMETRY.row * 1.5);
    expect(y2).toBe(box.y + ER_GEOMETRY.header + ER_GEOMETRY.row * 0.5);
  });

  it("a self-reference loop fits the margin and the gap to the next box", () => {
    const employees = table(
      "employees",
      [pk("id"), column("manager_id", { nullable: true })],
      [foreignKey(["manager_id"], "employees", ["id"])],
    );
    const zones = table("zones", [pk("id")]);
    const l = layout(snapshot([employees, zones]));
    const xs = points(edgePath(l, l.edges[0])).filter((_, i) => i % 2 === 0);
    expect(node(l, "zones").y).toBe(node(l, "employees").y);
    expect(Math.max(...xs)).toBeLessThan(node(l, "zones").x);

    const alone = layout(snapshot([employees]));
    const loneXs = points(edgePath(alone, alone.edges[0])).filter((_, i) => i % 2 === 0);
    expect(Math.max(...loneXs)).toBeLessThanOrEqual(alone.width);
  });

  it("edgePath runs from the key row to the referenced row", () => {
    const l = layout(shop);
    const from = node(l, "orders");
    const to = node(l, "customers");
    expect(from.x + from.width).toBeLessThan(to.x);
    const [x1, y1, , , , , x2, y2] = points(edgePath(l, l.edges[0]));
    expect([x1, y1]).toEqual([from.x + from.width, from.y + ER_GEOMETRY.header + ER_GEOMETRY.row * 1.5]);
    expect([x2, y2]).toEqual([to.x, to.y + ER_GEOMETRY.header + ER_GEOMETRY.row * 0.5]);
  });

  it("edgePath leaves the left side when the target is to the left", () => {
    const l = layout(shop);
    const to = node(l, "customers");
    const moved = { ...l, nodes: l.nodes.map((n) => (n.id === id("orders") ? { ...n, x: to.x + to.width + 100 } : n)) };
    const from = node(moved, "orders");
    const [x1, , c1, , c2, , x2] = points(edgePath(moved, moved.edges[0]));
    expect(x1).toBe(from.x);
    expect(x2).toBe(to.x + to.width);
    expect(c1).toBeLessThan(x1);
    expect(c2).toBeGreaterThan(x2);
  });

  it("unconnected tables go in a grid below the connected ones", () => {
    const loose = ["notes", "tags", "zones"].map((name) => table(name, [pk("id")]));
    const l = layout(snapshot([customers, orders, ...loose]));
    const connected = [node(l, "customers"), node(l, "orders")];
    const bottom = Math.max(...connected.map((n) => n.y + n.height));
    const grid = ["notes", "tags", "zones"].map((name) => node(l, name));
    for (const n of grid) expect(n.y).toBeGreaterThan(bottom);
    expect(grid[0].y).toBe(grid[1].y);
    expect(grid[1].x).toBeGreaterThan(grid[0].x);
    expect(grid[2].y).toBeGreaterThan(grid[0].y);
    expect(l.height).toBeGreaterThanOrEqual(grid[2].y + grid[2].height);
  });

  it("puts tables at the top when none are connected", () => {
    const l = layout(snapshot([table("tags", [pk("id")])]));
    expect(node(l, "tags")).toMatchObject({ x: ER_GEOMETRY.margin, y: ER_GEOMETRY.margin });
  });

  it("keysOnly keeps PK and FK columns only", () => {
    const l = layout(shop, { keysOnly: true });
    expect(node(l, "orders").columns.map((c) => c.name)).toEqual(["id", "customer_id"]);
    expect(node(l, "customers").columns.map((c) => c.name)).toEqual(["id"]);
    expect(node(l, "orders").columns[1]).toEqual({ name: "customer_id", type: "integer", pk: false, fk: true, nullable: false });
  });

  it("more counts columns beyond maxRows", () => {
    const wide = table("wide", Array.from({ length: ER_GEOMETRY.maxRows + 5 }, (_, i) => column(`c${i}`)));
    const box = node(layout(snapshot([wide])), "wide");
    expect(box.columns).toHaveLength(ER_GEOMETRY.maxRows);
    expect(box.more).toBe(5);
    expect(box.height).toBe(ER_GEOMETRY.header + (ER_GEOMETRY.maxRows + 1) * ER_GEOMETRY.row);
    expect(box.width).toBeGreaterThanOrEqual(ER_GEOMETRY.minWidth);
    expect(box.width).toBeLessThanOrEqual(ER_GEOMETRY.maxWidth);
  });

  it("composite key rows pair in order", () => {
    const lines = table("line_items", [column("note"), pk("line"), pk("order_id")]);
    const shipments = table(
      "shipments",
      [column("order_id"), pk("id"), column("line")],
      [foreignKey(["order_id", "line"], "line_items", ["order_id", "line"])],
    );
    const [edge] = layout(snapshot([lines, shipments])).edges;
    expect(edge.fromRows).toEqual([0, 2]);
    expect(edge.toRows).toEqual([2, 1]);
  });

  it("a key column past maxRows anchors on the +n more row", () => {
    const filler = Array.from({ length: ER_GEOMETRY.maxRows + 4 }, (_, i) => column(`c${i}`));
    const wide = table("wide", [...filler, column("customer_id")], [foreignKey(["customer_id"], "customers", ["id"])]);
    const l = layout(snapshot([customers, wide]));
    const [edge] = l.edges;
    expect(edge.fromRows).toEqual([ER_GEOMETRY.maxRows]);
    expect(edge.toRows).toEqual([0]);
    const box = node(l, "wide");
    const [, y1] = points(edgePath(l, edge));
    expect(y1).toBe(box.y + ER_GEOMETRY.header + ER_GEOMETRY.maxRows * ER_GEOMETRY.row + ER_GEOMETRY.row / 2);
  });

  it("implicit SQLite target anchors toRows: []", () => {
    const parent = table("parent", [pk("id")], [], { schema: "main" });
    const child = table("child", [pk("id"), column("parent_id")], [foreignKey(["parent_id"], "parent", [], "main")], { schema: "main" });
    const l = layout(snapshot([parent, child], "sqlite"));
    const [edge] = l.edges;
    expect(edge.toRows).toEqual([]);
    const target = node(l, "parent", "main");
    const [, , , , , , , y2] = points(edgePath(l, edge));
    expect(y2).toBe(target.y + ER_GEOMETRY.header / 2);
  });
});

describe("defaultSelection", () => {
  it("selects every table of a small schema", () => {
    const tables = Array.from({ length: 10 }, (_, i) => table(`t${i}`, [pk("id")]));
    const { selected, hidden } = defaultSelection(snapshot(tables));
    expect(selected).toEqual(new Set(tables.map((t) => id(t.table.table))));
    expect(hidden).toBe(0);
  });

  it("selects only tables with relations in a large schema", () => {
    const name = (i: number) => `t${String(i).padStart(3, "0")}`;
    const tables = Array.from({ length: 200 }, (_, i) =>
      table(name(i), [pk("id"), column("ref")], i < 20 ? [foreignKey(["ref"], name(i + 20), ["id"])] : []));
    const { selected, hidden } = defaultSelection(snapshot(tables));
    expect(selected).toEqual(new Set(Array.from({ length: 40 }, (_, i) => id(name(i)))));
    expect(hidden).toBe(160);
  });

  it("with focus selects the table and its direct neighbours", () => {
    const shipments = table("shipments", [pk("id"), column("order_id")], [foreignKey(["order_id"], "orders", ["id"])]);
    const tags = table("tags", [pk("id")]);
    const totals = table("totals", [column("total")], [], { view: true });
    const { selected, hidden } = defaultSelection(snapshot([customers, orders, shipments, tags, totals]), { schema: "public", table: "orders" });
    expect(selected).toEqual(new Set([id("orders"), id("customers"), id("shipments")]));
    expect(hidden).toBe(1);
  });
});
