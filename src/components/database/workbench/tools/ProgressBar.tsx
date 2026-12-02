// Determinate or indeterminate progress for long tool operations, with an
// optional cancel button. `value` null means "working, total unknown".
import { useTranslation } from "react-i18next";
import { ToolButton } from "../results/ToolButton";

interface Props {
  /** 0..1, or null for an indeterminate bar. */
  value: number | null;
  label?: string;
  /** Secondary text on the right, e.g. "1 200 / 5 000 rows". */
  detail?: string;
  onCancel?: () => void;
  /** Disables the cancel button once a cancel was requested. */
  cancelling?: boolean;
}

export function ProgressBar({ value, label, detail, onCancel, cancelling }: Props) {
  const { t } = useTranslation();
  const percent = value === null ? null : Math.round(Math.min(1, Math.max(0, value)) * 100);
  return (
    <div className="flex items-center gap-2 min-w-0">
      <div className="flex-1 min-w-0 flex flex-col gap-1">
        {(label || detail) && (
          <div className="flex items-center gap-2 text-xs text-(--t-text-secondary)">
            <span className="truncate flex-1">{label}</span>
            {detail && <span className="tabular-nums text-(--t-text-dim) shrink-0">{detail}</span>}
            {percent !== null && <span className="tabular-nums shrink-0">{percent}%</span>}
          </div>
        )}
        <div
          role="progressbar"
          aria-label={label}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={percent ?? undefined}
          className="relative h-1.5 rounded-full overflow-hidden bg-(--t-bg-input)"
        >
          {percent === null ? (
            <div className="absolute inset-y-0 w-1/3 rounded-full bg-(--t-accent) animate-[db-tool-indeterminate_1.2s_ease-in-out_infinite]" />
          ) : (
            <div
              className="absolute inset-y-0 left-0 rounded-full bg-(--t-accent) transition-[width] duration-200"
              style={{ width: `${percent}%` }}
            />
          )}
        </div>
      </div>
      {onCancel && (
        <ToolButton
          icon="lucide:square"
          label={t("database.tools.common.cancel")}
          shortcut="Esc"
          onClick={onCancel}
          disabled={cancelling}
          tone="danger"
        />
      )}
      <style>{"@keyframes db-tool-indeterminate{0%{left:-33%}100%{left:100%}}"}</style>
    </div>
  );
}
