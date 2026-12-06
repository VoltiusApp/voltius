import { useTranslation } from "react-i18next";
import type { TablePair } from "@/lib/database/diffModel";
import { EmptyNote } from "../../shared/ResultStates";
import { ToolChoice } from "../shared/ToolFrame";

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
            <ToolChoice
              data-data-diff-table={pair.name}
              checked={checked}
              label={pair.name}
              detail={reason}
              blocked={blocked}
              onPick={() => onPick(pair)}
            />
          </li>
        );
      })}
    </ul>
  );
}
