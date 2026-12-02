import { describe, expect, it } from "vitest";
import type { ErEdge, ErNode } from "@/lib/database/schemaDiff";
import type { ColumnInfo, TableDetails } from "@/lib/database/types";
import {
  centerOn, clampZoom, columnAnchorY, columnRows, edgePath, findNode, fitView, HEADER_H, MAX_ZOOM, MIN_ZOOM,
  neighbourhood, panBy, standaloneSvg, zoomAt,
} from "./erView";

const column = (name: string): ColumnInfo => ({
  name, type: "int", nullable: true, defaultValue: null, comment: null, collation: null,
  primaryKeyOrdinal: 0, writable: true, autoIncrement: false,
});

function node(id: string, x: number, columns: string[], height = HEADER_H + columns.length * 20): ErNode {
  const table: TableDetails = {
    ref: { schema: "public", name: id, kind: "table" }, columns: columns.map(column), primaryKey: [],
    indexes: [], foreignKeys: [], referencedBy: [], constraints: [], triggers: [], comment: null,
  };
  return { id, table, x, y: 0, width: 200, height };
}

const fk = (from: string, to: string, columns: string[], refColumns: string[]): ErEdge => ({
  id: `${from}->${to}`, from, to,
  foreignKey: { name: "fk", schema: "public", table: from, columns, refSchema: "public", refTable: to, refColumns },
});

describe("zoom and pan", () => {
  it("keeps the point under the cursor fixed while zooming", () => {
    const view = { x: 10, y: 20, k: 1 };
    const next = zoomAt(view, 2, { x: 110, y: 120 });
    expect(next.k).toBe(2);
    // The content point under the cursor was (100, 100); it must stay at (110, 120).
    expect(next.x + 100 * next.k).toBe(110);
    expect(next.y + 100 * next.k).toBe(120);
  });

  it("clamps the zoom range", () => {
    expect(clampZoom(100)).toBe(MAX_ZOOM);
    expect(clampZoom(0)).toBe(MIN_ZOOM);
    expect(zoomAt({ x: 0, y: 0, k: MAX_ZOOM }, 2, { x: 0, y: 0 }).k).toBe(MAX_ZOOM);
  });

  it("pans by screen deltas", () => {
    expect(panBy({ x: 1, y: 2, k: 3 }, 10, -5)).toEqual({ x: 11, y: -3, k: 3 });
  });

  it("fits content without enlarging and centers it", () => {
    const small = fitView({ width: 100, height: 50 }, { width: 800, height: 600 });
    expect(small).toEqual({ k: 1, x: 350, y: 275 });
    const large = fitView({ width: 2000, height: 1000 }, { width: 1064, height: 600 }, 32);
    expect(large.k).toBeCloseTo(0.5);
    expect(large.x).toBeCloseTo((1064 - 1000) / 2);
    expect(fitView({ width: 0, height: 0 }, { width: 100, height: 100 }).k).toBe(1);
  });

  it("centers a node", () => {
    const view = centerOn({ x: 100, y: 100, width: 200, height: 100 }, { width: 800, height: 600 }, 1);
    expect(view).toEqual({ k: 1, x: 200, y: 150 });
  });
});

describe("column geometry", () => {
  it("fits rows into the node and anchors columns", () => {
    const n = node("orders", 0, ["id", "customer_id", "total"]);
    expect(columnRows(n)).toEqual({ rowHeight: 20, visible: 3 });
    expect(columnAnchorY(n, "customer_id")).toBe(HEADER_H + 30);
    expect(columnAnchorY(n, "missing")).toBe(HEADER_H / 2);
  });

  it("hides columns that do not fit and anchors them on the header", () => {
    const n = node("wide", 0, ["a", "b", "c", "d"], HEADER_H + 2 * 14);
    expect(columnRows(n).visible).toBe(2);
    expect(columnAnchorY(n, "d")).toBe(HEADER_H / 2);
  });
});

describe("edges", () => {
  it("connects facing sides", () => {
    const referenced = node("customers", 0, ["id"]);
    const dependent = node("orders", 400, ["id", "customer_id"]);
    const path = edgePath(dependent, referenced, fk("orders", "customers", ["customer_id"], ["id"]));
    expect(path.startsWith(`M 400 ${HEADER_H + 30} `)).toBe(true);
    expect(path.endsWith(`200 ${HEADER_H + 10}`)).toBe(true);
  });

  it("loops self references on the right", () => {
    const n = node("employees", 0, ["id", "manager_id"]);
    expect(edgePath(n, n, fk("employees", "employees", ["manager_id"], ["id"]))).toMatch(/^M 200 /);
  });

  it("collects the hover neighbourhood", () => {
    const edges = [fk("orders", "customers", ["c"], ["id"]), fk("items", "orders", ["o"], ["id"]), fk("x", "y", ["a"], ["b"])];
    const near = neighbourhood(edges, "orders");
    expect([...near.nodes].sort()).toEqual(["customers", "items", "orders"]);
    expect(near.edges.size).toBe(2);
    expect(neighbourhood(edges, null).nodes.size).toBe(0);
  });
});

describe("find and export", () => {
  it("prefers exact matches", () => {
    const nodes = [node("order_items", 0, []), node("orders", 0, [])];
    expect(findNode(nodes, "ORDERS")?.id).toBe("orders");
    expect(findNode(nodes, "item")?.id).toBe("order_items");
    expect(findNode(nodes, " ")).toBeNull();
  });

  it("resolves theme tokens in the exported markup", () => {
    const svg = standaloneSvg('<rect style="fill: var(--t-bg-card)"/>', { width: 10.2, height: 20 }, (token) => (token === "--t-bg-card" ? "#fff" : "#000"), "--t-bg-base");
    expect(svg).toContain('width="11" height="20"');
    expect(svg).toContain('style="fill: #fff"');
    expect(svg).toContain('fill="#000"');
    expect(svg).not.toContain("var(");
  });
});
