import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import type { DbCopyMode, DbCopySummary } from "@/services/database";
import { backendErrorCode } from "@/services/backendErrors";
import type { CopyProgress, CopyState } from "@/stores/databaseCopyStore";
import { ToolbarButton } from "@/components/shared/ToolbarButton";
import { formatSize } from "@/components/filetransfer/SFTPTypes";
import { formatNumber } from "@/utils/localeFormat";
import { NO_WRITE_EFFECTS, afterStop } from "@/lib/database/writeEffects";
import { SMALL_BUTTON, ToolRunButton } from "../shared/ToolFrame";
import { ToolFooter, ToolProgress, elapsedSeconds, percentOf } from "../shared/ToolOutcome";
import { copyText, refusalOf } from "./copyText";

export function CopyProgressBar({ progress, waiting, names, onCancel }: {
  progress: CopyProgress | null;
  waiting: string | null;
  names: { source: string; target: string };
  onCancel: () => void;
}) {
  const { t } = useTranslation();
  const rows = progress?.rows ?? 0;
  const read = progress?.read;
  let label = t("database.copy.copying");
  if (progress?.phase === "read") {
    label = t("database.copy.reading", { count: rows, n: formatNumber(rows), size: formatSize(progress.bytes ?? 0), name: names.source });
  } else if (progress?.phase === "write") {
    const total = read?.rows ?? rows;
    label = t("database.copy.writing", { count: total, n: formatNumber(rows), total: formatNumber(total), name: names.target });
  }
  const writing = progress?.phase === "write" && read ? percentOf(progress.bytes ?? 0, read.bytes) : null;
  return <ToolProgress percent={waiting ? null : writing} label={waiting ?? label} onCancel={onCancel} />;
}

const DONE: Record<DbCopyMode, string> = { create: "doneCreated", append: "done", replace: "doneReplaced" };

function doneText(t: TFunction, summary: DbCopySummary, table: string) {
  const values = {
    count: summary.rows,
    n: formatNumber(summary.rows),
    table,
    seconds: elapsedSeconds(summary.elapsedMs),
    replaced: formatNumber(summary.replaced ?? 0),
  };
  const key = summary.mode === "replace" && summary.replaced === null ? "doneReplacedAll" : DONE[summary.mode];
  return t(`database.copy.${key}`, values);
}

export function CopyFooter({ state, mobile, blocked, runLabel, table, progress, onRun, onOpen }: {
  state: CopyState;
  mobile: boolean;
  blocked: string | null;
  runLabel: string;
  table: string;
  progress: ReactNode;
  onRun: () => void;
  onOpen: () => void;
}) {
  const { t } = useTranslation();
  const kept = backendErrorCode(state.error) === "db-copy-table-kept";
  const refusal = refusalOf(state.error);
  return (
    <ToolFooter
      state={state}
      mobile={mobile}
      blocked={blocked}
      progress={progress}
      run={(label, icon) => <ToolRunButton data-copy-run label={label} icon={icon} blocked={blocked} mobile={mobile} onRun={onRun} />}
      idle={{ label: runLabel, icon: "lucide:copy" }}
      cancelled={t("database.copy.cancelled")}
      failure={refusal ? copyText(t, "refused", refusal) : undefined}
      note={kept ? undefined : afterStop(t, refusal ? NO_WRITE_EFFECTS : state.effects, t("database.copy.unchanged"))}
      done={state.summary && {
        text: doneText(t, state.summary, table),
        action: (
          <ToolbarButton data-copy-open icon="lucide:table-2" iconSize={14} className={SMALL_BUTTON} label={t("database.copy.openTarget")} onClick={onOpen} />
        ),
      }}
    />
  );
}
