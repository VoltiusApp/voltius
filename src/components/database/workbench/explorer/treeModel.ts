// Pure model of the explorer tree. Turns loaded catalog data plus expansion and
// filter state into the flat row list the (virtualized) tree renders, and
// reports which nodes need data so the Explorer can mount catalog loaders for
// exactly those. No React and no I/O.
import type { Loadable } from "@/stores/databaseCatalogStore";
import type {
  ColumnInfo,
  DbObject,
  ForeignKeyInfo,
  IndexInfo,
  ObjectKind,
  ObjectRef,
  SchemaInfo,
  TableDetails,
} from "@/lib/database/types";
import { normalizeForSearch } from "@/utils/search";

export type Section = "pinned" | "recent";
export type DetailGroup = "indexes" | "foreign-keys";
export type MatchRange = [number, number];

export type RetryTarget =
  | { kind: "schemas" }
  | { kind: "objects"; schema: string; objectKind: ObjectKind }
  | { kind: "details"; ref: ObjectRef };

interface RowBase {
  id: string;
  depth: number;
  label: string;
  expandable: boolean;
  expanded: boolean;
  /** Filter match inside `label`. */
  match?: MatchRange;
}

export type TreeRow =
  | (RowBase & { kind: "section"; section: Section; count: number })
  | (RowBase & { kind: "shortcut"; section: Section; ref: ObjectRef })
  | (RowBase & { kind: "schema"; schema: SchemaInfo })
  | (RowBase & { kind: "folder"; schema: string; objectKind: ObjectKind; count?: number })
  | (RowBase & { kind: "object"; object: DbObject })
  | (RowBase & { kind: "group"; ref: ObjectRef; group: DetailGroup; count: number })
  | (RowBase & { kind: "column"; ref: ObjectRef; column: ColumnInfo; foreignKey: boolean })
  | (RowBase & { kind: "index"; ref: ObjectRef; index: IndexInfo })
  | (RowBase & { kind: "foreign-key"; ref: ObjectRef; foreignKey: ForeignKeyInfo })
  | (RowBase & {
      kind: "status";
      status: "loading" | "error" | "empty";
      error?: string;
      retry?: RetryTarget;
    });

export interface TreeSource {
  schemas: Loadable<SchemaInfo[]>;
  kinds: readonly ObjectKind[];
  objects: (schema: string, kind: ObjectKind) => Loadable<DbObject[]>;
  details: (ref: ObjectRef) => Loadable<TableDetails>;
  pinned: readonly ObjectRef[];
  recent: readonly ObjectRef[];
}

export interface TreeState {
  expanded: ReadonlySet<string>;
  filter: string;
}

export interface TreeModel {
  rows: TreeRow[];
  /** Expanded, visible nodes whose data the Explorer must keep loaded. */
  wanted: { objects: { schema: string; kind: ObjectKind }[]; details: ObjectRef[] };
  /** The filter searches every schema's object lists, not only the loaded ones. */
  filterLoadsAll: boolean;
}

/**
 * Up to this many folders (schemas × object kinds), filtering loads every
 * folder's object list so the filter finds objects in collapsed schemas. Beyond
 * it the lists would hold up the connection's request queue, so only loaded
 * lists are searched.
 */
export const FILTER_FOLDER_LIMIT = 60;

const EXPANDABLE: ReadonlySet<ObjectKind> = new Set(["table", "view", "materialized-view"]);

export function isExpandableObject(kind: ObjectKind): boolean {
  return EXPANDABLE.has(kind);
}

const key = (...parts: string[]) => JSON.stringify(parts);

export const nodeId = {
  section: (section: Section) => key("section", section),
  shortcut: (section: Section, ref: ObjectRef) =>
    key(section, ref.schema, ref.name, ref.kind),
  schema: (schema: string) => key("schema", schema),
  folder: (schema: string, kind: ObjectKind) => key("folder", schema, kind),
  object: (ref: ObjectRef) => key("object", ref.schema, ref.name, ref.kind),
  group: (ref: ObjectRef, group: DetailGroup) => key(group, ref.schema, ref.name, ref.kind),
  column: (ref: ObjectRef, column: string) =>
    key("column", ref.schema, ref.name, ref.kind, column),
  index: (ref: ObjectRef, name: string) => key("index", ref.schema, ref.name, ref.kind, name),
  foreignKey: (ref: ObjectRef, name: string) =>
    key("fk", ref.schema, ref.name, ref.kind, name),
  status: (parent: string) => key("status", parent),
};

/** Parses an `objectKey()` string from the workbench store. */
export function refFromKey(value: string): ObjectRef | null {
  try {
    const parsed: unknown = JSON.parse(value);
    if (!Array.isArray(parsed) || parsed.length !== 3) return null;
    const [schema, name, kind] = parsed;
    if (typeof schema !== "string" || typeof name !== "string" || typeof kind !== "string")
      return null;
    return { schema, name, kind: kind as ObjectKind };
  } catch {
    return null;
  }
}

