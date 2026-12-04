import { useEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent, type MouseEvent, type ReactNode } from "react";
import { Icon } from "@iconify/react";
import { useTranslation } from "react-i18next";
import { useVirtualizer } from "@tanstack/react-virtual";
import type { DbColumn, DbValue } from "@/services/database";
import { columnWidths, gridTemplate, type ColumnKind, type MeasureText, type TextFont } from "@/lib/database/values";
import type { GridRow, RowKey } from "@/lib/database/editing";
import { COLUMN_LABEL_STYLE, ColumnHeaderBar, LIST_ROW_CLASS, listRowSurface, useListViewport, useRowHover } from "@/components/shared/ListGrid";
import { fadeMask } from "@/hooks/useTabStripScroll";
import { primaryOnly } from "@/utils/primaryModifier";
import { KIND_CLASS, StagedCell, cellBlock, rowSurface, type CellEditing } from "./ResultCell";
import { HintPill, useTransientHint } from "./useResultEditing";
import { useNearEnd, type GridSort } from "./tableScroll";

const GAP_PX = 8;
const ROW_PX = 34;
const TYPE_CLASS = "font-mono text-[10px] normal-case";

function probeFont(className: string, style: CSSProperties = {}) {
  const el = document.createElement("span");
  el.className = className;
  Object.assign(el.style, style);
  document.body.appendChild(el);
  const cs = getComputedStyle(el);
  const probe = { font: `${cs.fontStyle} ${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}`, tracking: parseFloat(cs.letterSpacing) || 0, upper: cs.textTransform === "uppercase" };
  el.remove();
  return probe;
}

function domTextMeter(): MeasureText {
  const ctx = document.createElement("canvas").getContext("2d");
  const probes: Record<TextFont, ReturnType<typeof probeFont>> = {
    label: probeFont("", COLUMN_LABEL_STYLE),
    type: probeFont(TYPE_CLASS),
    number: probeFont(KIND_CLASS.number),
    mono: probeFont(KIND_CLASS.mono),
    text: probeFont(KIND_CLASS.text),
  };
  return (text, font) => {
    const { font: css, tracking, upper } = probes[font];
    if (!ctx) return text.length * 8;
    ctx.font = css;
    const shown = upper ? text.toUpperCase() : font === "number" ? text.replace(/\d/g, "0") : text;
    return ctx.measureText(shown).width + tracking * text.length;
  };
}

/** Row selection and cell edits; without it the grid only displays. */
export interface GridEditor extends CellEditing {
  selected: ReadonlySet<RowKey>;
  onSelect: (keys: ReadonlySet<RowKey>) => void;
  onSet: (row: GridRow, col: number, value: string | null) => void;
  onUndo: () => void;
  /** Loads the whole values behind the row's previews: null when done, else why not ("" to say nothing). */
  wholeValue?: (row: GridRow) => Promise<string | null>;
}

interface Props {
  columns: DbColumn[];
  /** The loaded values, which size the columns so edits don't shift them. */
  measured: DbValue[][];
  rows: GridRow[];
  kinds: ColumnKind[];
  query: string;
  fadeEdges?: boolean;
  editor?: GridEditor;
  /** Server-side order: headers become buttons that cycle it. */
  sort?: GridSort;
  onNearEnd?: () => void;
  footer?: ReactNode;
}

type Cell = { row: RowKey; col: number };
const ARROWS: Record<string, [number, number]> = { ArrowUp: [-1, 0], ArrowDown: [1, 0], ArrowLeft: [0, -1], ArrowRight: [0, 1] };

