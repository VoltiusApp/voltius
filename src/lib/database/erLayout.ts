import type { EdgeLabel, GraphLabel, NodeLabel } from "@dagrejs/dagre";
import type { DbConstraintDetail, DbSchemaSnapshot, DbSnapshotObject } from "@/services/database";

export interface ErOptions { selected: ReadonlySet<string>; keysOnly: boolean }
export interface ErColumn { name: string; type: string; pk: boolean; fk: boolean; nullable: boolean }
export interface ErNode { id: string; schema: string; table: string; stub: boolean; columns: ErColumn[]; more: number; x: number; y: number; width: number; height: number }
export interface ErPoint { x: number; y: number }
export interface ErEdge {
  id: string; from: string; to: string; fromRows: number[]; toRows: number[]; name: string | null; onDelete: string | null; onUpdate: string | null; optional: boolean;
  via: ErPoint[]; arrive: number;
}
export interface ErLayout { nodes: ErNode[]; edges: ErEdge[]; width: number; height: number }

export const ER_GEOMETRY = {
  header: 28, row: 20, maxRows: 30, minWidth: 180, maxWidth: 320, char: 7, rankSep: 90, nodeSep: 36, margin: 24, loop: 36, arrive: 6,
} as const;

export const erId = (schema: string, table: string) => `${schema}\u0000${table}`;

const G = ER_GEOMETRY;
const ALL_TABLES_LIMIT = 150;
const BOX_PADDING = 48;
const LOOP_REACH = (G.loop * 4) / 3;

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

export const boxTitle = (node: Pick<ErNode, "schema" | "table" | "stub">) => (node.stub ? `${node.schema}.${node.table}` : node.table);

function box(id: string, schema: string, table: string, stub: boolean, columns: ErColumn[], more: number): ErNode {
  const title = boxTitle({ schema, table, stub });
  const rows = columns.length + (more > 0 ? 1 : 0);
  const chars = Math.max(title.length, ...columns.map((column) => column.name.length + column.type.length + 2));
  const width = Math.min(G.maxWidth, Math.max(G.minWidth, Math.ceil(chars * G.char) + BOX_PADDING));
  return { id, schema, table, stub, columns, more, x: 0, y: 0, width, height: G.header + rows * G.row };
}

const looped = (edges: ErEdge[]) => new Set(edges.filter((edge) => edge.from === edge.to).map((edge) => edge.from));

const span = (node: ErNode, loops: ReadonlySet<string>) => node.width + (loops.has(node.id) ? G.loop : 0);

const heading = (points: readonly ErPoint[]) => Math.sign(points[points.length - 1].x - points[0].x) || 1;

function routed(points: ErPoint[], columns: ReadonlyMap<number, number>): ErPoint[] {
  const inner = points.slice(1, -1);
  if (inner.length < 2) return [];
  const dir = heading(inner);
  return inner.flatMap(({ x, y }) => {
    const half = columns.get(Math.round(x)) ?? 0;
    return half > 0 ? [{ x: x - dir * half, y }, { x: x + dir * half, y }] : [{ x, y }];
  });
}

function placeConnected(dagre: Dagre, nodes: ErNode[], edges: ErEdge[], loops: ReadonlySet<string>) {
  const graph = new dagre.graphlib.Graph<GraphLabel, NodeLabel, EdgeLabel>({ multigraph: true });
  graph.setGraph({ rankdir: "LR", ranksep: G.rankSep, nodesep: G.nodeSep, marginx: 0, marginy: 0 });
  for (const node of nodes) graph.setNode(node.id, { width: span(node, loops), height: node.height });
  edges.forEach((edge, i) => { if (edge.from !== edge.to) graph.setEdge(edge.from, edge.to, {}, String(i)); });
  dagre.layout(graph);
  const columns = new Map<number, number>();
  for (const node of nodes) {
    const placed = graph.node(node.id);
    const column = Math.round(placed.x ?? 0);
    columns.set(column, Math.max(columns.get(column) ?? 0, span(node, loops) / 2));
    node.x = (placed.x ?? 0) - span(node, loops) / 2;
    node.y = (placed.y ?? 0) - node.height / 2;
  }
  edges.forEach((edge, i) => {
    if (edge.from !== edge.to) edge.via = routed(graph.edge(edge.from, edge.to, String(i))?.points ?? [], columns);
  });
  const via = edges.flatMap((edge) => edge.via);
  const left = Math.min(...nodes.map((node) => node.x), ...via.map((point) => point.x));
  const top = Math.min(...nodes.map((node) => node.y), ...via.map((point) => point.y));
  const shift = (point: ErPoint) => ({ x: Math.round(point.x - left + G.margin), y: Math.round(point.y - top + G.margin) });
  for (const node of nodes) Object.assign(node, shift(node));
  for (const edge of edges) edge.via = edge.via.map(shift);
}