/**
 * Where the filter matches `label`: undefined without a filter, null when it
 * does not match.
 */
export function matchRange(label: string, query: string): MatchRange | null | undefined {
  if (!query) return undefined;
  const at = normalizeForSearch(label).indexOf(query);
  if (at < 0) return null;
  return [at, Math.min(label.length, at + query.length)];
}

/**
 * Ids expanded on first load: both sections and the default schema. Its tables
 * open too when it is the only schema; next to other schemas a large table list
 * would push them out of view.
 */
export function initialExpansion(schemas: readonly SchemaInfo[]): string[] {
  const ids = [nodeId.section("pinned"), nodeId.section("recent")];
  const target = schemas.find((s) => s.isDefault) ?? (schemas.length === 1 ? schemas[0] : undefined);
  if (!target) return ids;
  ids.push(nodeId.schema(target.name));
  if (schemas.length === 1) ids.push(nodeId.folder(target.name, "table"));
  return ids;
}

interface Ctx {
  source: TreeSource;
  expanded: ReadonlySet<string>;
  query: string;
  wanted: TreeModel["wanted"];
  /** Filtering loads every folder's objects (see FILTER_FOLDER_LIMIT). */
  loadAll: boolean;
  /** Folders the filter still waits for. */
  pending: number;
}

function statusRow(
  parent: string,
  depth: number,
  loadable: Loadable<unknown>,
  retry: RetryTarget,
): TreeRow[] {
  const base = { id: nodeId.status(parent), depth, label: "", expandable: false, expanded: false };
  if (loadable.status === "error")
    return [{ ...base, kind: "status", status: "error", error: loadable.error, retry }];
  if (!loadable.data) return [{ ...base, kind: "status", status: "loading" }];
  return [];
}

function sectionRows(ctx: Ctx, section: Section, refs: readonly ObjectRef[]): TreeRow[] {
  const items = refs
    .map((ref) => ({ ref, match: matchRange(ref.name, ctx.query) }))
    .filter((item) => item.match !== null);
  if (!items.length) return [];
  const id = nodeId.section(section);
  const expanded = !!ctx.query || ctx.expanded.has(id);
  const head: TreeRow = {
    kind: "section", section, id, depth: 0, label: section, count: items.length,
    expandable: true, expanded,
  };
  if (!expanded) return [head];
  return [
    head,
    ...items.map(({ ref, match }): TreeRow => ({
      kind: "shortcut", section, ref, id: nodeId.shortcut(section, ref), depth: 1,
      label: ref.name, match: match ?? undefined, expandable: false, expanded: false,
    })),
  ];
}

function columnRows(
  ctx: Ctx,
  details: TableDetails,
  ref: ObjectRef,
  filtering: boolean,
): TreeRow[] {
  const fkColumns = new Set(details.foreignKeys.flatMap((fk) => fk.columns));
  const rows: TreeRow[] = [];
  for (const column of details.columns) {
    const match = filtering ? matchRange(column.name, ctx.query) : undefined;
    if (match === null) continue;
    rows.push({
      kind: "column", ref, column, foreignKey: fkColumns.has(column.name),
      id: nodeId.column(ref, column.name), depth: 3, label: column.name,
      match: match ?? undefined, expandable: false, expanded: false,
    });
  }
  return rows;
}

function groupRows<T extends { name: string }>(
  ctx: Ctx,
  ref: ObjectRef,
  group: DetailGroup,
  items: readonly T[],
  child: (item: T) => TreeRow,
): TreeRow[] {
  if (!items.length) return [];
  const id = nodeId.group(ref, group);
  const expanded = ctx.expanded.has(id);
  const head: TreeRow = {
    kind: "group", ref, group, id, depth: 3, label: group, count: items.length,
    expandable: true, expanded,
  };
  return expanded ? [head, ...items.map(child)] : [head];
}

function detailRows(ctx: Ctx, object: DbObject): TreeRow[] {
  const loadable = ctx.source.details(object);
  const parent = nodeId.object(object);
  if (!loadable.data) return statusRow(parent, 3, loadable, { kind: "details", ref: object });
  const details = loadable.data;
  const leaf = { depth: 4, expandable: false, expanded: false } as const;
  return [
    ...columnRows(ctx, details, object, false),
    ...groupRows(ctx, object, "indexes", details.indexes, (index): TreeRow => ({
      ...leaf, kind: "index", ref: object, index, id: nodeId.index(object, index.name),
      label: index.name,
    })),
    ...groupRows(ctx, object, "foreign-keys", details.foreignKeys, (foreignKey): TreeRow => ({
      ...leaf, kind: "foreign-key", ref: object, foreignKey,
      id: nodeId.foreignKey(object, foreignKey.name), label: foreignKey.name,
    })),
  ];
}

