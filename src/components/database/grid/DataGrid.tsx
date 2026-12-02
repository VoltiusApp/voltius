// Spreadsheet-like data grid: virtualized in both directions, keyboard first,
// with inline editing over controlled PendingChanges.
import { useCallback, useId, useMemo, useRef, useState, type CSSProperties, type JSX, type Ref } from "react";
import { Icon } from "@iconify/react";
import { useTranslation } from "react-i18next";
import { ContextMenu, type ContextMenuItem } from "@/components/shared/ContextMenu";
import type { Cell, DatabaseEngine, FilterOperator, SortKey } from "@/lib/database/types";
import { userFacingReason } from "@/services/errorReason";
import { APP_SOURCE, useNotificationStore } from "@/stores/notificationStore";
import { writeClipboard } from "@/utils/clipboard";
import { valueKind } from "./cellValues";
import { gutterWidth, HEADER_HEIGHT, ROW_HEIGHT, useColumnLayout } from "./columnLayout";
import { GridHeader } from "./GridHeader";
import { cellMenuItems, columnsMenuItems, headerMenuItems } from "./gridMenus";
import { GridRow, type RowView } from "./GridRow";
import { nextSort } from "./gridSort";
import { displayRowCount, isCellChanged, rowStatus, valueAt, DEFAULT_VALUE, type PendingChanges } from "./pendingChanges";
import { RowDetailPanel } from "./RowDetailPanel";
import { useCellEditing } from "./useCellEditing";
import { useChangeHistory } from "./useChangeHistory";
import { useGridActions, type Notify } from "./useGridActions";
import { useGridKeyboard } from "./useGridKeyboard";
import { useGridMouse } from "./useGridMouse";
import { rowSelectionKey, useGridSelection } from "./useGridSelection";
import { useFocusLater, useGridHandle, useSelectedRowsReport, type DataGridHandle } from "./useGridSupport";
import { useGridViewport } from "./useGridViewport";
import type { CellPos, GridColumn } from "./types";

export type { GridColumn } from "./types";
export type { DataGridHandle } from "./useGridSupport";

export interface DataGridProps {
  columns: GridColumn[];
  rows: Cell[][];
  /** Absolute row number of rows[0] (for the row-number gutter). */
  rowOffset?: number;
  /** Editing enabled (table has a PK, session writable). */
  editable: boolean;
  /** Pending changes, controlled by the parent so it can show "Apply (n)". */
  changes: PendingChanges;
  onChangesChange: (next: PendingChanges) => void;
  /** Server-side sort: header click cycles asc → desc → none; shift-click adds a key. */
  sort?: SortKey[];
  onSortChange?: (sort: SortKey[]) => void;
  /** Infinite scrolling. */
  hasMore?: boolean;
  loadingMore?: boolean;
  onLoadMore?: () => void;
  onFilterByValue?: (column: number, value: Cell, op: FilterOperator) => void;
  onNavigateForeignKey?: (column: number, value: Cell) => void;
  /** Extra context-menu items for a cell. */
  extraCellActions?: (row: number, column: number) => ContextMenuItem[];
  engine: DatabaseEngine;
  /** Used for "copy as INSERT". */
  table?: { schema: string; name: string };
  busy?: boolean;
  emptyText?: string;
  /**
   * Optional: display rows that contain a selected cell, reported when the
   * selection changes (indexes < rows.length are loaded rows, the rest are
   * inserted rows), e.g. to enable a "Delete selected" toolbar button.
   */
  onSelectedRowsChange?: (rows: number[]) => void;
  /**
   * Optional imperative handle for toolbars: focus(), selectedRows(),
   * deleteSelectedRows(), insertRow(), copySelection().
   */
  ref?: Ref<DataGridHandle>;
}

