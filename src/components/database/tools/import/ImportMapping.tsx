import { Icon } from "@iconify/react";
import { useTranslation } from "react-i18next";
import type { DbColumnNode, DbCsvPreview, DbImportColumn } from "@/services/database";
import { importTargets, unmappedRequired } from "@/lib/database/importModel";
import { FormSelect } from "@/components/shared/FormSelect";
import { FormHint } from "@/components/shared/FormHint";
import { formatList } from "@/utils/localeFormat";

const SKIP = "";

export function ImportMapping({ preview, mapping, targets, busy, onTarget }: {
  preview: DbCsvPreview | null;
  mapping: DbImportColumn[];
  targets: DbColumnNode[];
  busy: string | undefined;
  onTarget: (source: number, target: string | null) => void;
}) {
  const { t } = useTranslation();
  if (!preview) return <FormHint className="px-3 py-3">{t("database.import.columnsEmpty")}</FormHint>;
  const options = [
    { value: SKIP, label: t("database.import.skip") },
    ...importTargets(targets).map((c) => ({ value: c.name, label: c.name, sublabel: c.type_name })),
  ];
  const targetOf = new Map(mapping.map((m) => [m.source, m.target]));
  const required = unmappedRequired(mapping, targets);
  return (
    <>
      <ul className="flex flex-col">
        {preview.columns.map((name, source) => {
          const sample = preview.rows[0]?.[source];
          return (
            <li key={source} data-import-column={name} className="flex items-center gap-2 px-3 py-2 border-b border-b-(--t-border) last:border-b-0">
              <div className="flex-1 min-w-0">
                <span className="block truncate text-sm text-(--t-text-primary)" title={name}>{name}</span>
                {sample !== undefined && (
                  <span className={`block truncate text-xs font-mono text-(--t-text-dim) ${sample === null ? "italic" : ""}`} title={sample ?? undefined}>
                    {sample ?? t("database.workspace.results.null")}
                  </span>
                )}
              </div>
              <Icon icon="lucide:arrow-right" width={12} className="shrink-0 text-(--t-text-dim)" />
              <FormSelect
                className="w-40 shrink-0"
                value={targetOf.get(source) ?? SKIP}
                options={options}
                title={name}
                ariaLabel={t("database.import.targetFor", { column: name })}
                disabled={busy !== undefined}
                tooltip={busy}
                onChange={(v) => onTarget(source, v === SKIP ? null : v)}
              />
            </li>
          );
        })}
      </ul>
      {required.length > 0 && (
        <p data-import-required className="flex items-start gap-2 px-3 py-2 border-t border-t-(--t-border) text-xs text-(--t-text-secondary)">
          <Icon icon="lucide:triangle-alert" width={12} className="shrink-0 mt-0.5 text-(--t-status-warning)" />
          {t("database.import.unmapped", { count: required.length, columns: formatList(required) })}
        </p>
      )}
    </>
  );
}
