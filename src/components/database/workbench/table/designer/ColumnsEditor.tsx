// Editable column grid of the table designer: name, native type, not null,
// default, primary key, auto increment and comment. New columns are marked
// green, changed ones accent, dropped ones struck through (restorable).
// Columns of a new table can be reordered (buttons or Alt+↑/↓).
import type { KeyboardEvent } from "react";
import { useTranslation } from "react-i18next";
import type { TableDetails } from "@/lib/database/types";
import { ToolButton } from "../../results/ToolButton";
import { SectionHeader, denseInputClass } from "../TableUi";
import { TABLE_CHORDS, chordText, matches } from "../tableKeys";
import { columnStatus, type ItemStatus } from "./designChecks";
import { DropToggle, StatusMark, rowClass } from "./DesignerParts";
import { dropColumn, moveColumn, restoreColumn, updateColumn } from "./designEdits";
import type { DesignDraft, DraftColumn } from "./designModel";
import { TypeCombobox } from "./TypeCombobox";

const GRID =
  "grid grid-cols-[4px_2rem_minmax(8rem,1.3fr)_minmax(8rem,1.1fr)_3.5rem_minmax(7rem,1fr)_2.5rem_2.5rem_minmax(8rem,1.3fr)_4.5rem] items-center gap-x-1.5";

interface Props {
  draft: DesignDraft;
  original: TableDetails | null;
  types: readonly string[];
  /** Column whose name input takes focus when it mounts (just added). */
  focusKey: string | null;
  onChange: (draft: DesignDraft) => void;
  onAdd: () => void;
}

export function ColumnsEditor({ draft, original, types, focusKey, onChange, onAdd }: Props) {
  const { t } = useTranslation();
  const isNew = original === null;
  const h = (key: string) => t("database.table.design.columns." + key);
  return (
    <section aria-label={t("database.table.design.columnsTitle")}>
      <SectionHeader
        title={t("database.table.design.columnsTitle")}
        icon="lucide:columns-3"
        count={draft.columns.filter((c) => !c.dropped).length}
        actions={<ToolButton icon="lucide:plus" label={h("add")} text={h("add")} shortcut={chordText(TABLE_CHORDS.addColumn)} onClick={onAdd} />}
      />
      <div className="px-2 py-1 min-w-[56rem]">
        <div aria-hidden className={`${GRID} h-7 text-[11px] font-medium text-(--t-text-dim)`}>
          <span />
          <span>#</span>
          <span>{h("name")}</span>
          <span>{h("type")}</span>
          <span title={h("notNullHint")}>{h("notNull")}</span>
          <span>{h("default")}</span>
          <span title={h("primaryKeyHint")}>{h("pk")}</span>
          <span title={h("autoIncrementHint")}>{h("ai")}</span>
          <span>{h("comment")}</span>
          <span />
        </div>
        {draft.columns.map((column, index) => (
          <ColumnRow
            key={column.key}
            column={column}
            index={index}
            count={draft.columns.length}
            status={columnStatus(original, column)}
            isNew={isNew}
            autoFocus={column.key === focusKey}
            types={types}
            onPatch={(patch) => onChange(updateColumn(draft, column.key, patch))}
            onDrop={() => onChange(dropColumn(draft, column.key))}
            onRestore={() => onChange(restoreColumn(draft, column.key))}
            onMove={(delta) => onChange(moveColumn(draft, column.key, delta))}
          />
        ))}
      </div>
    </section>
  );
}

function ColumnRow({ column, index, count, status, isNew, autoFocus, types, onPatch, onDrop, onRestore, onMove }: {
  column: DraftColumn;
  autoFocus: boolean;
  index: number;
  count: number;
  status: ItemStatus;
  isNew: boolean;
  types: readonly string[];
  onPatch: (patch: Partial<DraftColumn>) => void;
  onDrop: () => void;
  onRestore: () => void;
  onMove: (delta: -1 | 1) => void;
}) {
  const { t } = useTranslation();
  const h = (key: string, params?: Record<string, unknown>) => t("database.table.design.columns." + key, params);
  const dropped = column.dropped;
  const label = column.name || h("unnamed", { position: index + 1 });
  const existing = column.original !== null;
  const onKeyDown = (e: KeyboardEvent) => {
    if (!isNew) return;
    if (matches(e, TABLE_CHORDS.moveUp)) {
      e.preventDefault();
      onMove(-1);
    } else if (matches(e, TABLE_CHORDS.moveDown)) {
      e.preventDefault();
      onMove(1);
    }
  };
  return (
    <div
      role="group"
      aria-label={label}
      onKeyDown={onKeyDown}
      className={`${GRID} h-8 ${rowClass(dropped)}`}
    >
      <StatusMark status={status} />
      <span className="text-[11px] text-(--t-text-dim) tabular-nums">{index + 1}</span>
      <input
        value={column.name}
        autoFocus={autoFocus}
        disabled={dropped}
        onChange={(e) => onPatch({ name: e.target.value })}
        aria-label={h("nameOf", { column: label })}
        aria-invalid={!column.name.trim()}
        spellCheck={false}
        autoComplete="off"
        className={denseInputClass + " font-mono font-medium"}
      />
      <TypeCombobox value={column.type} types={types} disabled={dropped} invalid={!column.type.trim()} onChange={(type) => onPatch({ type })} ariaLabel={h("typeOf", { column: label })} />
      <span className="flex justify-center">
        <input type="checkbox" checked={!column.nullable} disabled={dropped} onChange={(e) => onPatch({ nullable: !e.target.checked })} aria-label={h("notNullOf", { column: label })} />
      </span>
      <input
        value={column.defaultValue ?? ""}
        disabled={dropped}
        onChange={(e) => onPatch({ defaultValue: e.target.value })}
        aria-label={h("defaultOf", { column: label })}
        placeholder={h("noDefault")}
        spellCheck={false}
        className={denseInputClass + " font-mono"}
      />
      <span className="flex justify-center">
        <input type="checkbox" checked={column.primaryKey} disabled={dropped} onChange={(e) => onPatch({ primaryKey: e.target.checked, ...(e.target.checked ? { nullable: false } : {}) })} aria-label={h("pkOf", { column: label })} />
      </span>
      <span className="flex justify-center" title={existing ? h("autoIncrementLocked") : undefined}>
        <input type="checkbox" checked={column.autoIncrement} disabled={dropped || existing} onChange={(e) => onPatch({ autoIncrement: e.target.checked })} aria-label={h("aiOf", { column: label })} />
      </span>
      <input
        value={column.comment ?? ""}
        disabled={dropped}
        onChange={(e) => onPatch({ comment: e.target.value })}
        aria-label={h("commentOf", { column: label })}
        className={denseInputClass}
      />
      <span className="flex items-center justify-end">
        {isNew && (
          <>
            <ToolButton icon="lucide:arrow-up" label={h("moveUp")} shortcut={chordText(TABLE_CHORDS.moveUp)} disabled={index === 0} onClick={() => onMove(-1)} />
            <ToolButton icon="lucide:arrow-down" label={h("moveDown")} shortcut={chordText(TABLE_CHORDS.moveDown)} disabled={index === count - 1} onClick={() => onMove(1)} />
          </>
        )}
        <DropToggle dropped={dropped} dropLabel={h("dropOf", { column: label })} restoreLabel={h("restoreOf", { column: label })} onDrop={onDrop} onRestore={onRestore} />
      </span>
    </div>
  );
}