export function ResultsGrid({ columns, measured, rows, kinds, query, fadeEdges = false, editor, sort, onNearEnd, footer }: Props) {
  const { t } = useTranslation();
  const scrollRef = useRef<HTMLDivElement>(null);
  const [viewport, reportViewport] = useListViewport();
  const [ownSelection, setOwnSelection] = useState<ReadonlySet<RowKey>>(new Set());
  const [active, setActive] = useState<Cell | null>(null);
  const [editing, setEditing] = useState<Cell | null>(null);
  const [pending, setPending] = useState<Cell | null>(null);
  const [hint, setHint] = useTransientHint();
  const anchor = useRef<RowKey | null>(null);
  const selected = editor?.selected ?? ownSelection;
  const select = editor?.onSelect ?? setOwnSelection;
  const sortable = !!sort;
  const widths = useMemo(
    () => columnWidths(columns, measured, kinds, domTextMeter()).map((w) => (sortable ? w + SORT_ICON_PX : w)),
    [columns, measured, kinds, sortable],
  );
  const template = gridTemplate(widths);
  const minWidth = widths.reduce((sum, w) => sum + w, 0) + GAP_PX * (widths.length - 1);
  const virtualizer = useVirtualizer({
    count: rows.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => ROW_PX,
    overscan: 15,
  });
  useNearEnd(virtualizer.range, rows.length, onNearEnd);

  useEffect(() => {
    setOwnSelection(new Set());
    setActive(null);
    setEditing(null);
  }, [columns]);
  useEffect(() => {
    if (scrollRef.current) reportViewport(scrollRef.current);
  });

  const indexOf = (key: RowKey) => rows.findIndex((r) => r.key === key);
  const last = rows[rows.length - 1];
  const addedKey = last?.state === "added" ? last.key : null;

  useEffect(() => {
    if (!addedKey || !editor) return;
    const col = Math.max(0, editor.columnEditable.indexOf(true));
    setActive({ row: addedKey, col });
    editor.onSelect(new Set([addedKey]));
    virtualizer.scrollToIndex(rows.length - 1);
    scrollRef.current?.focus();
  }, [addedKey]);

  const pick = (e: MouseEvent, row: GridRow, col: number) => {
    setActive({ row: row.key, col });
    if (e.shiftKey && anchor.current) {
      const [a, b] = [indexOf(anchor.current), indexOf(row.key)].sort((x, y) => x - y);
      if (a >= 0) return select(new Set(rows.slice(a, b + 1).map((r) => r.key)));
    }
    anchor.current = row.key;
    if (!e.metaKey && !e.ctrlKey) return select(new Set([row.key]));
    const next = new Set(selected);
    if (!next.delete(row.key)) next.add(row.key);
    select(next);
  };

  const startEdit = async (cell: Cell) => {
    const row = rows[indexOf(cell.row)];
    if (!editor || !row) return;
    if (row.original[cell.col]?.t === "text_preview" && editor.wholeValue) {
      setPending(cell);
      const why = await editor.wholeValue(row);
      if (why === null) return;
      setPending(null);
      if (why) setHint(why);
      return;
    }
    const block = cellBlock(editor, row, cell.col, t);
    if (block) setHint(block);
    else setEditing(cell);
  };
  useEffect(() => {
    const row = pending && rows[indexOf(pending.row)];
    if (!pending || !row || row.original[pending.col]?.t === "text_preview") return;
    setPending(null);
    void startEdit(pending);
  }, [rows, pending]);

  const finishEdit = (row: GridRow, col: number, value?: string | null) => {
    if (value !== undefined) editor?.onSet(row, col, value);
    setEditing(null);
    scrollRef.current?.focus();
  };

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (!editor || editing) return;
    if (primaryOnly(e.nativeEvent) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === "z") {
      e.preventDefault();
      editor.onUndo();
      return;
    }
    if (!active) return;
    if (e.key === "Enter") {
      e.preventDefault();
      void startEdit(active);
      return;
    }
    const step = ARROWS[e.key];
    const at = indexOf(active.row);
    if (!step || at < 0) return;
    e.preventDefault();
    const index = Math.min(rows.length - 1, Math.max(0, at + step[0]));
    const col = Math.min(columns.length - 1, Math.max(0, active.col + step[1]));
    setActive({ row: rows[index].key, col });
    if (step[0]) select(new Set([rows[index].key]));
    virtualizer.scrollToIndex(index);
  };

  return (
    <div className="relative flex flex-col flex-1 min-h-0" style={fadeEdges ? fadeMask({ start: viewport.scrollLeft > 1, end: viewport.end }) : undefined}>
      <ColumnHeaderBar template={template} minWidth={minWidth} viewport={viewport}>
        {columns.map((c, i) => (
          <ColumnHeader key={i} column={c} kind={kinds[i]} first={i === 0} sort={sort} />
        ))}
      </ColumnHeaderBar>
      <div
        ref={scrollRef}
        role="grid"
        aria-label={t("database.workspace.results.label")}
        aria-rowcount={rows.length}
        aria-multiselectable={editor ? true : undefined}
        tabIndex={0}
        className="flex-1 min-h-0 overflow-auto py-1 focus:outline-hidden"
        onScroll={(e) => reportViewport(e.currentTarget)}
        onKeyDown={onKeyDown}
      >
        <div className="relative w-full" style={{ height: virtualizer.getTotalSize() }}>
          {virtualizer.getVirtualItems().map((item) => {
            const row = rows[item.index];
            return (
              <ResultRow
                key={item.key}
                top={item.start}
                row={row}
                kinds={kinds}
                query={query}
                template={template}
                minWidth={minWidth}
                selected={selected.has(row.key)}
                activeCol={active?.row === row.key ? active.col : null}
                editingCol={editing?.row === row.key ? editing.col : null}
                editor={editor}
                onPick={(e, col) => pick(e, row, col)}
                onEdit={(col) => void startEdit({ row: row.key, col })}
                onFinish={(col, value) => finishEdit(row, col, value)}
              />
            );
          })}
        </div>
        {footer}
      </div>
      <HintPill hint={hint} />
    </div>
  );
}

