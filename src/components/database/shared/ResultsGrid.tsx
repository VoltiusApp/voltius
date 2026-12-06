import { useEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent, type MouseEvent, type ReactNode } from "react";
import { Icon } from "@iconify/react";
import { useTranslation } from "react-i18next";
import { useVirtualizer } from "@tanstack/react-virtual";
import type { DbColumn, DbValue } from "@/services/database";
import { columnWidths, gridTemplate, type ColumnKind, type MeasureText, type TextFont } from "@/lib/database/values";
import { resultIndex, type ColumnMark, type GridRow, type RowKey } from "@/lib/database/editing";
import { ContextMenu, useContextMenu, type ContextMenuItem } from "@/components/shared/ContextMenu";
import { COLUMN_LABEL_STYLE, ColumnHeaderBar, LIST_ROW_CLASS, listRowSurface, useListViewport, useRowHover } from "@/components/shared/ListGrid";
import { fadeMask } from "@/hooks/useTabStripScroll";
import { primaryOnly } from "@/utils/primaryModifier";
import { matchShortcut } from "@/stores/shortcutStore";
import { useToggle } from "@/stores/toggleSettingsStore";
import { KIND_CLASS, StagedCell, cellBlock, rowSurface, stateColor, type CellEditing } from "./ResultCell";
import { HintPill, useTransientHint } from "./useResultEditing";
import { useNearEnd, type GridSort } from "./tableScroll";

const GAP_PX = 8;
const ROW_PX = 34;
const COMPACT_ROW_PX = 28;
const COMPACT_PAD_PX = 3;
const ICON_PX = 16;
const GUTTER_PAD_PX = 8;
const TYPE_CLASS = "font-mono text-[10px] normal-case";
const GUTTER_CLASS = "min-w-0 truncate text-right text-xs tabular-nums text-(--t-text-muted)";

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
  /** Pastes the clipboard at this cell. */
  onPaste?: (anchor: GridCell) => void;
  /** The chosen rows in grid order: the selection, else the active row. */
  onCopy?: (keys: readonly RowKey[]) => void;
  onInspect?: () => void;
  onActiveRow?: (key: RowKey | null) => void;
  rowMenu?: (keys: readonly RowKey[], cell: GridCell) => ContextMenuItem[];
  /** Shows the grid's hints in the caller's pill instead of its own. */
  onHint?: (hint: string) => void;
  /** A row Add row just staged: the grid makes it active, selects it and scrolls to it, then calls `onRevealed`. */
  reveal?: RowKey | null;
  onRevealed?: () => void;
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
  /** Key markers by column, on a table's own tab. */
  marks?: readonly ColumnMark[];
  onNearEnd?: () => void;
  footer?: ReactNode;
}

/** Sized for the highest number shown, which a search can leave far above the count of shown rows. */
export const widestRowNumber = (rows: readonly GridRow[]): number =>
  rows.reduce((max, r) => Math.max(max, (resultIndex(r.key) ?? 0) + 1), 9999);

export type GridCell = { row: RowKey; col: number };
const ARROWS: Record<string, [number, number]> = { ArrowUp: [-1, 0], ArrowDown: [1, 0], ArrowLeft: [0, -1], ArrowRight: [0, 1] };

