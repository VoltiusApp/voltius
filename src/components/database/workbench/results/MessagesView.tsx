// "Messages" tab: one line per executed statement with timing, row counts and
// errors. Errors link back to the editor position.
import { useTranslation } from "react-i18next";
import { Icon } from "@iconify/react";
import { sqlPreview } from "../query/queryTitle";
import type { ExecutedResult } from "./executedResult";

interface Props {
  results: ExecutedResult[];
  onJumpTo?: (result: ExecutedResult) => void;
}

function useSummary() {
  const { t } = useTranslation();
  return (result: ExecutedResult): string => {
    const grids = result.sets.filter((s) => s.columns.length > 0);
    if (grids.length)
      return grids.map((s) => t("database.results.messages.returned", { count: s.rows.length })).join(", ");
    const affected = result.sets.reduce<number | null>(
      (sum, s) => (s.affected === null ? sum : (sum ?? 0) + s.affected),
      null,
    );
    return affected === null ? t("database.results.messages.ok") : t("database.results.messages.affected", { count: affected });
  };
}


export function MessagesView({ results, onJumpTo }: Props) {
  const { t } = useTranslation();
  const summary = useSummary();
  if (!results.length)
    return <p className="p-3 text-xs text-(--t-text-dim)">{t("database.results.messages.empty")}</p>;
  return (
    <ol role="log" aria-label={t("database.results.tabs.messages")} className="h-full overflow-auto py-1 text-xs">
      {results.map((result) => (
        <li key={result.id} className="px-3 py-1.5 border-b border-(--t-border) last:border-b-0">
          <div className="flex items-center gap-2 min-w-0">
            <Icon
              icon={result.error ? "lucide:circle-x" : "lucide:circle-check"}
              width={13}
              className="shrink-0"
              style={{ color: result.error ? "var(--t-status-error)" : "var(--t-status-connected)" }}
            />
            <span className="shrink-0 tabular-nums text-(--t-text-dim)">
              {new Date(result.at).toLocaleTimeString()}
            </span>
            <code
              className="flex-1 min-w-0 truncate font-(family-name:--t-terminal-font-family) text-(--t-text-primary)"
              title={result.statement}
            >
              {sqlPreview(result.statement)}
            </code>
            <span className="shrink-0 tabular-nums text-(--t-text-dim)">
              {t("database.results.grid.elapsed", { ms: result.elapsedMs })}
            </span>
            {!result.error && <span className="shrink-0 text-(--t-text-secondary)">{summary(result)}</span>}
          </div>
          {result.error && (
            <div className="mt-1 ml-5 flex items-start gap-2">
              <pre className="flex-1 min-w-0 whitespace-pre-wrap break-words text-(--t-status-error) font-(family-name:--t-terminal-font-family)">
                {result.error}
              </pre>
              {result.from !== undefined && onJumpTo && (
                <button
                  type="button"
                  className="shrink-0 text-(--t-accent) hover:underline"
                  onClick={() => onJumpTo(result)}
                >
                  {t("database.results.messages.jump")}
                </button>
              )}
            </div>
          )}
        </li>
      ))}
    </ol>
  );
}
