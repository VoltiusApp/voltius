import { useEffect, useMemo, type ReactNode } from "react";
import { Icon } from "@iconify/react";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import type { DbSort, DbValue } from "@/services/database";
import {
  TABLE_CHUNK_ROWS, TABLE_ROW_CAP, atRowCap, isRunning, nextSort, schemaOf, useDatabaseStore, type DbQueryTab,
} from "@/stores/databaseStore";
import { formatNumber } from "@/utils/localeFormat";
import { ResultsSummary } from "./ResultsSummary";
import { columnMarks, resultIndex, type ColumnMark, type RowKey } from "@/lib/database/editing";
import { hasFilter } from "@/lib/database/filters";
import { describeError } from "@/services/backendErrors";

export interface GridSort { value: DbSort | null; onSort: (column: string) => void }

type Range = { startIndex: number; endIndex: number } | null;

/** About one screen of rows left below the visible ones. */
export const nearEnd = (range: Range, count: number): boolean =>
  !!range && count > 0 && range.endIndex >= count - 1 - (range.endIndex - range.startIndex);

export function useNearEnd(range: Range, count: number, onNearEnd: (() => void) | undefined) {
  useEffect(() => {
    if (onNearEnd && nearEnd(range, count)) onNearEnd();
  });
}

export interface TableScroll {
  /** Props for `ResultsGrid` (and the mobile cards, which take `onNearEnd` and `footer`). */
  grid: { sort: GridSort; marks: ColumnMark[]; onNearEnd?: () => void; footer: ReactNode };
  /** Columns are sized from the first chunk, so they hold still as more rows arrive. */
  measured: (rows: DbValue[][]) => DbValue[][];
}

export const searchPlaceholderKey = (tab: DbQueryTab) => (tab.browse ? "database.table.searchLoaded" : "database.workspace.results.search");

/** A table tab's sort, paging and footer for its grid; null on a query tab. */
export function useTableScroll(sessionId: string, tab: DbQueryTab): TableScroll | null {
  const setTableBrowse = useDatabaseStore((s) => s.setTableBrowse);
  const loadMoreRows = useDatabaseStore((s) => s.loadMoreRows);
  const tree = useDatabaseStore((s) => {
    const session = s.sessions[sessionId];
    return session ? schemaOf(session, tab.database).tree : null;
  });
  const columns = tab.result?.columns;
  const marks = useMemo(
    () => (tab.table && columns ? columnMarks(tree, tab.table, columns, tab.details) : []),
    [tree, tab.table, columns, tab.details],
  );
  if (!tab.table || !tab.browse) return null;
  return {
    grid: {
      sort: { value: tab.sort, onSort: (column) => void setTableBrowse(sessionId, { sort: nextSort(tab.sort, column) }) },
      marks,
      // While searching, the shown rows are few and always near their end: loading on that would never stop.
      onNearEnd: tab.resultsFilter ? undefined : () => void loadMoreRows(sessionId, tab.id),
      footer: <TableRowsFooter sessionId={sessionId} tab={tab} />,
    },
    measured: (rows) => rows.slice(0, TABLE_CHUNK_ROWS),
  };
}

/** Loads the whole values behind a row's previews: null when it may be edited, else why not ("" when a new walk replaced it). */
export function useWholeRow(sessionId: string, tab: DbQueryTab): (key: RowKey) => Promise<string | null> {
  const { t } = useTranslation();
  const completeRows = useDatabaseStore((s) => s.completeRows);
  return async (key) => {
    const i = resultIndex(key);
    if (i === null) return null;
    try {
      const { partial, stale } = await completeRows(sessionId, tab.id, [i]);
      return stale ? "" : partial ? t("database.table.previewsKept") : null;
    } catch (e) {
      return describeError(e, t);
    }
  };
}

const FOOTER_CLASS = "flex items-center gap-2 px-5 py-3 text-xs text-(--t-text-secondary)";

