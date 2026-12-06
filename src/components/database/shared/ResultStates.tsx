import { useEffect, useState, type ReactNode } from "react";
import { Icon } from "@iconify/react";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import type { DbColumn, DbValue } from "@/services/database";
import { describeError } from "@/services/backendErrors";
import { activeTab, useDatabaseStore, type DbSessionState } from "@/stores/databaseStore";
import type { DbPlan } from "@/lib/database/plan";
import { useCopiedFlash } from "@/hooks/useCopiedFlash";
import { ErrorBanner } from "@/components/shared/ErrorBanner";
import { ToolbarButton } from "@/components/shared/ToolbarButton";
import { writeClipboard } from "@/utils/clipboard";
import { formatNumber } from "@/utils/localeFormat";
import { IconOnlyButton } from "./IconOnlyButton";

export const rowLimitLabel = (t: TFunction, n: number) => t("database.workspace.toolbar.limit", { n: formatNumber(n) });

function useElapsedSeconds(startedAt: number): string {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 100);
    return () => clearInterval(id);
  }, []);
  return formatNumber(Math.max(0, now - startedAt) / 1000, { minimumFractionDigits: 1, maximumFractionDigits: 1 });
}

function RunningIndicator({ startedAt, children }: { startedAt: number; children?: ReactNode }) {
  const { t } = useTranslation();
  const seconds = useElapsedSeconds(startedAt);
  return (
    <div className="flex flex-1 flex-col items-center justify-center gap-3" role="status">
      <Icon icon="lucide:loader-circle" width={24} className="animate-spin text-(--t-accent)" />
      <span className="text-sm text-(--t-text-secondary) tabular-nums">{t("database.workspace.results.running", { seconds })}</span>
      {children}
    </div>
  );
}

function TruncatedNote({ count }: { count: number }) {
  const { t } = useTranslation();
  return (
    <div className="flex items-start gap-2 px-3 py-2 shrink-0 border-t border-t-(--t-border) bg-(--t-bg-card)">
      <Icon icon="lucide:info" width={12} className="text-(--t-accent) shrink-0 mt-1" />
      <span className="text-xs text-(--t-text-secondary)">{t("database.workspace.results.truncated", { n: formatNumber(count) })}</span>
    </div>
  );
}

export function EmptyNote({ children }: { children: ReactNode }) {
  return <div className="flex flex-1 items-center justify-center px-6 text-sm text-center text-(--t-text-dim)">{children}</div>;
}

export function RunErrorBanner({ sessionId, error, className }: { sessionId: string; error: Error; className: string }) {
  const { t } = useTranslation();
  const dismissRunError = useDatabaseStore((s) => s.dismissRunError);
  return <ErrorBanner className={className} error={describeError(error, t)} onDismiss={() => dismissRunError(sessionId)} />;
}

function PlanOutput({ plan, touch }: { plan: DbPlan; touch: boolean }) {
  const { t } = useTranslation();
  const { copied, flash } = useCopiedFlash(1500);
  const elapsed = plan.elapsedMs !== null && t("database.workspace.results.elapsed", { ms: formatNumber(plan.elapsedMs) });
  const icon = copied ? "lucide:check" : "lucide:copy";
  const copiedLabel = t("database.workspace.results.copied");
  const tip = t("database.workspace.plan.copyTip");
  const copy = () => void writeClipboard(plan.text).then(() => flash());
  return (
    <>
      <div className={`flex items-center gap-2 shrink-0 ${touch ? "px-4 py-2 min-h-12" : "px-3 py-2 border-b border-b-(--t-border)"}`}>
        <span className={`${touch ? "text-sm" : "text-xs"} text-(--t-text-secondary) tabular-nums`}>
          {[t("database.workspace.plan.title"), elapsed].filter(Boolean).join(" · ")}
        </span>
        {touch ? (
          <IconOnlyButton icon={icon} label={copied ? copiedLabel : tip} size={20} className="ml-auto w-12 h-12 -my-2 rounded-full text-(--t-text-primary)" onClick={copy} />
        ) : (
          <ToolbarButton
            icon={icon}
            iconSize={14}
            label={copied ? copiedLabel : t("common.action.copy")}
            title={tip}
            className="ml-auto h-7! px-2.5! text-xs!"
            onClick={copy}
          />
        )}
      </div>
      <pre data-db-plan className={`flex-1 min-h-0 m-0 overflow-auto py-2 font-mono text-xs leading-relaxed whitespace-pre select-text text-(--t-text-primary) ${touch ? "px-4" : "px-3"}`}>
        {plan.text}
      </pre>
    </>
  );
}

/** `touch` sizes the plan's controls for a phone. */
export function ResultsOutput({ sessionId, session, bannerClassName, runningAction, touch = false, renderRows }: {
  sessionId: string;
  session: DbSessionState;
  bannerClassName: string;
  runningAction?: ReactNode;
  touch?: boolean;
  renderRows: (columns: DbColumn[], rows: DbValue[][]) => ReactNode;
}) {
  const { t } = useTranslation();
  const { result, plan, runError, runStartedAt, browse } = activeTab(session);
  const loadingSince = browse?.loadingSince ?? null;
  let body: ReactNode = null;
  if (result?.columns) body = renderRows(result.columns, result.rows);
  else if (plan) body = <PlanOutput plan={plan} touch={touch} />;
  else if (runStartedAt) body = <RunningIndicator startedAt={runStartedAt}>{runningAction}</RunningIndicator>;
  else if (loadingSince !== null) body = <RunningIndicator startedAt={loadingSince} />;
  else if (!result && !plan && !runError) {
    body = <EmptyNote>{t("database.workspace.results.empty")}</EmptyNote>;
  }
  return (
    <>
      {runError && <RunErrorBanner sessionId={sessionId} error={runError} className={bannerClassName} />}
      {body}
      {result?.summary?.truncated && <TruncatedNote count={result.rows.length} />}
    </>
  );
}
