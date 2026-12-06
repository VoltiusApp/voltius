import { Icon } from "@iconify/react";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import type { DbTableExportFormat, DbValue } from "@/services/database";
import { isBusy, useDatabaseStore, type DbQueryTab, type DbResult, type DbSessionState } from "@/stores/databaseStore";
import {
  EXPORT_FORMAT, RESULT_EXPORT_FORMATS, TABLE_EXPORT_FORMATS, hasBytePreviews, hasTextPreviews, type ResultExportFormat,
} from "@/lib/database/export";
import type { TableRef } from "@/lib/database/sql";
import { formatNumber } from "@/utils/localeFormat";
import type { ContextMenuItem } from "@/components/shared/ContextMenu";

export interface ActionChoice { key: string; label: string; icon: string; disabledReason?: string; danger?: boolean; divider?: boolean; run: () => void }

export const menuItems = (choices: ActionChoice[]): ContextMenuItem[] =>
  choices.map((c) => ({ label: c.label, icon: c.icon, disabledReason: c.disabledReason, danger: c.danger, divider: c.divider, onClick: c.run }));

/** Text previews can't be completed without a primary key to find their rows by. */
export const keepsPreviews = (tab: DbQueryTab, rows: readonly DbValue[][]) => !tab.browse?.key.length && hasTextPreviews(rows);

export function resultsExportHeader(t: TFunction, tab: DbQueryTab, result: DbResult) {
  const n = result.rows.length;
  const notes = [
    result.summary?.truncated && t("database.export.truncated"),
    hasBytePreviews(result.rows) && t("database.export.bytePreview"),
    keepsPreviews(tab, result.rows) && t("database.table.previewsKept"),
  ];
  return {
    title: t("database.export.resultsTitle", { count: n, n: formatNumber(n) }),
    note: notes.filter(Boolean).join(" ") || undefined,
  };
}

export function useResultsExportChoices(sessionId: string): ActionChoice[] {
  const exportResults = useDatabaseStore((s) => s.exportResults);
  return RESULT_EXPORT_FORMATS.map((format: ResultExportFormat) => ({
    key: format,
    label: EXPORT_FORMAT[format].label,
    icon: "lucide:file-down",
    run: () => void exportResults(sessionId, format),
  }));
}

/** Why the connection can't take on a query or export now. */
export function busyReason(t: TFunction, session: DbSessionState | undefined, connected: boolean): string | undefined {
  if (!connected) return t("database.workspace.status.disconnected");
  return !session || isBusy(session) ? t("database.export.busy") : undefined;
}

export function useTableExportChoices(
  sessionId: string, session: DbSessionState | undefined, connected: boolean,
): (ref: TableRef, database: string | null) => ActionChoice[] {
  const { t } = useTranslation();
  const exportTable = useDatabaseStore((s) => s.exportTable);
  const disabledReason = busyReason(t, session, connected);
  return (ref, database) => TABLE_EXPORT_FORMATS.map((format: DbTableExportFormat) => ({
    key: format,
    label: t("database.export.tableAs", { format: EXPORT_FORMAT[format].label }),
    icon: "lucide:file-down",
    disabledReason,
    run: () => void exportTable(sessionId, ref, format, database),
  }));
}

export function TableExportStrip({ sessionId, session, className = "" }: { sessionId: string; session: DbSessionState; className?: string }) {
  const { t } = useTranslation();
  const cancelExport = useDatabaseStore((s) => s.cancelExport);
  const running = session.tableExport;
  if (!running) return null;
  return (
    <div role="status" data-db-table-export className={`flex items-center gap-2 shrink-0 ${className}`}>
      <Icon icon="lucide:loader-circle" width={14} className="shrink-0 animate-spin text-(--t-accent)" />
      <span className="flex-1 min-w-0 truncate text-xs tabular-nums text-(--t-text-secondary)">
        {t("database.export.running", { table: running.table, count: running.rows, n: formatNumber(running.rows) })}
      </span>
      <button type="button" className="shrink-0 text-xs font-medium text-(--t-accent) hover:underline" onClick={() => void cancelExport(sessionId)}>
        {t("common.action.cancel")}
      </button>
    </div>
  );
}
