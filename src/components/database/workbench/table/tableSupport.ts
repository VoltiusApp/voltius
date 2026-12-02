// Non-visual helpers shared by the table tab views: DDL execution through the
// session queue, grid column mapping and the read-only decision. Toasts use
// results/notify.
import i18n from "@/i18n";
import type { DbObject, ObjectRef, TableDetails } from "@/lib/database/types";
import type { GridColumn } from "@/components/database/grid/types";
import type { WorkbenchSession } from "@/stores/databaseWorkbenchStore";
import { writeClipboard } from "@/utils/clipboard";
import { notify } from "../results/notify";
import { runDdl } from "../sessionActions";

export function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Copies text and confirms (or reports the failure) with a toast. */
export async function copyText(text: string): Promise<void> {
  try {
    await writeClipboard(text);
    notify(i18n.t("database.shared.copied"));
  } catch (error) {
    notify(errorText(error), "error");
  }
}

/** Locale-formatted count, e.g. 12,345. */
export function formatCount(value: number): string {
  return new Intl.NumberFormat(i18n.language).format(value);
}

/** Runs designer/table-action DDL atomically where the engine allows it (see runDdl). */
export function runStatements(
  session: Pick<WorkbenchSession, "id" | "engine">,
  label: string,
  statements: readonly string[],
): Promise<void> {
  return runDdl(session, label, statements);
}

/** "schema.name" for display (not SQL). */
export function displayName(ref: Pick<ObjectRef, "schema" | "name">): string {
  return ref.schema ? ref.schema + "." + ref.name : ref.name;
}

export type ReadOnlyReason = "session" | "view" | "noPrimaryKey" | "notEditable";

/** Why grid editing is off, or null when the table is editable. */
export function readOnlyReason(
  session: Pick<WorkbenchSession, "writable">,
  details: TableDetails,
  object: Pick<DbObject, "editable"> | undefined,
): ReadOnlyReason | null {
  if (!session.writable) return "session";
  if (details.ref.kind !== "table") return "view";
  if (object && !object.editable) return "notEditable";
  if (!details.primaryKey.length) return "noPrimaryKey";
  return null;
}

/** Grid column metadata from the table structure, FK targets resolved per column. */
export function gridColumns(details: TableDetails, editable: boolean): GridColumn[] {
  return details.columns.map((column) => {
    const fk = details.foreignKeys.find((f) => f.columns.includes(column.name));
    const position = fk ? fk.columns.indexOf(column.name) : -1;
    return {
      name: column.name,
      type: column.type,
      writable: editable && column.writable,
      nullable: column.nullable,
      primaryKeyOrdinal: column.primaryKeyOrdinal,
      comment: column.comment,
      ...(fk && fk.refColumns[position]
        ? { foreignKey: { schema: fk.refSchema, table: fk.refTable, column: fk.refColumns[position] } }
        : {}),
    };
  });
}

export function isProduction(session: Pick<WorkbenchSession, "environment">): boolean {
  return session.environment === "production";
}
