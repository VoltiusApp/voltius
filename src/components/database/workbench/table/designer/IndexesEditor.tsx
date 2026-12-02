// Index editor of the table designer: name, ordered column choice, unique.
// Changed existing indexes are dropped and re-created by the diff.
import { useTranslation } from "react-i18next";
import type { TableDetails } from "@/lib/database/types";
import { ToolButton } from "../../results/ToolButton";
import { SectionHeader, denseInputClass } from "../TableUi";
import { indexStatus } from "./designChecks";
import { addIndex, dropIndex, updateIndex } from "./designEdits";
import type { DesignDraft } from "./designModel";
import { DropToggle, StatusMark, rowClass } from "./DesignerParts";
import { PickList, type PickOption } from "./PickList";

const GRID = "grid grid-cols-[4px_minmax(10rem,1fr)_minmax(12rem,2fr)_4.5rem_2.5rem] items-center gap-x-1.5";

export function columnOptions(draft: DesignDraft): PickOption[] {
  return draft.columns
    .filter((c) => !c.dropped && c.name.trim())
    .map((c) => ({ value: c.key, label: c.name.trim(), hint: c.type }));
}

export function IndexesEditor({ draft, original, onChange }: {
  draft: DesignDraft;
  original: TableDetails | null;
  onChange: (draft: DesignDraft) => void;
}) {
  const { t } = useTranslation();
  const h = (key: string, params?: Record<string, unknown>) => t("database.table.design.indexes." + key, params);
  const options = columnOptions(draft);
  return (
    <section aria-label={h("title")}>
      <SectionHeader
        title={h("title")}
        icon="lucide:list-tree"
        count={draft.indexes.filter((i) => !i.dropped).length}
        actions={<ToolButton icon="lucide:plus" label={h("add")} text={h("add")} onClick={() => onChange(addIndex(draft))} />}
      />
      {!draft.indexes.length && <p className="px-3 py-2 text-xs text-(--t-text-dim)">{h("empty")}</p>}
      <div className="px-2 py-1">
        {draft.indexes.length > 0 && (
          <div aria-hidden className={`${GRID} h-7 text-[11px] font-medium text-(--t-text-dim)`}>
            <span />
            <span>{h("name")}</span>
            <span>{h("columns")}</span>
            <span>{h("unique")}</span>
            <span />
          </div>
        )}
        {draft.indexes.map((index) => {
          const status = indexStatus(original, index);
          const label = index.name || h("unnamed");
          return (
            <div key={index.key} role="group" aria-label={label} className={`${GRID} h-8 ${rowClass(index.dropped)}`}>
              <StatusMark status={status} />
              <input
                value={index.name}
                disabled={index.dropped}
                onChange={(e) => onChange(updateIndex(draft, index.key, { name: e.target.value }))}
                aria-label={h("nameOf", { index: label })}
                spellCheck={false}
                className={denseInputClass + " font-mono"}
              />
              <PickList
                multiple
                options={options}
                value={index.columns}
                disabled={index.dropped}
                onChange={(columns) => onChange(updateIndex(draft, index.key, { columns }))}
                placeholder={h("chooseColumns")}
                ariaLabel={h("columnsOf", { index: label })}
              />
              <span className="flex justify-center">
                <input type="checkbox" checked={index.unique} disabled={index.dropped} onChange={(e) => onChange(updateIndex(draft, index.key, { unique: e.target.checked }))} aria-label={h("uniqueOf", { index: label })} />
              </span>
              <span className="flex justify-end">
                <DropToggle
                  dropped={index.dropped}
                  dropLabel={h("dropOf", { index: label })}
                  restoreLabel={h("restoreOf", { index: label })}
                  onDrop={() => onChange(dropIndex(draft, index.key))}
                  onRestore={() => onChange(updateIndex(draft, index.key, { dropped: false }))}
                />
              </span>
            </div>
          );
        })}
      </div>
    </section>
  );
}