export function ResultsGrid({ columns, measured, rows, kinds, query, fadeEdges = false, editor, sort, marks, onNearEnd, footer }: Props) {
  const { t } = useTranslation();
  const scrollRef = useRef<HTMLDivElement>(null);
  const [viewport, reportViewport] = useListViewport();
  const [ownSelection, setOwnSelection] = useState<ReadonlySet<RowKey>>(new Set());
  const [active, setActive] = useState<GridCell | null>(null);
  const [editing, setEditing] = useState<GridCell | null>(null);
  const [pending, setPending] = useState<GridCell | null>(null);
  const [ownHint, setOwnHint] = useTransientHint();
  const setHint = editor?.onHint ?? setOwnHint;
  const anchor = useRef<RowKey | null>(null);
  const menu = useContextMenu();
  const [menuAt, setMenuAt] = useState<{ keys: readonly RowKey[]; cell: GridCell } | null>(null);
  const selected = editor?.selected ?? ownSelection;
  const select = editor?.onSelect ?? setOwnSelection;
  const [compact] = useToggle("database-compact-rows");
  const [zebra] = useToggle("database-alternate-rows");
  const sortable = !!sort;
  const lastNumber = useMemo(() => widestRowNumber(rows), [rows]);
  const { widths, gutter } = useMemo(() => {
    const meter = domTextMeter();
    return {
      widths: columnWidths(columns, measured, kinds, meter).map((w, i) => w + (sortable ? ICON_PX : 0) + (marks?.[i] ? ICON_PX : 0)),
      gutter: Math.ceil(meter(String(lastNumber), "number")) + GUTTER_PAD_PX,
    };
  }, [columns, measured, kinds, sortable, marks, lastNumber]);
  const template = `${gutter}px ${gridTemplate(widths)}`;
  const minWidth = gutter + widths.reduce((sum, w) => sum + w, 0) + GAP_PX * widths.length;
  const rowPx = compact ? COMPACT_ROW_PX : ROW_PX;
  const virtualizer = useVirtualizer({
    count: rows.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => rowPx,
    overscan: 15,
  });
  useEffect(() => virtualizer.measure(), [rowPx]);
  useNearEnd(virtualizer.range, rows.length, onNearEnd);

  useEffect(() => {
    setOwnSelection(new Set());
    setActive(null);
    setEditing(null);
  }, [columns]);
  useEffect(() => {
    if (scrollRef.current) reportViewport(scrollRef.current);
  });

  useEffect(() => editor?.onActiveRow?.(active?.row ?? null), [active?.row]);

  const indexOf = (key: RowKey) => rows.findIndex((r) => r.key === key);
  const inGridOrder = (keys: ReadonlySet<RowKey>) => rows.filter((r) => keys.has(r.key)).map((r) => r.key);
  const revealed = useRef<RowKey | null>(null);

  useEffect(() => {
    const key = editor?.reveal ?? null;
    if (!key) revealed.current = null;
    if (!editor || !key || revealed.current === key) return;
    const at = indexOf(key);
    if (at < 0) return;
    revealed.current = key;
    editor.onRevealed?.();
    setActive({ row: key, col: Math.max(0, editor.columnEditable.indexOf(true)) });
    editor.onSelect(new Set([key]));
    virtualizer.scrollToIndex(at);
    scrollRef.current?.focus();
  });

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

  const startEdit = async (cell: GridCell) => {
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

  const openMenu = (e: MouseEvent, row: GridRow, col: number) => {
    if (!editor?.rowMenu || editing) return;
    menu.open(e);
    const cell = { row: row.key, col };
    const kept = selected.has(row.key);
    setActive(cell);
    if (!kept) {
      anchor.current = row.key;
      select(new Set([row.key]));
    }
    setMenuAt({ keys: kept ? inGridOrder(selected) : [row.key], cell });
  };

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (!editor || editing) return;
    if (primaryOnly(e.nativeEvent) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === "z") {
      e.preventDefault();
      editor.onUndo();
      return;
    }
    // Keys from the footer's buttons bubble here too; those keep their own meaning.
    if (e.target !== e.currentTarget) return;
    if (editor.onPaste && matchShortcut("paste", e.nativeEvent)) {
      e.preventDefault();
      if (active) editor.onPaste(active);
      else setHint(t("database.workspace.paste.pickCell"));
      return;
    }
    if (editor.onCopy && matchShortcut("copy", e.nativeEvent) && (window.getSelection()?.isCollapsed ?? true)) {
      const keys = inGridOrder(selected);
      if (!keys.length && active) keys.push(active.row);
      if (!keys.length) return;
      e.preventDefault();
      editor.onCopy(keys);
      return;
    }
    if (e.key === " " && editor.onInspect && !e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey) {
      e.preventDefault();
      editor.onInspect();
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
    window.getSelection()?.removeAllRanges();
    virtualizer.scrollToIndex(index);
  };

  return (
    <div className="relative flex flex-col flex-1 min-h-0" style={fadeEdges ? fadeMask({ start: viewport.scrollLeft > 1, end: viewport.end }) : undefined}>
      <ColumnHeaderBar template={template} minWidth={minWidth} viewport={viewport}>
        <span aria-hidden className={`self-center ${GUTTER_CLASS}`} title={t("database.workspace.results.rowNumber")}>#</span>
        {columns.map((c, i) => (
          <ColumnHeader key={i} column={c} kind={kinds[i]} mark={marks?.[i] ?? null} sort={sort} />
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
                striped={zebra && item.index % 2 === 1}
                compact={compact}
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
                onMenu={(e, col) => openMenu(e, row, col)}
              />
            );
          })}
        </div>
        {footer}
      </div>
      <HintPill hint={ownHint} />
      {menu.pos && menuAt && editor?.rowMenu && (
        <ContextMenu pos={menu.pos} onClose={menu.close} items={editor.rowMenu(menuAt.keys, menuAt.cell)} />
      )}
    </div>
  );
}