function objectRows(ctx: Ctx, object: DbObject, filtering: boolean): TreeRow[] {
  const id = nodeId.object(object);
  const expandable = isExpandableObject(object.kind);
  const userExpanded = expandable && ctx.expanded.has(id);
  if (userExpanded) ctx.wanted.details.push(object);
  const nameMatch = filtering ? matchRange(object.name, ctx.query) : undefined;
  const row: TreeRow = {
    kind: "object", object, id, depth: 2, label: object.name,
    match: nameMatch ?? undefined, expandable, expanded: userExpanded,
  };
  if (nameMatch !== null) return userExpanded ? [row, ...detailRows(ctx, object)] : [row];
  // Filtering and the name does not match: show it for matching loaded columns.
  const details = expandable ? ctx.source.details(object).data : undefined;
  const columns = details ? columnRows(ctx, details, object, true) : [];
  return columns.length ? [{ ...row, expanded: true }, ...columns] : [];
}

function folderRows(ctx: Ctx, schema: string, kind: ObjectKind, filtering: boolean): TreeRow[] {
  const id = nodeId.folder(schema, kind);
  const loadable = ctx.source.objects(schema, kind);
  const userExpanded = ctx.expanded.has(id);
  const searched = filtering && ctx.loadAll;
  if (userExpanded || searched) ctx.wanted.objects.push({ schema, kind });
  const row = (expanded: boolean, count?: number): TreeRow => ({
    kind: "folder", schema, objectKind: kind, id, depth: 1, label: kind, count,
    expandable: true, expanded,
  });
  if (filtering) {
    const retry: RetryTarget = { kind: "objects", schema, objectKind: kind };
    if (searched && loadable.status === "error") return [row(true), ...statusRow(id, 2, loadable, retry)];
    if (searched && !loadable.data) ctx.pending += 1;
    const children = (loadable.data ?? []).flatMap((o) => objectRows(ctx, o, true));
    const matched = children.filter((r) => r.kind === "object").length;
    return children.length ? [row(true, matched), ...children] : [];
  }
  const head = row(userExpanded, loadable.data?.length);
  if (!userExpanded) return [head];
  if (!loadable.data)
    return [head, ...statusRow(id, 2, loadable, { kind: "objects", schema, objectKind: kind })];
  if (!loadable.data.length)
    return [
      head,
      { kind: "status", status: "empty", id: nodeId.status(id), depth: 2, label: "",
        expandable: false, expanded: false },
    ];
  return [head, ...loadable.data.flatMap((o) => objectRows(ctx, o, false))];
}

function schemaRows(ctx: Ctx, schema: SchemaInfo): TreeRow[] {
  const id = nodeId.schema(schema.name);
  const match = matchRange(schema.name, ctx.query);
  const row = (expanded: boolean): TreeRow => ({
    kind: "schema", schema, id, depth: 0, label: schema.name, match: match ?? undefined,
    expandable: true, expanded,
  });
  // No filter, or the schema itself matches: render it as the user left it.
  if (match !== null) {
    const expanded = ctx.expanded.has(id);
    if (!expanded) return [row(false)];
    return [row(true), ...ctx.source.kinds.flatMap((k) => folderRows(ctx, schema.name, k, false))];
  }
  const children = ctx.source.kinds.flatMap((k) => folderRows(ctx, schema.name, k, true));
  return children.length ? [row(true), ...children] : [];
}

function topStatus(parent: string, status: "loading" | "empty"): TreeRow {
  return {
    kind: "status", status, id: nodeId.status(parent), depth: 0, label: "",
    expandable: false, expanded: false,
  };
}

export function buildTree(source: TreeSource, state: TreeState): TreeModel {
  const { schemas } = source;
  const query = normalizeForSearch(state.filter.trim());
  const ctx: Ctx = {
    source,
    expanded: state.expanded,
    query,
    wanted: { objects: [], details: [] },
    loadAll: !!query && (schemas.data?.length ?? 0) * source.kinds.length <= FILTER_FOLDER_LIMIT,
    pending: 0,
  };
  const rows = [
    ...sectionRows(ctx, "pinned", source.pinned),
    ...sectionRows(ctx, "recent", source.recent),
  ];
  if (!schemas.data) {
    rows.push(...statusRow("schemas", 0, schemas, { kind: "schemas" }));
    return { rows, wanted: ctx.wanted, filterLoadsAll: ctx.loadAll };
  }
  if (!schemas.data.length && !query) rows.push(topStatus("schemas", "empty"));
  for (const schema of schemas.data) rows.push(...schemaRows(ctx, schema));
  if (query && ctx.pending) rows.push(topStatus("filter", "loading"));
  else if (query && !rows.length) rows.push(topStatus("filter", "empty"));
  return { rows, wanted: ctx.wanted, filterLoadsAll: ctx.loadAll };
}

/** Index of the row's parent (the closest earlier row with a smaller depth), or -1. */
export function parentIndex(rows: readonly Pick<TreeRow, "depth">[], index: number): number {
  const depth = rows[index]?.depth ?? 0;
  for (let i = index - 1; i >= 0; i -= 1) if (rows[i].depth < depth) return i;
  return -1;
}