function spreadArrivals(edges: ErEdge[], nodes: ReadonlyMap<string, ErNode>) {
  const groups = new Map<string, ErEdge[]>();
  for (const edge of edges) {
    const key = `${edge.to}\u0001${edge.toRows[0] ?? -1}`;
    groups.set(key, [...(groups.get(key) ?? []), edge]);
  }
  const middle = (id: string) => {
    const node = nodes.get(id);
    return node ? node.y + node.height / 2 : 0;
  };
  for (const group of groups.values()) {
    if (group.length < 2) continue;
    group.sort((a, b) => middle(a.from) - middle(b.from) || compare(a.id, b.id));
    group.forEach((edge, i) => { edge.arrive = Math.round(-G.arrive + (2 * G.arrive * i) / (group.length - 1)); });
  }
}

function placeGrid(nodes: ErNode[], top: number, loops: ReadonlySet<string>) {
  const perRow = Math.ceil(Math.sqrt(nodes.length));
  let y = top;
  for (let start = 0; start < nodes.length; start += perRow) {
    const row = nodes.slice(start, start + perRow);
    let x = G.margin;
    for (const node of row) {
      node.x = x;
      node.y = y;
      x += span(node, loops) + G.nodeSep;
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
    via: [],
    arrive: 0,
  }));
  const loops = looped(edges);

  const all = [...nodes.values()].sort(byId);
  const linked = new Set(edges.filter((edge) => edge.from !== edge.to).flatMap((edge) => [edge.from, edge.to]));
  const connected = all.filter((node) => linked.has(node.id));
  const loose = all.filter((node) => !linked.has(node.id));
  let gridTop = G.margin;
  if (connected.length > 0) {
    placeConnected(dagre, connected, edges, loops);
    gridTop = Math.max(...connected.map((node) => node.y + node.height)) + G.rankSep;
  }
  placeGrid(loose, gridTop, loops);
  spreadArrivals(edges, nodes);

  const via = edges.flatMap((edge) => edge.via);
  return {
    nodes: all,
    edges,
    width: Math.max(G.margin, ...all.map((node) => node.x + span(node, loops)), ...via.map((point) => point.x)) + G.margin,
    height: Math.max(G.margin, ...all.map((node) => node.y + node.height), ...via.map((point) => point.y)) + G.margin,
  };
}

export function moveNodes(layout: ErLayout, offsets: ReadonlyMap<string, ErPoint>): ErLayout {
  if (offsets.size === 0) return layout;
  const nodes = layout.nodes.map((node) => {
    const offset = offsets.get(node.id);
    return offset ? { ...node, x: node.x + offset.x, y: node.y + offset.y } : node;
  });
  const edges = layout.edges.map((edge) => (edge.via.length > 0 && (offsets.has(edge.from) || offsets.has(edge.to)) ? { ...edge, via: [] } : edge));
  return { ...layout, nodes, edges };
}

export function erNeighbours(edges: readonly ErEdge[], id: string): Set<string> {
  const ids = new Set([id]);
  for (const edge of edges) if (edge.from === id || edge.to === id) ids.add(edge.from).add(edge.to);
  return ids;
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

const curve = (a: ErPoint, b: ErPoint) => {
  const mid = (a.x + b.x) / 2;
  return `C ${mid} ${a.y}, ${mid} ${b.y}, ${b.x} ${b.y}`;
};

export function edgePath(layout: ErLayout, edge: ErEdge): string {
  const from = nodeById(layout, edge.from);
  const to = nodeById(layout, edge.to);
  if (!from || !to) return "";
  const y1 = anchorY(from, edge.fromRows);
  const y2 = anchorY(to, edge.toRows) + edge.arrive;
  if (edge.from === edge.to) {
    const right = from.x + from.width;
    const reach = right + LOOP_REACH;
    const bulge = (y1 >= y2 ? 1 : -1) * (Math.abs(y1 - y2) < G.row ? G.row : G.row / 2);
    return `M ${right} ${y1} C ${reach} ${y1 + bulge}, ${reach} ${y2 - bulge}, ${right} ${y2}`;
  }
  if (edge.via.length > 0) {
    const forward = heading(edge.via) > 0;
    const start = { x: forward ? from.x + from.width : from.x, y: y1 };
    const points = [...edge.via, { x: forward ? to.x : to.x + to.width, y: y2 }];
    return `M ${start.x} ${start.y} ${points.map((point, i) => curve(i === 0 ? start : points[i - 1], point)).join(" ")}`;
  }
  const leftward = to.x + to.width / 2 < from.x + from.width / 2;
  const x1 = leftward ? from.x : from.x + from.width;
  const x2 = leftward ? to.x + to.width : to.x;
  const bend = (leftward ? -1 : 1) * Math.max(G.nodeSep, Math.abs(x2 - x1) / 2);
  return `M ${x1} ${y1} C ${x1 + bend} ${y1}, ${x2 - bend} ${y2}, ${x2} ${y2}`;
}
