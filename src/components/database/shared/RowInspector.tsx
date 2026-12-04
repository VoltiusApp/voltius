import { useEffect, useState, type KeyboardEvent } from "react";
import { useTranslation } from "react-i18next";
import type { DbColumn } from "@/services/database";
import type { DbQueryTab } from "@/stores/databaseStore";
import { resultIndex, type CellEdits, type ColumnMark, type GridRow, type RowKey, type RowState } from "@/lib/database/editing";
import { formatNumber } from "@/utils/localeFormat";
import { PanelHeaderIconButton } from "@/components/shared/Panel";
import { EmptyNote } from "./ResultStates";
import { RowFields, rowValue } from "./RowFields";
import { stateColor } from "./ResultCell";
import { useWholeRow } from "./tableScroll";
import { EditButton, deleteToggle, type ResultEditing } from "./useResultEditing";

const STATE_WORD: Partial<Record<RowState, string>> = {
  edited: "database.workspace.inspector.edited",
  deleted: "database.workspace.inspector.deleted",
};

type Draft = { key: RowKey | null; cells: CellEdits };

export function RowInspector({ sessionId, tab, row, columns, editing, marks, onHint, onClose }: {
  sessionId: string;
  tab: DbQueryTab;
  row: GridRow | null;
  columns: DbColumn[];
  editing: ResultEditing;
  marks?: readonly ColumnMark[];
  onHint: (hint: string) => void;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const wholeRow = useWholeRow(sessionId, tab);
  const key = row?.key ?? null;
  const [draft, setDraft] = useState<Draft>({ key, cells: {} });
  const typed: CellEdits = draft.key === key ? draft.cells : {};

  const stage = (at: RowKey | null, cells: CellEdits) => {
    const target = editing.rows.find((r) => r.key === at);
    if (target && Object.keys(cells).length) editing.setCells(target, cells);
  };
  const dropDraft = (col: number) =>
    setDraft({ key: draft.key, cells: Object.fromEntries(Object.entries(draft.cells).filter(([c]) => Number(c) !== col)) });
  const commit = (col: number) => {
    if (!(col in draft.cells)) return;
    stage(draft.key, { [col]: draft.cells[col] });
    dropDraft(col);
  };

  // A draft stays with the row it was typed into, even when the shown row changes before blur.
  useEffect(() => {
    if (draft.key === key) return;
    stage(draft.key, draft.cells);
    setDraft({ key, cells: {} });
  }, [key]);

  useEffect(() => {
    if (!row?.cells.some((v) => v.t === "text_preview")) return;
    void wholeRow(row.key).then((why) => why && onHint(why));
  }, [key]);

  const closeOnEsc = (e: KeyboardEvent<HTMLElement>) => {
    if (e.key !== "Escape" || e.defaultPrevented) return;
    e.preventDefault();
    e.stopPropagation();
    onClose();
  };

  const index = row ? resultIndex(row.key) : null;
  const title = !row
    ? t("database.workspace.edit.row")
    : index === null
      ? t("database.workspace.edit.newRow")
      : t("database.workspace.inspector.title", { n: formatNumber(index + 1) });
  const word = row ? STATE_WORD[row.state] : undefined;
  const toggle = deleteToggle(row?.state === "deleted", false);

  return (
    <aside
      data-db-inspector
      aria-label={t("database.workspace.inspector.toggle")}
      className="flex flex-col w-[340px] shrink-0 min-h-0 border-l border-(--t-border)"
      onKeyDown={closeOnEsc}
    >
      <div className="flex items-center gap-2 pl-3 pr-2 py-2 shrink-0 border-b border-b-(--t-border)">
        <h2 className="flex-1 min-w-0 truncate text-sm font-semibold text-(--t-text-primary)">{title}</h2>
        {row && word && (
          <span className="shrink-0 text-xs font-medium" style={{ color: stateColor(row.state) ?? "var(--t-status-warning)" }}>{t(word)}</span>
        )}
        <PanelHeaderIconButton icon="lucide:x" title={t("common.action.close")} onClick={onClose} />
      </div>
      {row ? (
        <>
          <div className="flex-1 min-h-0 overflow-y-auto p-3">
            {editing.blocked && <p className="pb-3 text-xs text-(--t-text-dim)">{editing.blocked}</p>}
            <RowFields
              row={row}
              columns={columns}
              editing={editing}
              marks={marks}
              value={(i) => (i in typed ? typed[i] : rowValue(row, i))}
              onChange={(i, v) => setDraft({ key, cells: { ...typed, [i]: v } })}
              onToggleNull={(i, v) => {
                editing.setCells(row, { [i]: v });
                dropDraft(i);
              }}
              onCommit={commit}
              onRevert={dropDraft}
              touch={false}
            />
          </div>
          <div className="flex px-3 py-2 shrink-0 border-t border-t-(--t-border)">
            <EditButton
              icon={toggle.icon}
              label={t(toggle.label)}
              block={editing.blocked}
              onClick={() => editing.dispatch({ type: "toggleDelete", rows: [row.key] })}
            />
          </div>
        </>
      ) : (
        <EmptyNote>{t("database.workspace.inspector.empty")}</EmptyNote>
      )}
    </aside>
  );
}
