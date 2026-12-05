import type { ReactNode } from "react";
import { Icon } from "@iconify/react";
import { useTranslation } from "react-i18next";
import { backendErrorCode, describeError } from "@/services/backendErrors";
import { ToolbarButton } from "@/components/shared/ToolbarButton";
import type { ToolPhase } from "@/stores/databaseToolRun";
import { formatNumber } from "@/utils/localeFormat";
import { SMALL_BUTTON, ToolIdleFooter } from "./ToolFrame";

export const percentOf = (done: number, total: number) => (total > 0 ? Math.min(100, Math.round((done / total) * 100)) : 0);

export const elapsedSeconds = (elapsedMs: number) => formatNumber(elapsedMs / 1000, { minimumFractionDigits: 1, maximumFractionDigits: 1 });

/** `detail` (what is being worked on) gives way first when the footer is narrow; a null `percent` has no known end. */
export function ToolProgress({ percent, label, detail, onCancel }: {
  percent: number | null; label: string; detail?: string | null; onCancel: () => void;
}) {
  const { t } = useTranslation();
  return (
    <div role="status" className="flex items-center gap-3">
      <div className="flex-1 h-1.5 rounded-full overflow-hidden bg-(--t-bg-input)" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent ?? undefined}>
        <div
          className={`h-full bg-(--t-accent) ${percent === null ? "w-full animate-pulse opacity-60" : "transition-[width]"}`}
          style={percent === null ? undefined : { width: `${percent}%` }}
        />
      </div>
      {detail && <span data-tool-progress-detail className="min-w-0 max-w-[40%] truncate text-xs text-(--t-text-dim)" title={detail}>{detail}</span>}
      <span className="shrink-0 text-xs tabular-nums text-(--t-text-secondary)">{label}</span>
      <ToolbarButton icon="lucide:square" iconSize={14} className={SMALL_BUTTON} label={t("common.action.cancel")} onClick={onCancel} />
    </div>
  );
}

export function ToolDone({ children, action }: { children: ReactNode; action?: ReactNode }) {
  return (
    <div role="status" className="flex flex-wrap items-center gap-3">
      <Icon icon="lucide:circle-check" width={16} className="shrink-0 text-(--t-status-connected)" />
      <span className="flex-1 min-w-0 text-sm tabular-nums text-(--t-text-primary)">{children}</span>
      {action}
    </div>
  );
}

/** `failure` is said in place of the error's own text. */
export function ToolFailed({ error, cancelled, failure, note, retry }: {
  error: Error; cancelled?: string; failure?: string; note?: string; retry: ReactNode;
}) {
  const { t } = useTranslation();
  const stopped = backendErrorCode(error) === "db-cancelled";
  return (
    <div role="alert" className="flex flex-wrap items-center gap-3">
      <Icon
        icon={stopped ? "lucide:circle-slash" : "lucide:circle-alert"}
        width={16}
        className={`shrink-0 ${stopped ? "text-(--t-text-dim)" : "text-(--t-status-error)"}`}
      />
      <div className="flex-1 min-w-0">
        <p className={`text-sm wrap-break-word ${stopped ? "text-(--t-text-primary)" : "text-(--t-status-error)"}`}>
          {stopped && cancelled ? cancelled : failure ?? describeError(error, t)}
        </p>
        {note && <p className="text-xs text-(--t-text-dim)">{note}</p>}
      </div>
      {retry}
    </div>
  );
}

/** `run` draws the tool's run button: idle with `idle`, after a failure as Try again. */
export function ToolFooter({ state, mobile, blocked, progress, run, idle, cancelled, failure, note, done }: {
  state: { phase: ToolPhase; error: Error | null; actionError: Error | null };
  mobile: boolean;
  blocked: string | null;
  progress: ReactNode;
  run: (label: string, icon: string) => ReactNode;
  idle: { label: string; icon: string };
  cancelled: string;
  failure?: string;
  note?: string;
  done: { text: ReactNode; action?: ReactNode; reason?: ReactNode; actions?: ReactNode } | null;
}) {
  const { t } = useTranslation();
  if (state.phase === "running") return <>{progress}</>;
  if (state.phase === "failed" && state.error) {
    return <ToolFailed error={state.error} cancelled={cancelled} failure={failure} note={note} retry={run(t("database.tools.tryAgain"), "lucide:rotate-ccw")} />;
  }
  if (state.phase !== "done" || !done) return <ToolIdleFooter blocked={blocked} mobile={mobile}>{run(idle.label, idle.icon)}</ToolIdleFooter>;
  return (
    <div className="flex flex-col gap-2">
      <ToolDone action={done.action}>{done.text}</ToolDone>
      {done.reason}
      {state.actionError && <p role="alert" className="text-xs wrap-break-word text-(--t-status-error)">{describeError(state.actionError, t)}</p>}
      {done.actions}
    </div>
  );
}
