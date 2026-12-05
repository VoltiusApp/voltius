import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { describeError } from "@/services/backendErrors";
import type { ToolPhase } from "@/stores/databaseToolRun";
import { ToolIdleFooter, ToolRunButton } from "../shared/ToolFrame";
import { ToolDone, ToolFailed } from "../shared/ToolOutcome";

interface ScriptAction { blocked: string | null; onRun: () => void }

export function DiffFooter({ state, mobile, blocked, onCompare, progress, done }: {
  state: { phase: ToolPhase; error: Error | null; actionError: Error | null };
  mobile: boolean;
  blocked: string | null;
  onCompare: () => void;
  progress: ReactNode;
  done: { text: ReactNode; target: string; open: ScriptAction; save: ScriptAction } | null;
}) {
  const { t } = useTranslation();
  const compare = (label: string, icon: string) => (
    <ToolRunButton data-diff-compare label={label} icon={icon} blocked={blocked} mobile={mobile} onRun={onCompare} />
  );
  if (state.phase === "running") return <>{progress}</>;
  if (state.phase === "failed" && state.error) {
    return <ToolFailed error={state.error} cancelled={t("database.diff.cancelled")} retry={compare(t("database.tools.tryAgain"), "lucide:rotate-ccw")} />;
  }
  if (state.phase !== "done" || !done) {
    return <ToolIdleFooter blocked={blocked} mobile={mobile}>{compare(t("database.diff.compare"), "lucide:git-compare")}</ToolIdleFooter>;
  }
  const reason = done.open.blocked ?? done.save.blocked;
  return (
    <div className="flex flex-col gap-2">
      <ToolDone>{done.text}</ToolDone>
      {reason && <p data-diff-script-reason className="text-xs text-(--t-text-dim)">{reason}</p>}
      {state.actionError && <p role="alert" className="text-xs wrap-break-word text-(--t-status-error)">{describeError(state.actionError, t)}</p>}
      <div className={`flex gap-2 ${mobile ? "flex-col items-stretch" : "flex-wrap items-center justify-end"}`}>
        {([["open", t("database.diff.openSql", { target: done.target }), "lucide:square-pen"], ["save", t("database.diff.saveSql"), "lucide:download"]] as const).map(([key, label, icon]) => (
          <ToolRunButton
            key={key}
            data-diff-action={key}
            variant="neutral"
            iconSize={14}
            label={label}
            icon={icon}
            blocked={done[key].blocked}
            mobile={mobile}
            onRun={done[key].onRun}
          />
        ))}
        {compare(t("database.diff.compareAgain"), "lucide:rotate-ccw")}
      </div>
    </div>
  );
}
