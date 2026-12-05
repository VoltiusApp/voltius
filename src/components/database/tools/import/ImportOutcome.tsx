import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import type { DbImportProgress, DbWriteEffects } from "@/services/database";
import type { ImportState } from "@/stores/databaseImportStore";
import { ToolbarButton } from "@/components/shared/ToolbarButton";
import { formatNumber } from "@/utils/localeFormat";
import { afterStop } from "@/lib/database/writeEffects";
import { SMALL_BUTTON } from "../shared/ToolFrame";
import { ToolDone, ToolFailed, ToolProgress, elapsedSeconds, percentOf } from "../shared/ToolOutcome";

export function ImportProgress({ progress, onCancel }: { progress: DbImportProgress | null; onCancel: () => void }) {
  const { t } = useTranslation();
  const rows = progress?.rows ?? 0;
  return (
    <ToolProgress
      percent={progress ? percentOf(progress.bytes, progress.size) : 0}
      label={t("database.import.rows", { count: rows, n: formatNumber(rows) })}
      onCancel={onCancel}
    />
  );
}

export function ImportOutcome({ state, effects, onOpen, retry }: {
  state: ImportState; effects: DbWriteEffects; onOpen: () => void; retry: ReactNode;
}) {
  const { t } = useTranslation();
  const { summary, error } = state;
  if (state.phase === "done" && summary) {
    const values = {
      count: summary.rows,
      n: formatNumber(summary.rows),
      seconds: elapsedSeconds(summary.elapsedMs),
      replaced: formatNumber(summary.replaced ?? 0),
    };
    return (
      <ToolDone action={<ToolbarButton icon="lucide:table-2" iconSize={14} className={SMALL_BUTTON} label={t("database.export.openTable")} onClick={onOpen} />}>
        {t(summary.replaced === null ? "database.import.done" : "database.import.doneReplaced", values)}
      </ToolDone>
    );
  }
  if (state.phase !== "failed" || !error) return null;
  return <ToolFailed error={error} cancelled={t("database.import.cancelled")} note={afterStop(t, effects, t("database.import.unchanged"))} retry={retry} />;
}