const SORT_ICON = { ascending: "lucide:arrow-up", descending: "lucide:arrow-down" } as const;
export const MARK = {
  primary: { icon: "lucide:key-round", color: "var(--t-status-warning)", label: "database.table.kind.primary_key" },
  foreign: { icon: "lucide:link", color: "var(--t-text-muted)", label: "database.table.kind.foreign_key" },
} as const;

export function ColumnMarkIcon({ mark }: { mark: ColumnMark }) {
  const { t } = useTranslation();
  if (!mark) return null;
  return <Icon icon={MARK[mark].icon} width={12} className="shrink-0" style={{ color: MARK[mark].color }} role="img" aria-label={t(MARK[mark].label)} />;
}

function ColumnHeader({ column, kind, mark, sort }: { column: DbColumn; kind: ColumnKind; mark: ColumnMark; sort?: GridSort }) {
  const { t } = useTranslation();
  const order = sort?.value?.column === column.name ? (sort.value.descending ? "descending" : "ascending") : null;
  const className = `relative min-w-0 flex h-full items-center gap-1 px-2 ${kind === "number" ? "justify-end" : "justify-start"} ${order ? "text-(--t-text-primary)" : "text-(--t-text-dim)"}`;
  const label = (
    <>
      <ColumnMarkIcon mark={mark} />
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

function ResultRow({ top, row, striped, compact, kinds, query, template, minWidth, selected, activeCol, editingCol, editor, onPick, onEdit, onFinish, onMenu }: {
  top: number;
  row: GridRow;
  striped: boolean;
  compact: boolean;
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
  onMenu: (e: MouseEvent, col: number) => void;
}) {
  const { hovered, hoverHandlers } = useRowHover();
  const index = resultIndex(row.key);
  const surface = listRowSurface({ selected, hovered, striped: striped && !stateColor(row.state) });
  return (
    <div className="absolute left-0 w-full" style={{ top: 0, transform: `translateY(${top}px)` }}>
      <div
        role="row"
        aria-selected={selected}
        aria-rowindex={index === null ? undefined : index + 1}
        className={LIST_ROW_CLASS}
        style={{
          ...rowSurface(row.state, surface),
          gridTemplateColumns: template,
          minWidth,
          ...(compact ? { paddingTop: COMPACT_PAD_PX, paddingBottom: COMPACT_PAD_PX } : {}),
        }}
        onClick={(e) => onPick(e, activeCol ?? 0)}
        onContextMenu={(e) => onMenu(e, activeCol ?? 0)}
        {...hoverHandlers}
      >
        <span aria-hidden className={GUTTER_CLASS}>{index === null ? "" : index + 1}</span>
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
            className="px-2"
            onClick={(e) => { e.stopPropagation(); onPick(e, i); }}
            onContextMenu={(e) => { e.stopPropagation(); onMenu(e, i); }}
            onDoubleClick={() => onEdit(i)}
            onFinish={(v) => onFinish(i, v)}
          />
        ))}
      </div>
    </div>
  );
}
