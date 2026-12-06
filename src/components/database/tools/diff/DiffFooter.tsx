import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import type { ToolPhase } from "@/stores/databaseToolRun";
import { ToolRunButton } from "../shared/ToolFrame";
import { ToolFooter } from "../shared/ToolOutcome";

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
  const reason = done && (done.open.blocked ?? done.save.blocked);
  return (
    <ToolFooter
      state={state}
      mobile={mobile}
      blocked={blocked}
      progress={progress}
      run={compare}
      idle={{ label: t("database.diff.compare"), icon: "lucide:git-compare" }}
      cancelled={t("database.diff.cancelled")}
      done={done && {
        text: done.text,
        reason: reason && <p data-diff-script-reason className="text-xs text-(--t-text-dim)">{reason}</p>,
        actions: (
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
        ),
      }}
    />
  );
}
