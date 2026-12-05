import type { EdgeLabel, GraphLabel, NodeLabel } from "@dagrejs/dagre";
import type { DbConstraintDetail, DbSchemaSnapshot, DbSnapshotObject } from "@/services/database";

export interface ErOptions { selected: ReadonlySet<string>; keysOnly: boolean }
export interface ErColumn { name: string; type: string; pk: boolean; fk: boolean; nullable: boolean }
export interface ErNode { id: string; schema: string; table: string; stub: boolean; columns: ErColumn[]; more: number; x: number; y: number; width: number; height: number }
export interface ErEdge { id: string; from: string; to: string; fromRows: number[]; toRows: number[]; name: string | null; onDelete: string | null; onUpdate: string | null; optional: boolean }
export interface ErLayout { nodes: ErNode[]; edges: ErEdge[]; width: number; height: number }

export const ER_GEOMETRY = { header: 28, row: 20, maxRows: 30, minWidth: 180, maxWidth: 320, char: 7, rankSep: 90, nodeSep: 36, margin: 24 } as const;

export const erId = (schema: string, table: string) => `${schema}\u0000${table}`;

const G = ER_GEOMETRY;
const ALL_TABLES_LIMIT = 150;
const BOX_PADDING = 48;

type Dagre = typeof import("@dagrejs/dagre");
type References = NonNullable<DbConstraintDetail["references"]>;
interface ForeignKey { id: string; from: string; to: string; constraint: DbConstraintDetail; references: References }

const objectId = (object: DbSnapshotObject) => erId(object.table.schema, object.table.table);
const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const byId = (a: { id: string }, b: { id: string }) => compare(a.id, b.id);

function foreignKeys(object: DbSnapshotObject): ForeignKey[] {
  const from = objectId(object);
  return object.details.constraints.flatMap((constraint, index) => {
    const references = constraint.kind === "foreign_key" ? constraint.references : null;
    return references
      ? [{ id: `${from}\u0001${index}`, from, to: erId(references.schema, references.table), constraint, references }]
      : [];
  });
}

const snapshotTables = (snapshot: DbSchemaSnapshot) => snapshot.objects.filter((object) => !object.view);

export const tableIds = (snapshot: DbSchemaSnapshot) => snapshotTables(snapshot).map(objectId);

export const erTables = (snapshot: DbSchemaSnapshot) =>
  snapshotTables(snapshot).map((object) => ({ id: objectId(object), table: object.table.table }));

/** Tables with a foreign key going out or coming in; ids of referenced tables outside the snapshot included. */
export const relatedIds = (snapshot: DbSchemaSnapshot) =>
  new Set(snapshotTables(snapshot).flatMap(foreignKeys).flatMap((key) => [key.from, key.to]));

export function defaultSelection(
  snapshot: DbSchemaSnapshot, focus?: { schema: string; table: string },
): { selected: Set<string>; hidden: number } {
  const ids = tableIds(snapshot);
  const keys = snapshotTables(snapshot).flatMap(foreignKeys);
  const focusId = focus && erId(focus.schema, focus.table);
  const picked = focusId
    ? new Set([focusId, ...keys.flatMap((key) => (key.from === focusId ? [key.to] : key.to === focusId ? [key.from] : []))])
    : ids.length <= ALL_TABLES_LIMIT ? new Set(ids) : relatedIds(snapshot);
  const selected = new Set(ids.filter((id) => picked.has(id)));
  return { selected, hidden: ids.length - selected.size };
}

function tableColumns(object: DbSnapshotObject, keysOnly: boolean, referenced: ReadonlySet<string>) {
  const fkColumns = new Set(foreignKeys(object).flatMap((key) => key.constraint.columns));
  const all: ErColumn[] = object.details.columns.map((column) => ({
    name: column.name, type: column.type_name, pk: column.primary_key, fk: fkColumns.has(column.name), nullable: column.nullable,
  }));
  const shown = keysOnly ? all.filter((column) => column.pk || column.fk || referenced.has(column.name)) : all;
  return { columns: shown.slice(0, G.maxRows), more: Math.max(0, shown.length - G.maxRows) };
}

function box(id: string, schema: string, table: string, stub: boolean, columns: ErColumn[], more: number): ErNode {
  const title = stub ? `${schema}.${table}` : table;
  const rows = columns.length + (more > 0 ? 1 : 0);
  const chars = Math.max(title.length, ...columns.map((column) => column.name.length + column.type.length + 2));
  const width = Math.min(G.maxWidth, Math.max(G.minWidth, Math.ceil(chars * G.char) + BOX_PADDING));
  return { id, schema, table, stub, columns, more, x: 0, y: 0, width, height: G.header + rows * G.row };
}

function placeConnected(dagre: Dagre, nodes: ErNode[], edges: ErEdge[]) {
  const graph = new dagre.graphlib.Graph<GraphLabel, NodeLabel, EdgeLabel>();
  graph.setGraph({ rankdir: "LR", ranksep: G.rankSep, nodesep: G.nodeSep, marginx: 0, marginy: 0 });
  for (const node of nodes) graph.setNode(node.id, { width: node.width, height: node.height });
  for (const edge of edges) if (edge.from !== edge.to) graph.setEdge(edge.from, edge.to, {});
  dagre.layout(graph);
  for (const node of nodes) {
    const placed = graph.node(node.id);
    node.x = (placed.x ?? 0) - node.width / 2;
    node.y = (placed.y ?? 0) - node.height / 2;
  }
  const left = Math.min(...nodes.map((node) => node.x));
  const top = Math.min(...nodes.map((node) => node.y));
  for (const node of nodes) {
    node.x = Math.round(node.x - left + G.margin);
    node.y = Math.round(node.y - top + G.margin);
  }
}

