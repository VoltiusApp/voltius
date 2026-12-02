// Executes an import: converts every row first (so bad data fails before
// anything is written), optionally truncates, then inserts batch by batch.
// Each batch is its own queued task, so other tabs can run in between and
// Cancel stops after the current batch.
import i18n from "@/i18n";
import { applyEdits } from "@/lib/database/client";
import type { TableInfo } from "@/lib/database/catalog";
import { qualifiedName, tableActionStatements } from "@/lib/database/metadata";
import { importEdits, type ColumnMapping, type ParsedImport } from "@/lib/database/transfer";
import type { ObjectRef } from "@/lib/database/types";
import { findSession, type WorkbenchSession } from "@/stores/databaseWorkbenchStore";
import { beforeExecute, track } from "../../sessionActions";
import { errorMessage, executeStatements } from "../toolActions";
import type { TaskContext } from "../useToolTask";
import { batchRanges, nullToken, type ImportOptions } from "./importModel";

export interface ImportSummary {
  inserted: number;
  total: number;
  batches: number;
  cancelled: boolean;
  truncated: boolean;
  elapsedMs: number;
  /** The rows sit in the user's open transaction and still need a commit. */
  pendingCommit: boolean;
}

const yieldToUi = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

function rowRange(start: number, end: number) {
  return i18n.t("database.tools.import.rowRange", { from: start + 1, to: end });
}

/** Converts all rows without writing; throws naming the first failing range. */
async function validate(data: ParsedImport, table: TableInfo, mapping: ColumnMapping[], token: string | null, size: number, ctx: TaskContext) {
  const ranges = batchRanges(data.rows.length, size);
  for (const [i, { start, end }] of ranges.entries()) {
    if (ctx.signal.aborted) return false;
    try {
      importEdits({ header: data.header, rows: data.rows.slice(start, end) }, table, mapping, token);
    } catch (e) {
      throw new Error(i18n.t("database.tools.import.invalidRows", { range: rowRange(start, end), error: errorMessage(e) }));
    }
    ctx.report({ value: (i + 1) / ranges.length, label: i18n.t("database.tools.import.validating") });
    if (i % 20 === 19) await yieldToUi();
  }
  return true;
}

export async function runImport(
  session: WorkbenchSession,
  ref: ObjectRef,
  table: TableInfo,
  data: ParsedImport,
  mapping: ColumnMapping[],
  options: ImportOptions,
  ctx: TaskContext,
): Promise<ImportSummary> {
  const started = performance.now();
  const token = nullToken(options);
  const ranges = batchRanges(data.rows.length, options.batchSize);
  const summary: ImportSummary = {
    inserted: 0, total: data.rows.length, batches: 0, cancelled: false, truncated: false, elapsedMs: 0, pendingCommit: false,
  };
  const finish = () => {
    summary.elapsedMs = Math.round(performance.now() - started);
    summary.pendingCommit = findSession(session.id)?.transaction.open ?? false;
    return summary;
  };

  if (!(await validate(data, table, mapping, token, options.batchSize, ctx))) {
    summary.cancelled = true;
    return finish();
  }
  const label = i18n.t("database.tools.import.title");
  if (options.truncate) {
    const result = await executeStatements(session, label, tableActionStatements(session.engine, ref, { kind: "truncate" }));
    if (result.failures.length) throw new Error(result.failures[0].error);
    summary.truncated = true;
  }
  const target = qualifiedName(session.engine, ref);
  for (const { start, end } of ranges) {
    if (ctx.signal.aborted) {
      summary.cancelled = true;
      break;
    }
    const edits = importEdits({ header: data.header, rows: data.rows.slice(start, end) }, table, mapping, token);
    try {
      await track(session, label, async () => {
        await beforeExecute(session.id, `INSERT INTO ${target} DEFAULT VALUES`);
        await applyEdits(session, table, edits, findSession(session.id)?.transaction.open ?? false);
        return edits.length;
      }, (n) => n);
    } catch (e) {
      throw new Error(
        i18n.t("database.tools.import.batchFailed", { range: rowRange(start, end), inserted: summary.inserted, error: errorMessage(e) }),
      );
    }
    summary.inserted += edits.length;
    summary.batches += 1;
    ctx.report({
      value: end / data.rows.length,
      label: i18n.t("database.tools.import.inserting"),
      detail: `${end.toLocaleString()} / ${data.rows.length.toLocaleString()}`,
    });
  }
  return finish();
}
