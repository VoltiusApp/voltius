import { Icon } from "@iconify/react";
import { useTranslation } from "react-i18next";
import type { DbCopyColumn, DbCopyNote } from "@/services/database";
import { describeError } from "@/services/backendErrors";
import { ToolbarButton } from "@/components/shared/ToolbarButton";
import type { CopyPreview } from "@/stores/databaseCopyStore";
import { formatList } from "@/utils/localeFormat";
import { EmptyNote } from "../../shared/ResultStates";
import { CODE_BLOCK, SMALL_BUTTON, ToolNote, WarnLine } from "../shared/ToolFrame";
import { copyText } from "./copyText";

const REACHES_BEYOND: ReadonlySet<DbCopyNote["kind"]> = new Set(["deleteCascades", "notTransactional"]);

function ColumnName({ name, type }: { name: string; type: string }) {
  return (
    <span className="min-w-0">
      <span className="block truncate text-sm text-(--t-text-primary)" title={name}>{name}</span>
      <span className="block truncate text-xs font-mono text-(--t-text-dim)" title={type}>{type}</span>
    </span>
  );
}

function CopyColumns({ columns, mobile }: { columns: DbCopyColumn[]; mobile: boolean }) {
  const { t } = useTranslation();
  const pair = mobile ? "flex flex-col gap-1" : "grid grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-center gap-2";
  return (
    <ul data-copy-columns className={mobile ? "flex flex-col gap-2 p-2" : "flex flex-col"}>
      {!mobile && (
        <li aria-hidden className={`${pair} px-3 py-1.5 border-b border-b-(--t-border) text-xs font-semibold text-(--t-text-secondary)`}>
          <span>{t("database.diff.source")}</span>
          <span className="w-3" />
          <span>{t("database.diff.target")}</span>
        </li>
      )}
      {columns.map((column) => (
        <li
          key={column.source}
          data-copy-column={column.source}
          className={mobile ? "p-2.5 rounded-md border border-(--t-border)" : "px-3 py-2 border-b border-b-(--t-border) last:border-b-0"}
        >
          <div className={pair}>
            <ColumnName name={column.source} type={column.sourceType} />
            <Icon icon={mobile ? "lucide:arrow-down" : "lucide:arrow-right"} width={12} className="shrink-0 text-(--t-text-dim)" />
            <ColumnName name={column.target} type={column.targetType} />
          </div>
          {column.notes.map((note, i) => (
            <WarnLine key={i} data-copy-column-note={note.kind} className="mt-1">{copyText(t, "note", note)}</WarnLine>
          ))}
        </li>
      ))}
    </ul>
  );
}

export function CopyPlan({ preview, empty, mobile, onPlanAgain }: {
  preview: CopyPreview | null; empty: string; mobile: boolean; onPlanAgain: () => void;
}) {
  const { t } = useTranslation();
  if (preview?.error) {
    return (
      <div data-copy-plan-error className="flex flex-col items-start gap-2 px-3 py-3">
        <p role="alert" className="text-sm wrap-break-word text-(--t-status-error)">{describeError(preview.error, t)}</p>
        <ToolbarButton data-copy-plan-again icon="lucide:rotate-ccw" iconSize={14} className={SMALL_BUTTON} label={t("database.copy.planAgain")} onClick={onPlanAgain} />
      </div>
    );
  }
  const plan = preview?.plan;
  if (!plan) return <div className="py-3"><EmptyNote>{empty}</EmptyNote></div>;
  return (
    <div data-copy-plan={plan.mode} className="flex-1 min-h-0 overflow-y-auto">
      {plan.refused && <ToolNote warn data-copy-refused={plan.refused.kind}>{copyText(t, "refused", plan.refused)}</ToolNote>}
      <CopyColumns columns={plan.columns} mobile={mobile} />
      {plan.skipped.length > 0 && (
        <ToolNote warn data-copy-skipped>
          {t("database.copy.skipped", { count: plan.skipped.length, columns: formatList(plan.skipped) })}
        </ToolNote>
      )}
      {plan.notes.map((note, i) => (
        <ToolNote key={i} warn={REACHES_BEYOND.has(note.kind)} data-copy-note={note.kind}>{copyText(t, "note", note)}</ToolNote>
      ))}
      {plan.create && (
        <div className="py-2 border-t border-t-(--t-border)">
          <h4 className="px-3 pb-1.5 text-xs font-semibold text-(--t-text-secondary)">{t("database.copy.createScript")}</h4>
          <pre data-copy-create className={CODE_BLOCK}>{plan.create}</pre>
        </div>
      )}
    </div>
  );
}