function placeGrid(nodes: ErNode[], top: number) {
  const perRow = Math.ceil(Math.sqrt(nodes.length));
  let y = top;
  for (let start = 0; start < nodes.length; start += perRow) {
    const row = nodes.slice(start, start + perRow);
    let x = G.margin;
    for (const node of row) {
      node.x = x;
      node.y = y;
      x += node.width + G.nodeSep;
    }
    y += Math.max(...row.map((node) => node.height)) + G.nodeSep;
  }
}

export function layoutEr(dagre: Dagre, snapshot: DbSchemaSnapshot, options: ErOptions): ErLayout {
  const known = new Set(snapshot.objects.map(objectId));
  const tables = snapshot.objects
    .filter((object) => !object.view && options.selected.has(objectId(object)))
    .sort((a, b) => compare(objectId(a), objectId(b)));
  const drawn = new Set(tables.map(objectId));
  const keys = tables.flatMap(foreignKeys).filter((key) => drawn.has(key.to) || !known.has(key.to));

  const referenced = new Map<string, Set<string>>();
  for (const key of keys) {
    const names = referenced.get(key.to) ?? new Set<string>();
    for (const name of key.references.columns) names.add(name);
    referenced.set(key.to, names);
  }

  const nodes = new Map<string, ErNode>();
  for (const object of tables) {
    const id = objectId(object);
    const { columns, more } = tableColumns(object, options.keysOnly, referenced.get(id) ?? new Set<string>());
    nodes.set(id, box(id, object.table.schema, object.table.table, false, columns, more));
  }
  for (const { to, references } of keys) {
    if (!nodes.has(to)) nodes.set(to, box(to, references.schema, references.table, true, [], 0));
  }

  const rowsOf = (id: string, names: string[]) => {
    const node = nodes.get(id);
    if (!node) return [];
    const hidden = node.more > 0 ? node.columns.length : -1;
    return names.map((name) => node.columns.findIndex((column) => column.name === name))
      .map((row) => (row >= 0 ? row : hidden)).filter((row) => row >= 0);
  };
  const nullable = new Map(tables.map((object) => [
    objectId(object), new Set(object.details.columns.filter((column) => column.nullable).map((column) => column.name)),
  ]));
  const edges: ErEdge[] = keys.map(({ id, from, to, constraint, references }) => ({
    id, from, to,
    fromRows: rowsOf(from, constraint.columns),
    toRows: rowsOf(to, references.columns),
    name: constraint.name,
    onDelete: references.on_delete,
    onUpdate: references.on_update,
    optional: constraint.columns.length > 0 && constraint.columns.every((name) => nullable.get(from)?.has(name) ?? false),
  }));

  const all = [...nodes.values()].sort(byId);
  const linked = new Set(edges.filter((edge) => edge.from !== edge.to).flatMap((edge) => [edge.from, edge.to]));
  const connected = all.filter((node) => linked.has(node.id));
  const loose = all.filter((node) => !linked.has(node.id));
  let gridTop = G.margin;
  if (connected.length > 0) {
    placeConnected(dagre, connected, edges);
    gridTop = Math.max(...connected.map((node) => node.y + node.height)) + G.rankSep;
  }
  placeGrid(loose, gridTop);

  return {
    nodes: all,
    edges,
    width: Math.max(G.margin, ...all.map((node) => node.x + node.width)) + G.margin,
    height: Math.max(G.margin, ...all.map((node) => node.y + node.height)) + G.margin,
  };
}

function anchorY(node: ErNode, rows: number[]) {
  return rows.length > 0 ? node.y + G.header + rows[0] * G.row + G.row / 2 : node.y + G.header / 2;
}

const nodeIndex = new WeakMap<ErNode[], Map<string, ErNode>>();

function nodeById(layout: ErLayout, id: string) {
  let index = nodeIndex.get(layout.nodes);
  if (!index) {
    index = new Map(layout.nodes.map((node) => [node.id, node]));
    nodeIndex.set(layout.nodes, index);
  }
  return index.get(id);
}

export function edgePath(layout: ErLayout, edge: ErEdge): string {
  const from = nodeById(layout, edge.from);
  const to = nodeById(layout, edge.to);
  if (!from || !to) return "";
  const y1 = anchorY(from, edge.fromRows);
  const y2 = anchorY(to, edge.toRows);
  if (edge.from === edge.to) {
    const right = from.x + from.width;
    // Control points bound the curve, so the loop stays inside the margin and the grid's nodeSep.
    const reach = right + G.margin;
    const spread = y1 === y2 ? G.row : 0;
    return `M ${right} ${y1} C ${reach} ${y1 - spread}, ${reach} ${y2 + spread}, ${right} ${y2}`;
  }
  const leftward = to.x + to.width / 2 < from.x + from.width / 2;
  const x1 = leftward ? from.x : from.x + from.width;
  const x2 = leftward ? to.x + to.width : to.x;
  const bend = (leftward ? -1 : 1) * Math.max(G.nodeSep, Math.abs(x2 - x1) / 2);
  return `M ${x1} ${y1} C ${x1 + bend} ${y1}, ${x2 - bend} ${y2}, ${x2} ${y2}`;
}
