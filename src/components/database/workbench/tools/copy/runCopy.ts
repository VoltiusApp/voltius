// Copy-table execution: optionally create the target table, then stream rows
// page by page from the source (queued per statement) into transactional
// insert batches on the target (one queued task per batch).
import i18n from "@/i18n";
import { applyEdits } from "@/lib/database/client";
import { tableInfoFromDetails } from "@/lib/database/catalog";
import { createTableStatement, qualifiedName } from "@/lib/database/metadata";
import { contextFor } from "@/lib/database/sessionQueue";
import { copyTableRows, type ColumnMapping } from "@/lib/database/transfer";
import type { ColumnDraft, DatabaseEngine, TableDetails } from "@/lib/database/types";
import { fetchTableDetails, invalidateCatalog } from "@/stores/databaseCatalogStore";
import { findSession, type WorkbenchSession } from "@/stores/databaseWorkbenchStore";
import { beforeExecute, track } from "../../sessionActions";
import { executeStatements } from "../toolActions";
import type { TaskContext } from "../useToolTask";
import { copyProgress, createChanges, identityMapping } from "./copyModel";

export interface CopyRequest {
  source: WorkbenchSession;
  sourceDetails: TableDetails;
  target: WorkbenchSession;
  targetSchema: string;
  targetName: string;
  /** Set when the target table must be created first. */
  create: ColumnDraft[] | null;
  /** Ignored when `create` is set (identity mapping). */
  mapping: ColumnMapping[];
}

export interface CopySummary {
  rows: number;
  created: boolean;
  cancelled: boolean;
  elapsedMs: number;
  pendingCommit: boolean;
}

/** CREATE statements for a new target table; shown in the confirmation and executed as is. */
export function createTargetSql(engine: DatabaseEngine, schema: string, name: string, drafts: ColumnDraft[]): string[] {
  return createTableStatement(engine, schema, name, createChanges(drafts));
}

async function createTarget(request: CopyRequest, drafts: ColumnDraft[]): Promise<void> {
  const { target, targetSchema, targetName } = request;
  const sql = createTargetSql(target.engine, targetSchema, targetName, drafts);
  const result = await executeStatements(target, i18n.t("database.tools.copy.creating"), sql);
  if (result.failures.length) throw new Error(result.failures[0].error);
  invalidateCatalog(target.id, targetSchema);
}

export async function runCopy(request: CopyRequest, ctx: TaskContext): Promise<CopySummary> {
  const started = performance.now();
  const { source, sourceDetails, target, targetSchema, targetName } = request;
  if (request.create) {
    ctx.report({ value: null, label: i18n.t("database.tools.copy.creating") });
    await createTarget(request, request.create);
  }
  const targetDetails = await fetchTableDetails(target, { schema: targetSchema, name: targetName, kind: "table" });
  const sourceTable = tableInfoFromDetails(sourceDetails, false);
  const targetTable = tableInfoFromDetails(targetDetails, true);
  const mapping = request.create ? identityMapping(sourceDetails.columns.length) : request.mapping;
  const qualified = qualifiedName(target.engine, { schema: targetSchema, name: targetName });
  const label = i18n.t("database.tools.copy.title");

  const applyRows = (edits: Parameters<typeof applyEdits>[2]) =>
    track(target, label, async () => {
      await beforeExecute(target.id, `INSERT INTO ${qualified} DEFAULT VALUES`);
      await applyEdits(target, targetTable, edits, findSession(target.id)?.transaction.open ?? false);
      return edits.length;
    }, (n) => n).then(() => undefined);

  const rows = await copyTableRows(
    contextFor(source),
    sourceTable,
    targetTable,
    mapping,
    applyRows,
    (p) =>
      ctx.report({
        value: copyProgress(p.rows, sourceDetails.rowEstimate),
        label: i18n.t("database.tools.copy.copying", { table: p.table }),
        detail: p.rows.toLocaleString(),
      }),
    ctx.signal,
  );
  return {
    rows,
    created: !!request.create,
    cancelled: ctx.signal.aborted,
    elapsedMs: Math.round(performance.now() - started),
    pendingCommit: findSession(target.id)?.transaction.open ?? false,
  };
}
