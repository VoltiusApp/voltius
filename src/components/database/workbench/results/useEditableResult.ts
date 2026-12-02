// Whether a result grid may edit rows in place, and the column metadata to
// show. Looks the source table up in the catalog cache (outside any queue
// task) and maps the result columns onto it.
import { useEffect, useMemo, useState } from "react";
import type { GridTable } from "@/lib/database/gridEdits";
import type { ResultSet } from "@/lib/database/types";
import type { GridColumn } from "@/components/database/grid/DataGrid";
import { fetchAllColumns, fetchSchemas, fetchTableDetails } from "@/stores/databaseCatalogStore";
import type { WorkbenchSession } from "@/stores/databaseWorkbenchStore";
import {
  editableTableFor,
  resolveSource,
  simpleSelectSource,
  type ReadOnlyReason,
} from "../query/editableResult";
import { gridSets, type ExecutedResult } from "./executedResult";

export type EditState =
  | { status: "checking"; columns: GridColumn[] }
  | { status: "readonly"; reason: ReadOnlyReason; columns: GridColumn[]; table?: string }
  | { status: "editable"; table: GridTable; columns: GridColumn[] };

export function plainColumns(set: ResultSet): GridColumn[] {
  return set.columns.map((name) => ({ name, type: "", writable: false }));
}

type Session = Pick<WorkbenchSession, "id" | "engine" | "database" | "writable">;

async function inspect(session: Session, result: ExecutedResult, set: ResultSet): Promise<EditState> {
  const plain = plainColumns(set);
  const source = simpleSelectSource(session.engine, result.statement);
  if (!source) return { status: "readonly", reason: "statement", columns: plain };
  const [catalog, schemas] = await Promise.all([
    fetchAllColumns(session).catch(() => ({}) as Record<string, string[]>),
    fetchSchemas(session).catch(() => []),
  ]);
  const defaultSchema = schemas.find((s) => s.isDefault)?.name ?? null;
  const ref = resolveSource(source, Object.keys(catalog), defaultSchema);
  if (!ref) return { status: "readonly", reason: "metadata", columns: plain, table: source.name };
  try {
    const details = await fetchTableDetails(session, { ...ref, kind: "table" });
    const mapping = editableTableFor(details, set.columns, session.writable);
    const columns = mapping.columns ?? plain;
    return mapping.editable
      ? { status: "editable", table: mapping.table, columns }
      : { status: "readonly", reason: mapping.reason, columns, table: ref.name };
  } catch {
    // Views, synonyms or missing privileges: the result stays read-only.
    return { status: "readonly", reason: "metadata", columns: plain, table: ref.name };
  }
}

export function useEditableResult(session: Session, result: ExecutedResult, set: ResultSet): EditState {
  const eligible = result.kind === "query" && !result.error && gridSets(result).length === 1;
  const [state, setState] = useState<{ key: string; value: EditState } | null>(null);
  const key = [session.id, session.writable, result.id, result.statement, set.columns.join("\u0000")].join("\u0001");

  useEffect(() => {
    if (!eligible) return;
    let live = true;
    void inspect(session, result, set).then((value) => {
      if (live) setState({ key, value });
    });
    return () => {
      live = false;
    };
    // `key` covers the inputs that change the outcome.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, eligible]);

  const plain = useMemo(() => plainColumns(set), [set]);
  if (!eligible) return { status: "readonly", reason: "statement", columns: plain };
  if (!state || state.key !== key) return { status: "checking", columns: plain };
  return state.value;
}
