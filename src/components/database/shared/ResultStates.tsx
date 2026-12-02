import { useEffect, useState, type ReactNode } from "react";
import { Icon } from "@iconify/react";
import { useTranslation } from "react-i18next";
import { formatNumber } from "@/utils/localeFormat";

function useElapsedSeconds(startedAt: number): string {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 100);
    return () => clearInterval(id);
  }, []);
  return formatNumber(Math.max(0, now - startedAt) / 1000, { minimumFractionDigits: 1, maximumFractionDigits: 1 });
}

export function RunningIndicator({ startedAt, children }: { startedAt: number; children?: ReactNode }) {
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

export function TruncatedNote({ count }: { count: number }) {
  const { t } = useTranslation();
  return (
    <div className="flex items-start gap-2 px-3 py-2 shrink-0 border-t border-t-(--t-border) bg-(--t-bg-card)">
      <Icon icon="lucide:info" width={12} className="text-(--t-accent) shrink-0 mt-1" />
      <span className="text-xs text-(--t-text-secondary)">{t("database.workspace.results.truncated", { n: formatNumber(count) })}</span>
    </div>
  );
}
