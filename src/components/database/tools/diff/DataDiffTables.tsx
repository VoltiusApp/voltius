import { Icon } from "@iconify/react";
import { useTranslation } from "react-i18next";
import type { TablePair } from "@/lib/database/diffModel";
import { EmptyNote } from "../../shared/ResultStates";

export function DataDiffTables({ pairs, chosen, empty, busy, names, onPick }: {
  pairs: TablePair[] | null;
  chosen: TablePair | null;
  empty: string;
  busy: string | undefined;
  names: { source: string; target: string };
  onPick: (pair: TablePair) => void;
}) {
  const { t } = useTranslation();
  if (!pairs?.length) return <div className="py-3"><EmptyNote>{pairs ? t("database.dataDiff.noTables") : empty}</EmptyNote></div>;
  const reasonOf = (pair: TablePair) => pair.reason && t(`database.dataDiff.reason.${pair.reason}`, { name: pair.source ? names.source : names.target });
  return (
    <ul data-data-diff-tables role="radiogroup" aria-label={t("database.dataDiff.table")} className="max-h-72 overflow-y-auto py-1">
      {pairs.map((pair) => {
        const reason = reasonOf(pair);
        const checked = pair === chosen;
        const blocked = busy ?? reason ?? undefined;
        return (
          <li key={`${pair.source?.name ?? ""}\u0000${pair.target?.name ?? ""}`}>
            <button
              type="button"
              role="radio"
              data-data-diff-table={pair.name}
              aria-checked={checked}
              aria-disabled={!!blocked || undefined}
              title={blocked}
              onClick={() => { if (!blocked) onPick(pair); }}
              className="flex items-start gap-2.5 w-full min-w-0 px-3 py-1.5 text-left hover:bg-(--t-bg-hover) aria-disabled:opacity-50"
            >
              <Icon
                icon={checked ? "lucide:circle-dot" : "lucide:circle"}
                width={14}
                className={`shrink-0 mt-0.5 ${checked ? "text-(--t-accent)" : "text-(--t-text-dim)"}`}
              />
              <span className="min-w-0">
                <span className="block truncate text-sm text-(--t-text-primary)">{pair.name}</span>
                {reason && <span className="block text-xs text-(--t-text-dim)">{reason}</span>}
              </span>
            </button>
          </li>
        );
      })}
    </ul>
  );
}