export function TableRowsFooter({ sessionId, tab }: { sessionId: string; tab: DbQueryTab }) {
  const { t } = useTranslation();
  const loadMoreRows = useDatabaseStore((s) => s.loadMoreRows);
  const browse = tab.browse;
  if (!browse || !tab.result?.rows.length) return null;
  if (browse.loadingSince !== null) {
    return (
      <div className={FOOTER_CLASS} role="status" data-db-rows-footer="loading">
        <Icon icon="lucide:loader-circle" width={14} className="animate-spin text-(--t-accent)" />
        {t("database.table.loadingRows")}
      </div>
    );
  }
  if (browse.error) {
    return (
      <div className={FOOTER_CLASS} role="alert" data-db-rows-footer="error">
        <Icon icon="lucide:triangle-alert" width={14} className="text-(--t-status-warning)" />
        {t("database.table.moreFailed")}
        <button type="button" className="font-medium text-(--t-accent) hover:underline" onClick={() => void loadMoreRows(sessionId, tab.id, true)}>
          {t("common.action.retry")}
        </button>
      </div>
    );
  }
  if (browse.more && atRowCap(tab)) {
    return (
      <div className={FOOTER_CLASS} data-db-rows-footer="cap">
        <Icon icon="lucide:info" width={14} className="text-(--t-accent)" />
        {t("database.table.rowCap", { n: formatNumber(TABLE_ROW_CAP) })}
      </div>
    );
  }
  return null;
}

const compact = (n: number) => (n >= 10_000 ? formatNumber(n, { notation: "compact", maximumFractionDigits: 1 }) : formatNumber(n));

const shownEstimate = (tab: DbQueryTab): number | null => {
  const estimate = tab.browse?.estimate ?? null;
  return !hasFilter(tab.filter) && estimate !== null && estimate >= (tab.result?.rows.length ?? 0) ? estimate : null;
};

export function rowsTotal(tab: DbQueryTab, t: TFunction): string | null {
  const { browse, result } = tab;
  if (!browse || !result) return null;
  if (!browse.more) return formatNumber(result.rows.length);
  if (browse.exact !== null) return formatNumber(browse.exact);
  const estimate = shownEstimate(tab);
  return estimate === null ? null : t("database.table.approx", { n: compact(estimate) });
}

/** A table tab's loaded rows against the table's size (the catalog's estimate, or an exact count one click away),
 *  or against its matching rows when filtered; a query tab's result summary. */
export function RowsSummary({ sessionId, tab, shown, className }: {
  sessionId: string; tab: DbQueryTab; shown: number; className: string;
}) {
  const { t } = useTranslation();
  const countRows = useDatabaseStore((s) => s.countRows);
  const { browse, result } = tab;
  if (!result) return null;
  if (!browse?.more) return <ResultsSummary result={result} shown={shown} className={className} />;
  const loaded = result.rows.length;
  const filtered = hasFilter(tab.filter);
  const estimate = shownEstimate(tab);
  const count = (label: string) => (
    <button
      type="button"
      data-db-count-rows
      className="underline decoration-dotted underline-offset-2 hover:text-(--t-text-primary) disabled:no-underline"
      title={t(filtered ? "database.table.rows.countMatchesTip" : "database.table.rows.countTip")}
      disabled={isRunning(tab)}
      onClick={() => void countRows(sessionId)}
    >
      {label}
    </button>
  );
  return (
    <span className={className}>
      {t("database.table.rows.loaded", { count: loaded, n: formatNumber(loaded) })}
      {shown !== loaded && ` · ${t("database.table.rows.matching", { count: shown, n: formatNumber(shown) })}`}
      {" · "}
      {browse.exact !== null
        ? t(filtered ? "database.table.rows.matches" : "database.table.rows.exact", { count: browse.exact, n: formatNumber(browse.exact) })
        : estimate !== null
          ? count(t("database.table.rows.estimate", { count: estimate, n: compact(estimate) }))
          : count(t(filtered ? "database.table.rows.countMatches" : "database.table.rows.count"))}
    </span>
  );
}
