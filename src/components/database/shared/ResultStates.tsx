import { useEffect, useState, type ReactNode } from "react";
import { Icon } from "@iconify/react";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import type { DbColumn, DbValue } from "@/services/database";
import { describeError } from "@/services/backendErrors";
import { activeTab, useDatabaseStore, type DbSessionState } from "@/stores/databaseStore";
import { ErrorBanner } from "@/components/shared/ErrorBanner";
import { formatNumber } from "@/utils/localeFormat";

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

export function ResultsOutput({ sessionId, session, bannerClassName, runningAction, renderRows }: {
  sessionId: string;
  session: DbSessionState;
  bannerClassName: string;
  runningAction?: ReactNode;
  renderRows: (columns: DbColumn[], rows: DbValue[][]) => ReactNode;
}) {
  const { t } = useTranslation();
  const { result, runError, runStartedAt, browse } = activeTab(session);
  const loadingSince = browse?.loadingSince ?? null;
  let body: ReactNode = null;
  if (result?.columns) body = renderRows(result.columns, result.rows);
  else if (runStartedAt) body = <RunningIndicator startedAt={runStartedAt}>{runningAction}</RunningIndicator>;
  else if (loadingSince !== null) body = <RunningIndicator startedAt={loadingSince} />;
  else if (!result && !runError) {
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