// Opaque tints mixed from theme tokens, so sticky cells never show content through.
const GRID_VARS = {
  "--g-bg": "var(--t-bg-base)",
  "--g-stripe": "color-mix(in srgb, var(--t-text-primary) 2.5%, var(--g-bg))",
  "--g-hover": "color-mix(in srgb, var(--t-text-primary) 6%, var(--g-bg))",
  "--g-line": "var(--t-border)",
  "--g-header": "color-mix(in srgb, var(--t-text-primary) 4.5%, var(--g-bg))",
  "--g-gutter": "color-mix(in srgb, var(--t-text-primary) 3.5%, var(--g-bg))",
  "--g-gutter-sel": "color-mix(in srgb, var(--t-accent) 20%, var(--g-gutter))",
  "--g-sel": "color-mix(in srgb, var(--t-accent) 15%, var(--g-bg))",
  "--g-changed": "color-mix(in srgb, var(--t-accent) 24%, var(--g-bg))",
  "--g-changed-sel": "color-mix(in srgb, var(--t-accent) 36%, var(--g-bg))",
  "--g-inserted": "color-mix(in srgb, var(--t-status-connected) 14%, var(--g-bg))",
  "--g-inserted-sel": "color-mix(in srgb, var(--t-accent) 18%, var(--g-inserted))",
  "--g-deleted": "color-mix(in srgb, var(--t-status-error) 14%, var(--g-bg))",
  "--g-deleted-sel": "color-mix(in srgb, var(--t-accent) 18%, var(--g-deleted))",
  "--g-badge": "color-mix(in srgb, var(--t-text-dim) 16%, transparent)",
} as CSSProperties;

const notify: Notify = (message, severity) =>
  useNotificationStore.getState().addToast({
    source: APP_SOURCE,
    type: "toast",
    message,
    severity,
    duration: severity === "error" ? 6000 : 3000,
  });

