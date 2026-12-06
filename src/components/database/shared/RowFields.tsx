import { useId, useLayoutEffect, useRef, type KeyboardEvent } from "react";
import { useTranslation } from "react-i18next";
import type { DbColumn } from "@/services/database";
import { valueText, type CellEdits, type ColumnMark, type GridRow } from "@/lib/database/editing";
import { formIdentifierProps, formInputClass, formInputStyle } from "@/components/shared/Panel";
import { EDITED_CELL_STYLE, NullToggle, cellBlock } from "./ResultCell";
import { ColumnMarkIcon } from "./ResultsGrid";
import type { ResultEditing } from "./useResultEditing";

const SIZE = {
  touch: { field: { fontSize: 16, minHeight: 48, paddingTop: 12, paddingBottom: 12 }, toggle: "h-12 px-3 text-xs" },
  desktop: { field: { minHeight: 32 }, toggle: "h-8 px-2 text-[10px]" },
} as const;
const MAX_LINES = 8;

const rowValue = (row: GridRow, col: number): string | null | undefined =>
  row.unset.has(col) ? undefined : valueText(row.cells[col]);

// Measured, not counted from newlines: wrapped lines need room too.
function fitHeight(el: HTMLTextAreaElement) {
  el.style.height = "auto";
  const style = getComputedStyle(el);
  const frame = el.offsetHeight - el.clientHeight;
  const cap = MAX_LINES * parseFloat(style.lineHeight) + parseFloat(style.paddingTop) + parseFloat(style.paddingBottom) + frame;
  el.style.height = `${Math.min(el.scrollHeight + frame, cap || Infinity)}px`;
}

export function RowFields({ row, columns, editing, marks, draft, onChange, onToggleNull = onChange, onCommit, onRevert, touch }: {
  row: GridRow;
  columns: DbColumn[];
  editing: ResultEditing;
  marks?: readonly ColumnMark[];
  /** Values typed but not staged yet, shown over the row's. */
  draft: CellEdits;
  onChange: (col: number, v: string | null) => void;
  /** The NULL toggle's change; `onChange` when absent. */
  onToggleNull?: (col: number, v: string | null) => void;
  /** Stages a field on blur and Enter (Shift+Enter is a newline); without it, fields stay drafts for the caller to commit. */
  onCommit?: (col: number) => void;
  /** Drops a field's draft, back to the row's value; Esc calls it when `onCommit` is given. */
  onRevert?: (col: number) => void;
  touch: boolean;
}) {
  const { t } = useTranslation();
  const id = useId();
  const reverting = useRef(false);
  const inputs = useRef<(HTMLTextAreaElement | null)[]>([]);
  const fitted = useRef(new WeakMap<HTMLTextAreaElement, string>());
  const { blocked, cells } = editing;
  const size = SIZE[touch ? "touch" : "desktop"];
  const value = (col: number) => (col in draft ? draft[col] : rowValue(row, col));

  useLayoutEffect(() => {
    for (const el of inputs.current) {
      if (!el || fitted.current.get(el) === el.value) continue;
      fitted.current.set(el, el.value);
      fitHeight(el);
    }
  });

  const onKeyDown = (col: number) => (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (!onCommit) return;
    if (e.key === "Enter" && !e.shiftKey && !e.altKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      onCommit(col);
    } else if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      // Moving focus off the field fires onBlur synchronously; it must not commit the draft Esc just dropped.
      reverting.current = true;
      onRevert?.(col);
      e.currentTarget.blur();
      reverting.current = false;
    }
  };
  const onBlur = (col: number) => () => {
    if (!reverting.current) onCommit?.(col);
  };

  return (
    <div className="flex flex-col gap-4">
      {columns.map((c, i) => {
        const reason = cellBlock(cells, row, i, t);
        const v = value(i);
        const edited = v !== rowValue(row, i) || (row.state !== "added" && row.edited.has(i));
        const fieldId = `${id}-${i}`;
        return (
          <div key={i} className="flex flex-col gap-1.5">
            <label htmlFor={fieldId} className="flex items-center gap-2 min-w-0 text-sm text-(--t-text-dim)">
              <ColumnMarkIcon mark={marks?.[i] ?? null} />
              <span className="truncate">{c.name}</span>
              <span className="font-mono text-xs opacity-75 truncate">{c.type_name}</span>
            </label>
            <div className="flex items-start gap-2">
              <textarea
                id={fieldId}
                ref={(el) => { inputs.current[i] = el; }}
                rows={1}
                className={`${formInputClass} block disabled:opacity-60`}
                style={{ ...formInputStyle, ...size.field, resize: "none", ...(edited ? EDITED_CELL_STYLE : {}) }}
                value={v ?? ""}
                placeholder={v === null ? t("database.workspace.results.null") : v === undefined ? t("database.workspace.edit.default") : undefined}
                disabled={!!reason}
                onChange={(e) => onChange(i, e.target.value)}
                onKeyDown={onKeyDown(i)}
                onBlur={onBlur(i)}
                {...formIdentifierProps}
              />
              <NullToggle
                pressed={v === null}
                nullable={!reason && cells.nullable[i]}
                onToggle={() => {
                  onToggleNull(i, v === null ? "" : null);
                  if (v === null && onCommit) inputs.current[i]?.focus();
                }}
                className={size.toggle}
              />
            </div>
            {reason && !blocked && <p className="text-xs text-(--t-text-dim)">{reason}</p>}
          </div>
        );
      })}
    </div>
  );
}