const SORT_ICON_PX = 16;
const SORT_ICON = { ascending: "lucide:arrow-up", descending: "lucide:arrow-down" } as const;

function ColumnHeader({ column, kind, first, sort }: { column: DbColumn; kind: ColumnKind; first: boolean; sort?: GridSort }) {
  const { t } = useTranslation();
  const order = sort?.value?.column === column.name ? (sort.value.descending ? "descending" : "ascending") : null;
  const className = `relative min-w-0 flex h-full items-center gap-1 ${kind === "number" ? "justify-end" : "justify-start"} ${first ? "" : "px-2"} ${order ? "text-(--t-text-primary)" : "text-(--t-text-dim)"}`;
  const label = (
    <>
      <span className="truncate" style={COLUMN_LABEL_STYLE}>{column.name}</span>
      <span className={`truncate ${TYPE_CLASS} text-(--t-text-muted) opacity-75`}>{column.type_name}</span>
      {order && <Icon icon={SORT_ICON[order]} width={12} className="shrink-0" />}
    </>
  );
  if (!sort) return <span className={className}>{label}</span>;
  return (
    <button
      type="button"
      role="columnheader"
      aria-sort={order ?? "none"}
      title={t("database.table.sortTip")}
      className={`${className} hover:text-(--t-text-primary)`}
      onClick={() => sort.onSort(column.name)}
    >
      {label}
    </button>
  );
}

function ResultRow({ top, row, kinds, query, template, minWidth, selected, activeCol, editingCol, editor, onPick, onEdit, onFinish }: {
  top: number;
  row: GridRow;
  kinds: ColumnKind[];
  query: string;
  template: string;
  minWidth: number;
  selected: boolean;
  activeCol: number | null;
  editingCol: number | null;
  editor?: GridEditor;
  onPick: (e: MouseEvent, col: number) => void;
  onEdit: (col: number) => void;
  onFinish: (col: number, value?: string | null) => void;
}) {
  const { hovered, hoverHandlers } = useRowHover();
  return (
    <div className="absolute left-0 w-full" style={{ top: 0, transform: `translateY(${top}px)` }}>
      <div
        role="row"
        aria-selected={selected}
        className={LIST_ROW_CLASS}
        style={{ ...rowSurface(row.state, listRowSurface({ selected, hovered })), gridTemplateColumns: template, minWidth }}
        onClick={(e) => onPick(e, activeCol ?? 0)}
        {...hoverHandlers}
      >
        {row.cells.map((value, i) => (
          <StagedCell
            key={i}
            row={row}
            col={i}
            value={value}
            kind={kinds[i]}
            query={query}
            selected={selected}
            active={activeCol === i && !!editor}
            editing={editingCol === i}
            nullable={editor?.nullable[i] ?? false}
            className={i === 0 ? "" : "px-2"}
            onClick={(e) => { e.stopPropagation(); onPick(e, i); }}
            onDoubleClick={() => onEdit(i)}
            onFinish={(v) => onFinish(i, v)}
          />
        ))}
      </div>
    </div>
  );
}
