// Wizard chrome: step indicator, navigation footer and the run/summary page.
import { Icon } from "@iconify/react";
import { useTranslation } from "react-i18next";
import { Badge, InlineNotice } from "../controls";
import { ToolButton } from "../../results/ToolButton";
import { ProgressBar } from "../ProgressBar";
import type { ToolTask } from "../useToolTask";
import type { ImportStep } from "./importModel";
import type { ImportSummary } from "./runImport";
import { modKey } from "../keys";

export function Stepper({
  steps, current, onPick,
}: {
  steps: ImportStep[];
  current: ImportStep;
  onPick: (step: ImportStep) => void;
}) {
  const { t } = useTranslation();
  const index = steps.indexOf(current);
  return (
    <ol className="flex flex-wrap items-center gap-1" aria-label={t("database.tools.import.steps")}>
      {steps.map((step, i) => {
        const done = i < index;
        const active = i === index;
        return (
          <li key={step} className="flex items-center gap-1">
            {i > 0 && <Icon icon="lucide:chevron-right" width={12} className="text-(--t-text-muted)" />}
            <button
              type="button"
              aria-current={active ? "step" : undefined}
              disabled={!done}
              onClick={() => onPick(step)}
              className={`inline-flex items-center gap-1.5 px-2 h-[1.6rem] rounded-md text-xs font-medium ${active ? "bg-(--t-accent) text-(--t-on-accent)" : done ? "text-(--t-text-primary) hover:bg-(--t-bg-card-hover)" : "text-(--t-text-dim)"}`}
            >
              <span className="tabular-nums">{done ? <Icon icon="lucide:check" width={12} /> : i + 1}</span>
              {t(`database.tools.import.stepNames.${step}`)}
            </button>
          </li>
        );
      })}
    </ol>
  );
}

export function ImportFooter({
  canBack, canNext, isLast, rows, onBack, onNext,
}: {
  canBack: boolean;
  canNext: boolean;
  isLast: boolean;
  rows: number;
  onBack: () => void;
  onNext: () => void;
}) {
  const { t } = useTranslation();
  return (
    <div className="flex items-center justify-end gap-2 px-4 py-2 border-t border-(--t-border) bg-(--t-bg-toolbar)">
      <ToolButton icon="lucide:arrow-left" label={t("database.tools.common.back")} text={t("database.tools.common.back")} shortcut="Alt+Backspace" onClick={onBack} disabled={!canBack} />
      <ToolButton
        icon={isLast ? "lucide:upload" : "lucide:arrow-right"}
        tone="accent"
        label={isLast ? t("database.tools.import.importRows", { count: rows }) : t("database.tools.common.next")} text={isLast ? t("database.tools.import.importRows", { count: rows }) : t("database.tools.common.next")}
        shortcut={modKey("Enter")}
        onClick={onNext}
        disabled={!canNext}
      />
    </div>
  );
}

export function ImportResult({
  task, onRestart,
}: {
  task: ToolTask<ImportSummary>;
  onRestart: () => void;
}) {
  const { t } = useTranslation();
  const summary = task.result;
  if (task.running)
    return (
      <div className="max-w-xl flex flex-col gap-3">
        <ProgressBar
          value={task.progress.value}
          label={task.progress.label ?? t("database.tools.import.inserting")}
          detail={task.progress.detail}
          onCancel={task.cancel}
          cancelling={task.cancelling}
        />
        <p className="text-xs text-(--t-text-dim)">{t("database.tools.import.cancelHint")}</p>
      </div>
    );
  return (
    <div className="max-w-xl flex flex-col gap-3">
      {task.error && <InlineNotice tone="error">{task.error}</InlineNotice>}
      {summary && (
        <div className="flex flex-col gap-2 rounded-lg border border-(--t-border) bg-(--t-bg-card) p-4">
          <div className="flex items-center gap-2">
            <Icon
              icon={summary.cancelled ? "lucide:circle-pause" : "lucide:circle-check"}
              width={18}
              style={{ color: summary.cancelled ? "var(--t-status-warning)" : "var(--t-status-connected)" }}
            />
            <h3 className="text-sm font-semibold text-(--t-text-bright)">
              {summary.cancelled ? t("database.tools.import.summaryCancelled") : t("database.tools.import.summaryDone")}
            </h3>
          </div>
          <div className="flex flex-wrap gap-2">
            <Badge tone="ok">{t("database.tools.import.insertedOf", { inserted: summary.inserted.toLocaleString(), total: summary.total.toLocaleString() })}</Badge>
            <Badge>{t("database.tools.import.batches", { n: summary.batches })}</Badge>
            <Badge>{t("database.tools.common.elapsed", { seconds: (summary.elapsedMs / 1000).toFixed(1) })}</Badge>
            {summary.truncated && <Badge tone="warning">{t("database.tools.import.wasTruncated")}</Badge>}
          </div>
          {summary.pendingCommit && <InlineNotice tone="warning">{t("database.tools.import.pendingCommit")}</InlineNotice>}
        </div>
      )}
      {(summary || task.error || task.status === "cancelled") && (
        <div>
          <ToolButton icon="lucide:rotate-ccw" label={t("database.tools.import.again")} text={t("database.tools.import.again")} onClick={onRestart} />
        </div>
      )}
    </div>
  );
}
