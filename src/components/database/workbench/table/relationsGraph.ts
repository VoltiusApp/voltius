// Builds the compact neighbourhood of one table for the relations diagram:
// the table itself plus every table it references or that references it,
// each reduced to its key columns so the boxes stay small. No extra metadata
// queries: everything comes from the table's own TableDetails.
import type { ColumnInfo, ForeignKeyInfo, ObjectRef, TableDetails } from "@/lib/database/types";

export const MAX_NEIGHBOURS = 24;

function stubColumn(name: string, from?: ColumnInfo): ColumnInfo {
  return {
    name,
    type: from?.type ?? "",
    nullable: from?.nullable ?? true,
    defaultValue: null,
    comment: null,
    collation: null,
    primaryKeyOrdinal: from?.primaryKeyOrdinal ?? 0,
    writable: true,
    autoIncrement: false,
  };
}

function stub(ref: ObjectRef, columns: ColumnInfo[], foreignKeys: ForeignKeyInfo[]): TableDetails {
  return {
    ref,
    columns,
    primaryKey: columns.filter((c) => c.primaryKeyOrdinal > 0).map((c) => c.name),
    indexes: [],
    foreignKeys,
    referencedBy: [],
    constraints: [],
    triggers: [],
    comment: null,
  };
}

const unique = (names: string[]) => [...new Set(names)];
const keyOf = (schema: string, table: string) => JSON.stringify([schema, table]);

interface Neighbour {
  ref: ObjectRef;
  columns: string[];
  foreignKeys: ForeignKeyInfo[];
}

export interface Neighbourhood {
  tables: TableDetails[];
  /** Neighbours left out beyond MAX_NEIGHBOURS. */
  hidden: number;
}

export function neighbourhood(details: TableDetails): Neighbourhood {
  const self = keyOf(details.ref.schema, details.ref.name);
  const neighbours = new Map<string, Neighbour>();
  const touch = (schema: string, name: string): Neighbour | null => {
    const key = keyOf(schema, name);
    if (key === self) return null;
    const existing = neighbours.get(key);
    if (existing) return existing;
    const created: Neighbour = { ref: { schema, name, kind: "table" }, columns: [], foreignKeys: [] };
    neighbours.set(key, created);
    return created;
  };
  for (const fk of details.foreignKeys) {
    const target = touch(fk.refSchema, fk.refTable);
    if (target) target.columns.push(...fk.refColumns);
  }
  for (const fk of details.referencedBy) {
    const source = touch(fk.schema, fk.table);
    if (!source) continue;
    source.columns.push(...fk.columns);
    source.foreignKeys.push(fk);
  }
  const ownKeyColumns = unique([
    ...details.primaryKey,
    ...details.foreignKeys.flatMap((f) => f.columns),
    ...details.referencedBy.flatMap((f) => f.refColumns),
  ]);
  const byName = new Map(details.columns.map((c) => [c.name, c]));
  const center = stub(
    details.ref,
    ownKeyColumns.map((name) => stubColumn(name, byName.get(name))),
    details.foreignKeys,
  );
  const all = [...neighbours.values()];
  const shown = all.slice(0, MAX_NEIGHBOURS);
  return {
    tables: [center, ...shown.map((n) => stub(n.ref, unique(n.columns).map((c) => stubColumn(c)), n.foreignKeys))],
    hidden: all.length - shown.length,
  };
}

/** Edge endpoints between two boxes: right→left when the target is to the right, else left→right. */
export function edgePath(
  from: { x: number; y: number; width: number; height: number },
  to: { x: number; y: number; width: number; height: number },
): string {
  if (from === to) {
    const x = from.x + from.width;
    const y = from.y + 14;
    return `M ${x} ${y} C ${x + 40} ${y - 20}, ${x + 40} ${y + 30}, ${x} ${y + 16}`;
  }
  const rightward = from.x + from.width / 2 <= to.x + to.width / 2;
  const x1 = rightward ? from.x + from.width : from.x;
  const x2 = rightward ? to.x : to.x + to.width;
  const y1 = from.y + from.height / 2;
  const y2 = to.y + to.height / 2;
  const bend = Math.max(30, Math.abs(x2 - x1) / 2) * (rightward ? 1 : -1);
  return `M ${x1} ${y1} C ${x1 + bend} ${y1}, ${x2 - bend} ${y2}, ${x2} ${y2}`;
}
