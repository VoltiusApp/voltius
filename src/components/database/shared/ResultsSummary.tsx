import { useTranslation } from "react-i18next";
import type { DbResult } from "@/stores/databaseStore";
import { formatNumber } from "@/utils/localeFormat";

export function ResultsSummary({ result, shown, className = "text-xs text-(--t-text-secondary) tabular-nums" }: {
  result: DbResult; shown: number; className?: string;
}) {
  const { t } = useTranslation();
  const total = result.rows.length;
  const affected = result.summary?.rows_affected;
  let count: string;
  if (result.columns) {
    count = shown === total
      ? t("database.workspace.results.rows", { count: total, n: formatNumber(total) })
      : t("database.workspace.results.filteredRows", { count: total, n: formatNumber(total), shown: formatNumber(shown) });
  } else {
    count = affected == null
      ? t("database.workspace.results.executed")
      : t("database.workspace.results.affected", { count: affected, n: formatNumber(affected) });
  }
  const parts = [count, result.summary && t("database.workspace.results.elapsed", { ms: formatNumber(result.summary.elapsed_ms) })];
  return <span className={className}>{parts.filter(Boolean).join(" · ")}</span>;
}
