// Deterministic layered ER layout: referenced tables left, dependents right,
// tables without relations in a grid below. Re-exported by schemaDiff.ts.
import type { ForeignKeyInfo, TableDetails } from "./types.ts";

export interface ErNode {
  id: string;
  table: TableDetails;
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface ErEdge {
  id: string;
  from: string;
  to: string;
  foreignKey: ForeignKeyInfo;
}

/** Geometry shared with the ER canvas (header height matches erView.HEADER_H). */
export const ER_LAYOUT = {
  header: 28,
  row: 18,
  /** Columns drawn per node; more show a "+n" footer. */
  maxRows: 24,
  footer: 18,
  padding: 6,
  minWidth: 160,
  maxWidth: 320,
  /** Approximate width of one 12px character. */
  char: 7,
  gapX: 90,
  gapY: 36,
  margin: 24,
} as const;

function nodeId(table: TableDetails): string {
  return table.ref.schema + "." + table.ref.name;
}

function nodeSize(table: TableDetails): { width: number; height: number } {
  const L = ER_LAYOUT;
  const count = table.columns.length;
  const visible = Math.min(count, L.maxRows);
  const height = L.header + Math.max(1, visible) * L.row + (count > L.maxRows ? L.footer : 0) + L.padding;
  const chars = table.columns
    .slice(0, L.maxRows)
    .reduce((max, c) => Math.max(max, c.name.length + c.type.length + 3), table.ref.name.length + 2);
  const width = Math.min(L.maxWidth, Math.max(L.minWidth, 24 + chars * L.char));
  return { width, height };
}

/** Longest-path layers over FK edges child → parent; cycle edges are ignored. */
function layersOf(ids: string[], parents: Map<string, string[]>): Map<string, number> {
  const layer = new Map<string, number>();
  const visiting = new Set<string>();
  const visit = (id: string): number => {
    const known = layer.get(id);
    if (known !== undefined) return known;
    visiting.add(id);
    let depth = 0;
    for (const parent of parents.get(id) ?? []) if (!visiting.has(parent)) depth = Math.max(depth, visit(parent) + 1);
    visiting.delete(id);
    layer.set(id, depth);
    return depth;
  };
  ids.forEach(visit);
  return layer;
}

/** Two barycenter sweeps reduce crossings; ties keep name order. */
function orderLayers(columns: string[][], parents: Map<string, string[]>, children: Map<string, string[]>): string[][] {
  const position = new Map<string, number>();
  const index = (layers: string[][]) => layers.forEach((layer) => layer.forEach((id, i) => position.set(id, i)));
  const sorted = columns.map((layer) => [...layer].sort());
  index(sorted);
  const sweep = (layer: string[], neighbours: Map<string, string[]>) => {
    const score = (id: string) => {
      const near = (neighbours.get(id) ?? []).filter((n) => position.has(n) && !layer.includes(n));
      return near.length ? near.reduce((sum, n) => sum + (position.get(n) ?? 0), 0) / near.length : (position.get(id) ?? 0);
    };
    const scored = layer.map((id) => ({ id, s: score(id) }));
    scored.sort((a, b) => a.s - b.s || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    return scored.map((entry) => entry.id);
  };
  for (let i = 1; i < sorted.length; i++) {
    sorted[i] = sweep(sorted[i], parents);
    index(sorted);
  }
  for (let i = sorted.length - 2; i >= 0; i--) {
    sorted[i] = sweep(sorted[i], children);
    index(sorted);
  }
  return sorted;
}

/** Deterministic layered layout: referenced tables left, dependents right. */
export function layoutEr(tables: TableDetails[]): {
  nodes: ErNode[];
  edges: ErEdge[];
  width: number;
  height: number;
} {
  const L = ER_LAYOUT;
  const byId = new Map(tables.map((t) => [nodeId(t), t]));
  const edges: ErEdge[] = [];
  const parents = new Map<string, string[]>();
  const children = new Map<string, string[]>();
  for (const table of [...byId.values()].sort((a, b) => (nodeId(a) < nodeId(b) ? -1 : 1))) {
    const from = nodeId(table);
    table.foreignKeys.forEach((foreignKey, i) => {
      const to = (foreignKey.refSchema || table.ref.schema) + "." + foreignKey.refTable;
      if (!byId.has(to)) return;
      edges.push({ id: from + "->" + to + "#" + (foreignKey.name || i), from, to, foreignKey });
      if (to === from) return;
      parents.set(from, [...(parents.get(from) ?? []), to]);
      children.set(to, [...(children.get(to) ?? []), from]);
    });
  }
  const ids = [...byId.keys()].sort();
  const linked = ids.filter((id) => parents.has(id) || children.has(id));
  const isolated = ids.filter((id) => !parents.has(id) && !children.has(id));
  const layer = layersOf(linked, parents);
  const columns: string[][] = [];
  for (const id of linked) {
    const k = layer.get(id) ?? 0;
    while (columns.length <= k) columns.push([]);
    columns[k].push(id);
  }
  const ordered = orderLayers(columns, parents, children);
  const nodes: ErNode[] = [];
  const size = new Map(ids.map((id) => [id, nodeSize(byId.get(id) as TableDetails)]));
  let x: number = L.margin;
  let bottom: number = L.margin;
  for (const column of ordered) {
    const width = column.reduce((max, id) => Math.max(max, size.get(id)?.width ?? 0), 0);
    let y: number = L.margin;
    for (const id of column) {
      const s = size.get(id) ?? { width: 0, height: 0 };
      nodes.push({ id, table: byId.get(id) as TableDetails, x, y, width: s.width, height: s.height });
      y += s.height + L.gapY;
    }
    bottom = Math.max(bottom, y - L.gapY);
    x += width + L.gapX;
  }
  if (isolated.length) {
    const perRow = Math.max(ordered.length, Math.ceil(Math.sqrt(isolated.length)));
    const cell = isolated.reduce((max, id) => Math.max(max, size.get(id)?.width ?? 0), 0);
    let y: number = nodes.length ? bottom + L.gapY * 2 : L.margin;
    for (let i = 0; i < isolated.length; i += perRow) {
      const row = isolated.slice(i, i + perRow);
      row.forEach((id, j) => {
        const s = size.get(id) ?? { width: 0, height: 0 };
        nodes.push({ id, table: byId.get(id) as TableDetails, x: L.margin + j * (cell + L.gapX), y, width: s.width, height: s.height });
      });
      y += row.reduce((max, id) => Math.max(max, size.get(id)?.height ?? 0), 0) + L.gapY;
    }
  }
  const width = nodes.reduce((max, n) => Math.max(max, n.x + n.width), 0) + L.margin;
  const height = nodes.reduce((max, n) => Math.max(max, n.y + n.height), 0) + L.margin;
  return { nodes, edges, width: nodes.length ? width : 0, height: nodes.length ? height : 0 };
}
