// Pure geometry for the ER canvas: pan/zoom transforms, fitting, relation
// paths, hover neighbourhoods and the standalone SVG export.
import type { ErEdge, ErNode } from "@/lib/database/schemaDiff";

export interface ViewTransform {
  x: number;
  y: number;
  /** Scale factor. */
  k: number;
}

export interface Size {
  width: number;
  height: number;
}

export const MIN_ZOOM = 0.1;
export const MAX_ZOOM = 3;
export const ZOOM_STEP = 1.2;
export const HEADER_H = 28;
const MIN_ROW_H = 14;
const MAX_ROW_H = 22;

export function clampZoom(k: number): number {
  return Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, k));
}

/** Zooms by `factor` keeping the screen point `at` fixed under the cursor. */
export function zoomAt(view: ViewTransform, factor: number, at: { x: number; y: number }): ViewTransform {
  const k = clampZoom(view.k * factor);
  const ratio = k / view.k;
  return { k, x: at.x - (at.x - view.x) * ratio, y: at.y - (at.y - view.y) * ratio };
}

export function panBy(view: ViewTransform, dx: number, dy: number): ViewTransform {
  return { ...view, x: view.x + dx, y: view.y + dy };
}

/** Scale and offset that show all of `content` centered, never enlarging past 100%. */
export function fitView(content: Size, viewport: Size, padding = 32): ViewTransform {
  if (content.width <= 0 || content.height <= 0 || viewport.width <= 0 || viewport.height <= 0)
    return { x: padding, y: padding, k: 1 };
  const k = clampZoom(
    Math.min(
      (viewport.width - 2 * padding) / content.width,
      (viewport.height - 2 * padding) / content.height,
      1,
    ),
  );
  return { k, x: (viewport.width - content.width * k) / 2, y: (viewport.height - content.height * k) / 2 };
}

/** Transform that puts the center of `node` in the middle of the viewport. */
export function centerOn(node: Pick<ErNode, "x" | "y" | "width" | "height">, viewport: Size, k: number): ViewTransform {
  return {
    k,
    x: viewport.width / 2 - (node.x + node.width / 2) * k,
    y: viewport.height / 2 - (node.y + node.height / 2) * k,
  };
}

/** Row height and how many columns fit inside a node box. */
export function columnRows(node: Pick<ErNode, "height" | "table">): { rowHeight: number; visible: number } {
  const count = Math.max(1, node.table.columns.length);
  const space = Math.max(0, node.height - HEADER_H);
  const rowHeight = Math.min(MAX_ROW_H, Math.max(MIN_ROW_H, space / count));
  return { rowHeight, visible: Math.min(node.table.columns.length, Math.floor(space / rowHeight)) };
}

/** Vertical anchor of a column inside its node; the header when it is not visible. */
export function columnAnchorY(node: ErNode, column: string | undefined): number {
  const { rowHeight, visible } = columnRows(node);
  const index = column ? node.table.columns.findIndex((c) => c.name === column) : -1;
  if (index < 0 || index >= visible) return node.y + HEADER_H / 2;
  return node.y + HEADER_H + (index + 0.5) * rowHeight;
}

/**
 * Cubic path from the FK owner (`from`) to the referenced table (`to`),
 * leaving and entering on the facing sides. Self references loop out right.
 */
export function edgePath(from: ErNode, to: ErNode, edge: Pick<ErEdge, "foreignKey">): string {
  const y1 = columnAnchorY(from, edge.foreignKey.columns[0]);
  const y2 = columnAnchorY(to, edge.foreignKey.refColumns[0]);
  if (from.id === to.id) {
    const x = from.x + from.width;
    return `M ${x} ${y1} C ${x + 40} ${y1}, ${x + 40} ${y2 + 24}, ${x} ${y2 + 24}`;
  }
  const fromCenter = from.x + from.width / 2;
  const toCenter = to.x + to.width / 2;
  const leftward = toCenter <= fromCenter;
  const x1 = leftward ? from.x : from.x + from.width;
  const x2 = leftward ? to.x + to.width : to.x;
  const bend = Math.max(30, Math.abs(x2 - x1) / 2);
  const c1 = leftward ? x1 - bend : x1 + bend;
  const c2 = leftward ? x2 + bend : x2 - bend;
  return `M ${x1} ${y1} C ${c1} ${y1}, ${c2} ${y2}, ${x2} ${y2}`;
}

/** Nodes and edges touching `nodeId`, for hover highlighting. */
export function neighbourhood(edges: readonly ErEdge[], nodeId: string | null): { nodes: Set<string>; edges: Set<string> } {
  const nodes = new Set<string>();
  const ids = new Set<string>();
  if (!nodeId) return { nodes, edges: ids };
  nodes.add(nodeId);
  for (const edge of edges) {
    if (edge.from !== nodeId && edge.to !== nodeId) continue;
    ids.add(edge.id);
    nodes.add(edge.from);
    nodes.add(edge.to);
  }
  return { nodes, edges: ids };
}

/** First node whose table name contains `term` (case-insensitive), exact matches first. */
export function findNode(nodes: readonly ErNode[], term: string): ErNode | null {
  const needle = term.trim().toLowerCase();
  if (!needle) return null;
  return (
    nodes.find((n) => n.table.ref.name.toLowerCase() === needle) ??
    nodes.find((n) => n.table.ref.name.toLowerCase().includes(needle)) ??
    null
  );
}

/**
 * Turns the live canvas markup into a standalone document: theme tokens
 * (`var(--t-…)`) are replaced with their resolved values so the file renders
 * outside the app, and the viewBox covers the whole diagram.
 */
export function standaloneSvg(innerMarkup: string, size: Size, resolve: (token: string) => string, background: string): string {
  const resolved = innerMarkup.replace(/var\((--[\w-]+)\)/g, (_, token: string) => resolve(token) || "currentColor");
  const width = Math.ceil(size.width);
  const height = Math.ceil(size.height);
  return (
    `<?xml version="1.0" encoding="UTF-8"?>\n` +
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" font-family="Inter, system-ui, sans-serif">` +
    `<rect width="100%" height="100%" fill="${resolve(background) || "white"}"/>` +
    resolved +
    `</svg>\n`
  );
}
