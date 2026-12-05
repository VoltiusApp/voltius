import type { ReactNode } from "react";
import { Icon } from "@iconify/react";
import { useTranslation } from "react-i18next";
import { backendErrorCode, describeError } from "@/services/backendErrors";
import type { DbImportProgress } from "@/services/database";
import type { ImportState } from "@/stores/databaseImportStore";
import { ToolbarButton } from "@/components/shared/ToolbarButton";
import { formatNumber } from "@/utils/localeFormat";
import { SMALL_BUTTON } from "./ImportFile";

export function ImportProgress({ progress, onCancel }: { progress: DbImportProgress | null; onCancel: () => void }) {
  const { t } = useTranslation();
  const rows = progress?.rows ?? 0;
  const percent = progress && progress.size > 0 ? Math.min(100, Math.round((progress.bytes / progress.size) * 100)) : 0;
  return (
    <div role="status" className="flex items-center gap-3">
      <div className="flex-1 h-1.5 rounded-full overflow-hidden bg-(--t-bg-input)" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent}>
        <div className="h-full bg-(--t-accent) transition-[width]" style={{ width: `${percent}%` }} />
      </div>
      <span className="shrink-0 text-xs tabular-nums text-(--t-text-secondary)">{t("database.import.rows", { count: rows, n: formatNumber(rows) })}</span>
      <ToolbarButton icon="lucide:square" iconSize={14} className={SMALL_BUTTON} label={t("common.action.cancel")} onClick={onCancel} />
    </div>
  );
}

export function ImportOutcome({ state, onOpen, retry }: { state: ImportState; onOpen: () => void; retry: ReactNode }) {
  const { t } = useTranslation();
  const { summary, error } = state;
  if (state.phase === "done" && summary) {
    const values = {
      count: summary.rows,
      n: formatNumber(summary.rows),
      seconds: formatNumber(summary.elapsedMs / 1000, { minimumFractionDigits: 1, maximumFractionDigits: 1 }),
      replaced: formatNumber(summary.replaced ?? 0),
    };
    return (
      <div role="status" className="flex flex-wrap items-center gap-3">
        <Icon icon="lucide:circle-check" width={16} className="shrink-0 text-(--t-status-connected)" />
        <span className="flex-1 min-w-0 text-sm tabular-nums text-(--t-text-primary)">
          {t(summary.replaced === null ? "database.import.done" : "database.import.doneReplaced", values)}
        </span>
        <ToolbarButton icon="lucide:table-2" iconSize={14} className={SMALL_BUTTON} label={t("database.export.openTable")} onClick={onOpen} />
      </div>
    );
  }
  if (state.phase !== "failed" || !error) return null;
  const cancelled = backendErrorCode(error) === "db-cancelled";
  return (
    <div role="alert" className="flex flex-wrap items-center gap-3">
      <Icon
        icon={cancelled ? "lucide:circle-slash" : "lucide:circle-alert"}
        width={16}
        className={`shrink-0 ${cancelled ? "text-(--t-text-dim)" : "text-(--t-status-error)"}`}
      />
      <div className="flex-1 min-w-0">
        <p className={`text-sm wrap-break-word ${cancelled ? "text-(--t-text-primary)" : "text-(--t-status-error)"}`}>
          {cancelled ? t("database.import.cancelled") : describeError(error, t)}
        </p>
        <p className="text-xs text-(--t-text-dim)">{t("database.import.unchanged")}</p>
      </div>
      {retry}
    </div>
  );
}
