// Opening related tables from a table tab: FK jumps from the grid, links in the
// structure/relations views, "rows referencing this value".
import i18n from "@/i18n";
import type { Cell, ForeignKeyInfo, ObjectRef, TableDetails } from "@/lib/database/types";
import { fetchTableDetails } from "@/stores/databaseCatalogStore";
import {
  useDatabaseWorkbench,
  type TableTab,
  type TableView,
  type WorkbenchSession,
} from "@/stores/databaseWorkbenchStore";
import { objectTitle } from "../tabModel";
import { filterForValue } from "./filterChips";

export function tableRef(schema: string, name: string): ObjectRef {
  return { schema, name, kind: "table" };
}

/** Opens (or focuses) a table tab. */
export function openObjectTab(
  sessionId: string,
  ref: ObjectRef,
  options: { view?: TableView; initial?: TableTab["initial"]; defaultSchema?: string } = {},
): string {
  return useDatabaseWorkbench.getState().openTab(sessionId, {
    kind: "table",
    title: objectTitle(ref, options.defaultSchema),
    object: ref,
    view: options.view ?? "data",
    ...(options.initial ? { initial: options.initial } : {}),
  });
}

/** Opens `ref` filtered to rows where `column` equals `value`. */
export async function openFilteredTab(
  session: Pick<WorkbenchSession, "id" | "engine" | "database">,
  ref: ObjectRef,
  column: string,
  value: Cell,
  defaultSchema?: string,
): Promise<void> {
  const details = await fetchTableDetails(session, ref);
  const index = details.columns.findIndex((c) => c.name === column);
  if (index < 0)
    throw new Error(i18n.t("database.table.data.columnMissing", { column, table: ref.name }));
  openObjectTab(session.id, ref, {
    defaultSchema,
    initial: { filters: [filterForValue(index, value, "=")] },
  });
}

export interface Reference {
  ref: ObjectRef;
  /** Column in the other table. */
  column: string;
  foreignKey: ForeignKeyInfo;
}

/** The row this column points to through an outgoing foreign key. */
export function outgoingReference(details: TableDetails, column: number): Reference | null {
  const name = details.columns[column]?.name;
  const fk = details.foreignKeys.find((f) => f.columns.includes(name));
  if (!name || !fk) return null;
  const target = fk.refColumns[fk.columns.indexOf(name)];
  return target ? { ref: tableRef(fk.refSchema, fk.refTable), column: target, foreignKey: fk } : null;
}

/** Tables whose foreign keys point at this column. */
export function incomingReferences(details: TableDetails, column: number): Reference[] {
  const name = details.columns[column]?.name;
  if (!name) return [];
  return details.referencedBy.flatMap((fk) => {
    const position = fk.refColumns.indexOf(name);
    return position < 0 ? [] : [{ ref: tableRef(fk.schema, fk.table), column: fk.columns[position], foreignKey: fk }];
  });
}