export function DataGrid(props: DataGridProps): JSX.Element {
  const { columns, rows, rowOffset = 0, editable, changes, engine, sort, onSortChange } = props;
  const { t } = useTranslation();
  const kinds = useMemo(() => columns.map((column) => valueKind(column.type, engine)), [columns, engine]);
  const layout = useColumnLayout(columns, kinds, rows);
  const rowCount = displayRowCount(changes, rows);
  const selection = useGridSelection(rowCount, layout.order.length);
  const history = useChangeHistory(changes, props.onChangesChange);
  const [detailOpen, setDetailOpen] = useState(false);
  const [menu, setMenu] = useState<{ pos: { x: number; y: number }; items: ContextMenuItem[] } | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const focusLater = useFocusLater(selection, rowCount);
  const focus = selection.selection.focus;
  useSelectedRowsReport(selection.selection, rowCount, props.onSelectedRowsChange);
  const activeId = useId() + "-active";

  const actions = useGridActions({
    columns, kinds, rows, engine, editable, table: props.table, order: layout.order,
    selection: selection.selection, history, notify, t, focusLater,
  });
  useGridHandle(props.ref, actions, selection.selection, rowCount, scrollRef);
  const editing = useCellEditing({
    columns, kinds, rows, order: layout.order, engine, current: history.current,
    actions, selection, scrollRef, notify, t,
  });

  const gutter = gutterWidth(rowOffset + rows.length);
  const showForeignKeys = Boolean(props.onNavigateForeignKey);
  const view = useMemo<RowView>(() => {
    const base = { columns, kinds, order: layout.order, widths: layout.layout.widths, pinnedCount: layout.pinnedCount, gutter };
    const pinnedLefts: number[] = [];
    let left = gutter;
    for (let col = 0; col < layout.pinnedCount; col++) {
      pinnedLefts.push(left);
      left += layout.layout.widths[layout.order[col]];
    }
    let totalWidth = gutter;
    for (const column of layout.order) totalWidth += layout.layout.widths[column];
    return {
      ...base,
      pinnedLefts,
      totalWidth,
      showForeignKeys,
      labels: { null: t("database.grid.null"), default: t("database.grid.default") },
      activeId,
    };
  }, [columns, kinds, layout.order, layout.layout.widths, layout.pinnedCount, gutter, showForeignKeys, t, activeId]);

  const editingPos = editing.editing;
  const viewport = useGridViewport({
    scrollRef, rowCount, view, focus, firstRow: rows[0],
    editing: editingPos ? { row: editingPos.row, col: editingPos.col } : null,
    hasMore: props.hasMore, loadingMore: props.loadingMore, onLoadMore: props.onLoadMore,
  });

  const navigateForeignKey = useCallback(
    (pos: CellPos) => {
      const column = layout.order[pos.col];
      const value = column === undefined ? null : valueAt(history.current(), rows, pos.row, column);
      if (column === undefined || !columns[column].foreignKey || value === null || value === DEFAULT_VALUE) return;
      props.onNavigateForeignKey?.(column, value);
    },
    [layout.order, history, rows, columns, props.onNavigateForeignKey],
  );

  const openCellMenu = (pos: CellPos, at: { x: number; y: number }) => {
    const column = layout.order[pos.col];
    if (column === undefined) return;
    const current = history.current();
    setMenu({
      pos: at,
      items: cellMenuItems({
        t, engine, editable, hasTable: Boolean(props.table), column, meta: columns[column],
        value: valueAt(current, rows, pos.row, column),
        status: rowStatus(current, rows, pos.row),
        changed: isCellChanged(current, rows, pos.row, column),
        editBlock: actions.editBlock(pos.row, column),
        actions,
        startEdit: (popup) => editing.startEdit(pos, { popup }),
        openDetail: () => setDetailOpen(true),
        onFilterByValue: pos.row < rows.length ? props.onFilterByValue : undefined,
        onNavigateForeignKey: props.onNavigateForeignKey ? () => navigateForeignKey(pos) : undefined,
        extra: props.extraCellActions?.(pos.row, column) ?? [],
      }),
    });
  };

  const onKeyDown = useGridKeyboard({
    selection, rowCount, colCount: layout.order.length, pageRows: viewport.pageRows, actions,
    startEdit: editing.startEdit, toggleBoolean: editing.toggleBoolean,
    toggleDetail: () => setDetailOpen((open) => !open), navigateForeignKey,
  });
  const mouse = useGridMouse({ selection, startEdit: editing.startEdit, openCellMenu, navigateForeignKey });

  const onSort = useCallback(
    (column: number, additive: boolean) => onSortChange?.(nextSort(sort ?? [], column, additive)),
    [onSortChange, sort],
  );
  const openHeaderMenu = useCallback(
    (slot: number, at: { x: number; y: number }) => {
      const column = layout.order[slot];
      if (column === undefined) return;
      setMenu({
        pos: at,
        items: headerMenuItems({
          t, column, sort, onSortChange, layout,
          selectColumn: () => selection.selectCols(slot, slot),
          copyName: () =>
            writeClipboard(columns[column].name).catch((error: unknown) =>
              notify(t("database.grid.toast.copyFailed", { message: userFacingReason(error) }), "error"),
            ),
        }),
      });
    },
    [layout, t, sort, onSortChange, selection, columns],
  );
  const openColumnsMenu = useCallback(
    (at: { x: number; y: number }) => setMenu({ pos: at, items: columnsMenuItems(t, columns, layout) }),
    [t, columns, layout],
  );

  const sel = selection.selection;
  const inline = editing.inline;
  const busy = Boolean(props.busy);
  const detailRow = detailOpen && rowCount > 0 ? focus.row : null;
  const current = changes;

  return (
    <div className="flex h-full min-h-0 min-w-0" style={GRID_VARS}>
      <div className="relative flex-1 min-w-0 min-h-0 flex flex-col">
        <div
          ref={scrollRef}
          role="grid"
          tabIndex={0}
          aria-label={t("database.grid.label")}
          aria-rowcount={rowCount + 1}
          aria-colcount={layout.order.length + 1}
          aria-multiselectable
          aria-activedescendant={rowCount ? activeId : undefined}
          aria-readonly={!editable}
          aria-busy={busy}
          className={`flex-1 min-h-0 overflow-auto overscroll-contain outline-none select-none bg-(--g-bg) [--g-focus:var(--t-text-dim)] focus-within:[--g-focus:var(--t-accent)] ${busy && rowCount ? "opacity-70" : ""}`}
          onKeyDown={(e) => e.target === e.currentTarget && onKeyDown(e)}
          {...mouse}
        >
          <div className="relative" style={{ width: viewport.totalWidth, height: Math.max(viewport.totalHeight, HEADER_HEIGHT) }}>
            <GridHeader
              view={view}
              colStart={viewport.colStart}
              colEnd={viewport.colEnd}
              padLeft={viewport.padLeft}
              sort={sort}
              sortable={Boolean(onSortChange)}
              focusCol={rowCount ? focus.col : -1}
              onSort={onSort}
              onResize={layout.setWidth}
              onAutoFit={layout.autoFit}
              onMenu={openHeaderMenu}
              onColumnsMenu={openColumnsMenu}
              onSelectAll={selection.selectAll}
            />
            {viewport.rowItems.map((item) => {
              const row = item.index;
              const loaded = row < rows.length;
              const status = rowStatus(current, rows, row);
              return (
                <GridRow
                  key={loaded ? "r" + row : "n" + current.inserted[row - rows.length]?.id}
                  view={view}
                  row={row}
                  top={item.start}
                  label={loaded ? String(rowOffset + row + 1) : t("database.grid.newRow")}
                  values={loaded ? rows[row] : undefined}
                  pending={loaded ? current.updates.get(row) : current.inserted[row - rows.length]?.values}
                  status={status}
                  colStart={viewport.colStart}
                  colEnd={viewport.colEnd}
                  padLeft={viewport.padLeft}
                  selKey={rowSelectionKey(sel, row)}
                  editorCol={inline?.row === row ? inline.col : -1}
                  editor={inline?.row === row ? inline.node : null}
                />
              );
            })}
            {props.loadingMore && (
              <div
                role="status"
                className="absolute left-0 flex items-center gap-2 px-3 text-xs text-(--t-text-dim)"
                style={{ top: HEADER_HEIGHT + rowCount * ROW_HEIGHT, height: ROW_HEIGHT, width: Math.min(viewport.totalWidth, 480) }}
              >
                <Icon icon="lucide:loader-circle" width={13} className="animate-spin" />
                {t("database.grid.loadingMore")}
              </div>
            )}
          </div>
        </div>
        {rowCount === 0 && (
          <div className="pointer-events-none absolute inset-x-0 bottom-0 flex items-center justify-center gap-2 text-[13px] text-(--t-text-dim)" style={{ top: HEADER_HEIGHT }}>
            {busy ? <Icon icon="lucide:loader-circle" width={15} className="animate-spin" /> : <Icon icon="lucide:table-2" width={15} />}
            {busy ? t("database.grid.loading") : (props.emptyText ?? t("database.grid.empty"))}
          </div>
        )}
        {busy && rowCount > 0 && (
          <div role="progressbar" aria-label={t("database.grid.loading")} className="absolute inset-x-0 h-0.5 overflow-hidden" style={{ top: HEADER_HEIGHT }}>
            <div className="h-full w-1/3 bg-(--t-accent) animate-pulse" />
          </div>
        )}
      </div>
      {detailOpen && (
        <RowDetailPanel
          columns={columns}
          kinds={kinds}
          engine={engine}
          row={detailRow}
          title={detailRow === null ? t("database.grid.detail.title") : detailRow < rows.length ? t("database.grid.detail.row", { number: rowOffset + detailRow + 1 }) : t("database.grid.detail.newRow", { number: detailRow - rows.length + 1 })}
          status={detailRow === null ? "clean" : rowStatus(current, rows, detailRow)}
          value={(column) => (detailRow === null ? null : valueAt(current, rows, detailRow, column))}
          changed={(column) => detailRow !== null && isCellChanged(current, rows, detailRow, column)}
          editBlock={(column) => (detailRow === null ? "" : actions.editBlock(detailRow, column))}
          onChange={(column, value) => detailRow !== null && actions.setValue(detailRow, column, value)}
          onNavigateForeignKey={
            props.onNavigateForeignKey
              ? (column, value) => value !== null && value !== DEFAULT_VALUE && props.onNavigateForeignKey?.(column, value)
              : undefined
          }
          onPrevious={detailRow !== null && detailRow > 0 ? () => selection.moveTo({ row: detailRow - 1, col: focus.col }, false) : undefined}
          onNext={detailRow !== null && detailRow < rowCount - 1 ? () => selection.moveTo({ row: detailRow + 1, col: focus.col }, false) : undefined}
          onClose={() => setDetailOpen(false)}
          notify={notify}
        />
      )}
      {editing.popup}
      {menu && <ContextMenu items={menu.items} pos={menu.pos} onClose={() => setMenu(null)} />}
    </div>
  );
}

