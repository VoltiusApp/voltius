import { useTranslation } from "react-i18next";
import type { DbDataDiffSummary, DbRowDifference } from "@/services/database";
import { differences } from "@/lib/database/diffModel";
import { formatNumber } from "@/utils/localeFormat";
import { EmptyNote } from "../../shared/ResultStates";
import { ToolNote } from "../shared/ToolFrame";

type Kind = DbRowDifference["kind"];
type Names = { source: string; target: string };

const TONE: Record<Kind, string> = {
  insert: "text-(--t-status-connected)",
  update: "text-(--t-status-warning)",
  delete: "text-(--t-status-error)",
};

const CHANGED = "bg-[color-mix(in_srgb,var(--t-status-warning)_14%,transparent)] rounded px-1 -mx-1";

const KINDS: readonly Kind[] = ["insert", "update", "delete"];

export function DataDiffCounts({ counts }: { counts: Record<Kind, number> }) {
  const { t } = useTranslation();
  return (
    <span data-data-diff-counts className="inline-flex flex-wrap gap-x-3 gap-y-1">
      {KINDS.map((kind) => (
        <span key={kind} data-count={kind} className="tabular-nums">
          <span className={`font-semibold ${TONE[kind]}`}>{t(`database.dataDiff.kind.${kind}`)}</span> {formatNumber(counts[kind])}
        </span>
      ))}
    </span>
  );
}

export const countsOf = (p: { inserts: number; updates: number; deletes: number }): Record<Kind, number> =>
  ({ insert: p.inserts, update: p.updates, delete: p.deletes });

function Value({ value, missing, changed }: { value: string | null | undefined; missing: boolean; changed: boolean }) {
  const { t } = useTranslation();
  if (missing) return <span className="text-xs italic text-(--t-text-dim)">{t("database.dataDiff.noRow")}</span>;
  return (
    <code className={`text-xs font-mono break-all ${value === null ? "italic text-(--t-text-dim)" : "text-(--t-text-primary)"} ${changed ? CHANGED : ""}`}>
      {value === null ? "NULL" : value}
    </code>
  );
}

function Difference({ diff, keyColumns, names, mobile }: { diff: DbRowDifference; keyColumns: string[]; names: Names; mobile: boolean }) {
  const { t } = useTranslation();
  const key = keyColumns.map((column, i) => `${column} = ${diff.key[i] ?? "NULL"}`).join(", ");
  const sides = (j: number) => [
    { name: names.source, value: diff.source[j], missing: diff.kind === "delete" },
    { name: names.target, value: diff.target[j], missing: diff.kind === "insert" },
  ];
  return (
    <li data-data-diff-row={diff.kind} className="mx-3 my-1.5 rounded-lg border border-(--t-border) bg-(--t-bg-card)">
      <div className="flex items-baseline gap-2 px-3 py-1.5 border-b border-b-(--t-border)">
        <span className={`shrink-0 text-xs font-semibold ${TONE[diff.kind]}`}>{t(`database.dataDiff.kind.${diff.kind}`)}</span>
        <code className="min-w-0 truncate text-xs font-mono text-(--t-text-secondary)" title={key}>{key}</code>
      </div>
      {mobile ? (
        <dl className="flex flex-col gap-2 px-3 py-2">
          {diff.columns.map((column, j) => (
            <div key={column}>
              <dt className="text-xs font-medium text-(--t-text-secondary)">{column}</dt>
              {sides(j).map((side, k) => (
                <dd key={k} className="flex gap-2 pl-2">
                  <span className="shrink-0 max-w-[40%] truncate text-xs text-(--t-text-dim)">{side.name}</span>
                  <Value value={side.value} missing={side.missing} changed={!side.missing} />
                </dd>
              ))}
            </div>
          ))}
        </dl>
      ) : (
        <table className="w-full table-fixed text-left">
          <thead>
            <tr className="text-xs text-(--t-text-dim)">
              <th className="w-1/4 px-3 py-1 font-medium">{t("database.dataDiff.column")}</th>
              <th className="px-3 py-1 font-medium truncate">{names.source}</th>
              <th className="px-3 py-1 font-medium truncate">{names.target}</th>
            </tr>
          </thead>
          <tbody>
            {diff.columns.map((column, j) => (
              <tr key={column} className="align-top border-t border-t-(--t-border)">
                <td className="px-3 py-1 text-xs text-(--t-text-secondary) break-all">{column}</td>
                {sides(j).map((side, k) => (
                  <td key={k} className="px-3 py-1"><Value value={side.value} missing={side.missing} changed={!side.missing} /></td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </li>
  );
}

export function DataDiffSample({ summary, names, mobile }: { summary: DbDataDiffSummary; names: Names; mobile: boolean }) {
  const { t } = useTranslation();
  const total = differences(summary);
  const columnNote = (key: string, columns: string[]) =>
    columns.length > 0 && <ToolNote data-data-diff-note={key}>{t(`database.dataDiff.${key}`, { columns: columns.join(", ") })}</ToolNote>;
  return (
    <div className="flex flex-col flex-1 min-h-0">
      <div className="shrink-0 px-3 py-2 border-b border-b-(--t-border) text-xs text-(--t-text-secondary)">
        <DataDiffCounts counts={countsOf(summary)} />
      </div>
      {summary.deletes > 0 && summary.deletesSkipped && (
        <ToolNote data-data-diff-note="deletesSkipped">{t("database.dataDiff.deletesSkipped", { name: names.target })}</ToolNote>
      )}
      {summary.deletes > 0 && !summary.deletesSkipped && summary.cascades.length > 0 && (
        <ToolNote data-data-diff-note="cascades" warn>{t("database.dataDiff.cascades", { tables: summary.cascades.join(", ") })}</ToolNote>
      )}
      {columnNote("skipped", summary.skippedColumns)}
      {columnNote("generated", summary.generatedColumns)}
      {columnNote("notUpdatable", summary.notUpdatableColumns)}
      {columnNote("unmatched", summary.unmatchedColumns)}
      {total === 0 ? <EmptyNote>{t("database.dataDiff.identical")}</EmptyNote> : (
        <ul data-data-diff-sample className="flex-1 min-h-0 overflow-y-auto py-1.5">
          {summary.sample.map((diff, i) => <Difference key={i} diff={diff} keyColumns={summary.key} names={names} mobile={mobile} />)}
          {summary.sample.length < total && (
            <li className="px-3 py-2 text-xs text-(--t-text-dim)">
              {t("database.dataDiff.sampleShown", { count: total, n: formatNumber(summary.sample.length), total: formatNumber(total) })}
            </li>
          )}
        </ul>
      )}
    </div>
  );
}
