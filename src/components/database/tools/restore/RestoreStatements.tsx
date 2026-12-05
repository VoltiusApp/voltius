import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import type { DbRestorePreview, DbRestoreSummary } from "@/services/database";
import { formatNumber } from "@/utils/localeFormat";
import { EmptyNote } from "../../shared/ResultStates";

function Statement({ number, sql, children }: { number: number; sql: string; children?: ReactNode }) {
  return (
    <li className="flex gap-3 px-3 py-1.5 border-b border-b-(--t-border)">
      <span className="shrink-0 w-12 text-right text-xs font-mono tabular-nums text-(--t-text-dim)">{formatNumber(number)}</span>
      <div className="flex-1 min-w-0">
        <code className="block truncate text-xs font-mono text-(--t-text-primary)" title={sql}>{sql}</code>
        {children}
      </div>
    </li>
  );
}

function Heading({ children, tone = "dim" }: { children: ReactNode; tone?: "dim" | "error" }) {
  return (
    <p className={`shrink-0 px-3 py-2 border-b border-b-(--t-border) text-xs tabular-nums ${tone === "error" ? "text-(--t-status-error)" : "text-(--t-text-dim)"}`}>
      {children}
    </p>
  );
}

export function RestoreStatements({ preview, summary }: { preview: DbRestorePreview | null; summary: DbRestoreSummary | null }) {
  const { t } = useTranslation();
  if (summary?.errors.length) {
    const hidden = summary.failed - summary.errors.length;
    return (
      <>
        <Heading tone="error">
          {t("database.restore.errors", { count: summary.failed, n: formatNumber(summary.failed) })}
          {hidden > 0 && ` · ${t("database.restore.errorsShown", { n: formatNumber(summary.errors.length) })}`}
        </Heading>
        <ol data-restore-errors className="flex-1 min-h-0 overflow-y-auto">
          {summary.errors.map((e) => (
            <Statement key={e.statement} number={e.statement} sql={e.firstLine}>
              <p className="text-xs wrap-break-word text-(--t-status-error)">{e.message}</p>
            </Statement>
          ))}
        </ol>
      </>
    );
  }
  if (!preview) return <EmptyNote>{t("database.restore.previewEmpty")}</EmptyNote>;
  if (!preview.statements) return <EmptyNote>{t("database.restore.blocked.empty")}</EmptyNote>;
  const more = preview.statements - preview.first.length;
  return (
    <>
      <Heading>
        {t("database.restore.statements", { count: preview.statements, n: formatNumber(preview.statements) })}
        {preview.drops > 0 && (
          <span data-restore-drops className="text-(--t-status-warning)">
            {` · ${t("database.restore.drops", { count: preview.drops, n: formatNumber(preview.drops) })}`}
          </span>
        )}
      </Heading>
      <ol data-restore-preview className="flex-1 min-h-0 overflow-y-auto">
        {preview.first.map((sql, i) => <Statement key={i} number={i + 1} sql={sql} />)}
        {more > 0 && (
          <li className="px-3 py-2 text-xs text-(--t-text-dim)">{t("database.restore.more", { count: more, n: formatNumber(more) })}</li>
        )}
      </ol>
    </>
  );
}
