import { useTranslation } from "react-i18next";
import type { DbColumnNode, DbCsvPreview, DbImportColumn } from "@/services/database";
import type { DatabaseEngine } from "@/types";
import { importValueProblem } from "@/lib/database/importModel";
import { ResultCell } from "../../shared/ResultCell";
import { EmptyNote } from "../../shared/ResultStates";

const CELL = "px-3 py-1.5 border-b border-b-(--t-border) max-w-64";

function PreviewCell({ engine, type, value }: { engine: DatabaseEngine; type: string; value: string | null }) {
  const { t } = useTranslation();
  const problem = importValueProblem(engine, type, value);
  return (
    <td className={CELL}>
      <span className="flex min-w-0" title={problem ? t(problem) : undefined} data-import-problem={problem ? "" : undefined}>
        <ResultCell
          value={value === null ? { t: "null" } : { t: "text", v: value }}
          kind="text"
          query=""
          className={problem ? "text-(--t-status-error)!" : ""}
        />
      </span>
    </td>
  );
}

export function ImportPreview({ engine, preview, mapping, targets }: {
  engine: DatabaseEngine; preview: DbCsvPreview | null; mapping: DbImportColumn[]; targets: DbColumnNode[];
}) {
  const { t } = useTranslation();
  const byName = new Map(targets.map((c) => [c.name, c]));
  const shown = mapping.flatMap(({ source, target }) => {
    const column = byName.get(target);
    return column ? [{ source, column }] : [];
  });
  if (!preview || !shown.length) {
    return <EmptyNote>{t(preview ? "database.import.previewNoColumns" : "database.import.previewEmpty")}</EmptyNote>;
  }
  return (
    <div data-import-preview className="flex-1 min-h-0 overflow-auto">
      <table className="min-w-full border-collapse">
        <thead className="sticky top-0 z-10 bg-(--t-bg-card)">
          <tr>
            {shown.map(({ source, column }) => (
              <th key={column.name} scope="col" className={`${CELL} text-left font-normal whitespace-nowrap`} title={preview.columns[source]}>
                <span className="block text-xs font-semibold text-(--t-text-primary)">{column.name}</span>
                <span className="block text-[0.6875rem] font-mono text-(--t-text-dim)">{column.type_name}</span>
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {preview.rows.map((row, r) => (
            <tr key={r}>
              {shown.map(({ source, column }) => (
                <PreviewCell key={column.name} engine={engine} type={column.type_name} value={row[source] ?? null} />
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
