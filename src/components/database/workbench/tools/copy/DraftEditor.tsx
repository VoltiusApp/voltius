// Column list of a table about to be created on the target: types can be
// adjusted (needed across engines), nullability and key kept from the source.
import { useTranslation } from "react-i18next";
import type { ColumnDraft } from "@/lib/database/types";
import { CheckOption, TextInput } from "../controls";

export function DraftEditor({ drafts, onChange }: { drafts: ColumnDraft[]; onChange: (next: ColumnDraft[]) => void }) {
  const { t } = useTranslation();
  const patch = (index: number, change: Partial<ColumnDraft>) =>
    onChange(drafts.map((d, i) => (i === index ? { ...d, ...change } : d)));
  return (
    <div role="table" aria-label={t("database.tools.copy.columnsLabel")} className="rounded-md border border-(--t-border) divide-y divide-(--t-border)">
      <div role="row" className="grid grid-cols-[1fr_1.2fr_6rem_6rem] gap-3 px-3 h-[1.867rem] items-center text-xs font-semibold text-(--t-text-dim) bg-(--t-bg-toolbar)">
        <span role="columnheader">{t("database.tools.copy.column")}</span>
        <span role="columnheader">{t("database.tools.copy.type")}</span>
        <span role="columnheader">{t("database.tools.copy.nullable")}</span>
        <span role="columnheader">{t("database.tools.copy.primaryKey")}</span>
      </div>
      {drafts.map((draft, i) => (
        <div role="row" key={draft.name} className="grid grid-cols-[1fr_1.2fr_6rem_6rem] gap-3 px-3 py-1 items-center">
          <span role="cell" className="font-mono text-xs truncate" title={draft.name}>{draft.name}</span>
          <span role="cell">
            <TextInput
              value={draft.type}
              onChange={(e) => patch(i, { type: e.target.value })}
              aria-label={t("database.tools.copy.typeFor", { column: draft.name })}
              className="w-full font-mono"
              spellCheck={false}
            />
          </span>
          <span role="cell">
            <CheckOption checked={draft.nullable} onChange={(nullable) => patch(i, { nullable })} label={<span className="sr-only">{t("database.tools.copy.nullable")}</span>} />
          </span>
          <span role="cell">
            <CheckOption checked={draft.primaryKey} onChange={(primaryKey) => patch(i, { primaryKey, nullable: primaryKey ? false : draft.nullable })} label={<span className="sr-only">{t("database.tools.copy.primaryKey")}</span>} />
          </span>
        </div>
      ))}
    </div>
  );
}
