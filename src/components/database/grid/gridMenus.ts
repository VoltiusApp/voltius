// Context-menu item builders for cells, column headers and the column picker.
import type { TFunction } from "i18next";
import type { ContextMenuItem } from "@/components/shared/ContextMenu";
import { cellText } from "@/lib/database/exporters";
import type { Cell, DatabaseEngine, FilterOperator, SortKey } from "@/lib/database/types";
import type { ColumnLayoutApi } from "./columnLayout";
import type { CopyFormat } from "./gridClipboard";
import { DEFAULT_VALUE, type PendingValue, type RowStatus } from "./pendingChanges";
import type { GridActions } from "./useGridActions";
import type { GridColumn } from "./types";

const COPY_FORMATS: readonly CopyFormat[] = ["tsv", "csv", "json", "sql", "markdown"];

export interface CellMenuContext {
  t: TFunction;
  engine: DatabaseEngine;
  editable: boolean;
  hasTable: boolean;
  column: number;
  meta: GridColumn;
  value: PendingValue;
  status: RowStatus;
  changed: boolean;
  editBlock: string | null;
  actions: GridActions;
  startEdit: (popup: boolean) => void;
  openDetail: () => void;
  onFilterByValue?: (column: number, value: Cell, op: FilterOperator) => void;
  onNavigateForeignKey?: (column: number, value: Cell) => void;
  extra: ContextMenuItem[];
}

function filterItems(ctx: CellMenuContext, value: Cell): ContextMenuItem[] {
  const { t, column, onFilterByValue } = ctx;
  if (!onFilterByValue) return [];
  const pick = (op: FilterOperator) => () => onFilterByValue(column, value, op);
  const children: ContextMenuItem[] =
    value === null
      ? []
      : [
          { label: t("database.grid.menu.filterOps.eq", { value: cellText(value, 24) }), onClick: pick("=") },
          { label: t("database.grid.menu.filterOps.ne", { value: cellText(value, 24) }), onClick: pick("!=") },
          { label: t("database.grid.menu.filterOps.gt", { value: cellText(value, 24) }), onClick: pick(">") },
          { label: t("database.grid.menu.filterOps.lt", { value: cellText(value, 24) }), onClick: pick("<") },
        ];
  children.push(
    { label: t("database.grid.menu.filterOps.isNull"), onClick: pick("is-null"), divider: value !== null },
    { label: t("database.grid.menu.filterOps.isNotNull"), onClick: pick("is-not-null") },
  );
  return [
    {
      label: t("database.grid.menu.filter"),
      icon: "lucide:filter",
      divider: true,
      children,
      disabledReason: value instanceof Uint8Array ? t("database.grid.disabled.binaryFilter") : undefined,
    },
  ];
}

function editItems(ctx: CellMenuContext): ContextMenuItem[] {
  const { t, editBlock, meta, status, engine } = ctx;
  const defaultBlock =
    editBlock ?? (engine === "sqlite" && status !== "inserted" ? t("database.grid.disabled.sqliteDefault") : undefined);
  return [
    { label: t("database.grid.menu.edit"), icon: "lucide:pencil", shortcut: "Enter", onClick: () => ctx.startEdit(false), disabledReason: editBlock ?? undefined },
    { label: t("database.grid.menu.editInEditor"), icon: "lucide:text-cursor-input", shortcut: "Shift+Enter", onClick: () => ctx.startEdit(true), disabledReason: editBlock ?? undefined },
    {
      label: t("database.grid.menu.setNull"),
      icon: "lucide:circle-slash",
      shortcut: "Shift+Del",
      onClick: () => ctx.actions.setSelected(null),
      disabledReason: editBlock ?? (meta.nullable === false ? t("database.grid.disabled.notNullable") : undefined),
    },
    { label: t("database.grid.menu.setDefault"), icon: "lucide:eraser", shortcut: "Alt+Del", onClick: () => ctx.actions.setSelected(DEFAULT_VALUE), disabledReason: defaultBlock },
    ...(ctx.changed || status !== "clean"
      ? [{ label: t("database.grid.menu.revert"), icon: "lucide:rotate-ccw", shortcut: "Ctrl+Alt+Z", onClick: ctx.actions.revertSelected }]
      : []),
  ];
}

function rowItems(ctx: CellMenuContext): ContextMenuItem[] {
  const { t, editable, status, actions } = ctx;
  const block = editable ? undefined : t("database.grid.disabled.readOnly");
  const deleted = status === "deleted";
  return [
    { label: t("database.grid.menu.insertRow"), icon: "lucide:plus", shortcut: "Ctrl+N", divider: true, onClick: actions.insertRow, disabledReason: block },
    { label: t("database.grid.menu.duplicateRow"), icon: "lucide:copy-plus", shortcut: "Ctrl+D", onClick: actions.duplicateSelected, disabledReason: block },
    {
      label: deleted ? t("database.grid.menu.restoreRow") : t("database.grid.menu.deleteRow"),
      icon: deleted ? "lucide:undo-2" : "lucide:trash-2",
      shortcut: "Del",
      danger: !deleted,
      onClick: actions.toggleDeleteSelected,
      disabledReason: block,
    },
    { label: t("database.grid.menu.openDetail"), icon: "lucide:panel-right", shortcut: "Ctrl+Shift+D", onClick: ctx.openDetail },
  ];
}

export function cellMenuItems(ctx: CellMenuContext): ContextMenuItem[] {
  const { t, actions, meta, hasTable } = ctx;
  const value: Cell = ctx.value === DEFAULT_VALUE ? null : ctx.value;
  const copyAs: ContextMenuItem = {
    label: t("database.grid.menu.copyAs"),
    icon: "lucide:copy",
    children: COPY_FORMATS.map((format) => ({
      label: t("database.grid.menu.formats." + format),
      onClick: () => actions.copy(format),
      disabledReason: format === "sql" && !hasTable ? t("database.grid.disabled.noTable") : undefined,
    })),
  };
  const fk: ContextMenuItem[] =
    meta.foreignKey && ctx.onNavigateForeignKey
      ? [{
          label: t("database.grid.menu.navigateForeignKey"),
          icon: "lucide:arrow-right-to-line",
          shortcut: "F4",
          onClick: () => ctx.onNavigateForeignKey?.(ctx.column, value),
          disabledReason: value === null ? t("database.grid.null") : undefined,
        }]
      : [];
  const extra = ctx.extra.map((item, i) => (i === 0 ? { ...item, divider: true } : item));
  return [
    ...editItems(ctx),
    { label: t("database.grid.menu.copy"), icon: "lucide:copy", shortcut: "Ctrl+C", divider: true, onClick: () => actions.copy("tsv") },
    copyAs,
    { label: t("database.grid.menu.paste"), icon: "lucide:clipboard-paste", shortcut: "Ctrl+V", onClick: actions.pasteFromClipboard, disabledReason: ctx.editable ? undefined : t("database.grid.disabled.readOnly") },
    ...filterItems(ctx, value),
    ...fk,
    ...rowItems(ctx),
    ...extra,
  ];
}

export interface HeaderMenuContext {
  t: TFunction;
  column: number;
  sort?: SortKey[];
  onSortChange?: (sort: SortKey[]) => void;
  layout: ColumnLayoutApi;
  selectColumn: () => void;
  copyName: () => void;
}

export function headerMenuItems(ctx: HeaderMenuContext): ContextMenuItem[] {
  const { t, column, layout, sort, onSortChange } = ctx;
  const pinned = layout.layout.pinned.includes(column);
  const sortItems: ContextMenuItem[] = onSortChange
    ? [
        { label: t("database.grid.header.sortAsc"), icon: "lucide:arrow-up", onClick: () => onSortChange([{ column, descending: false }]) },
        { label: t("database.grid.header.sortDesc"), icon: "lucide:arrow-down", onClick: () => onSortChange([{ column, descending: true }]) },
        ...(sort?.some((key) => key.column === column)
          ? [{ label: t("database.grid.header.clearSort"), icon: "lucide:x", onClick: () => onSortChange(sort.filter((key) => key.column !== column)) }]
          : []),
      ]
    : [];
  const layoutItems: ContextMenuItem[] = [
    { label: t("database.grid.header.selectColumn"), icon: "lucide:rows-3", shortcut: "Ctrl+Space", onClick: ctx.selectColumn },
    { label: t("database.grid.header.autoFit"), icon: "lucide:move-horizontal", onClick: () => layout.autoFit(column) },
    { label: pinned ? t("database.grid.header.unpin") : t("database.grid.header.pin"), icon: pinned ? "lucide:pin-off" : "lucide:pin", onClick: () => layout.setPinned(column, !pinned) },
    { label: t("database.grid.header.hide"), icon: "lucide:eye-off", onClick: () => layout.setHidden(column, true), disabledReason: layout.order.length <= 1 ? t("database.grid.header.hide") : undefined },
    ...(layout.layout.hidden.size ? [{ label: t("database.grid.header.showAll"), icon: "lucide:eye", onClick: layout.showAll }] : []),
  ];
  return [
    ...sortItems,
    ...layoutItems.map((item, i) => (i === 0 && sortItems.length ? { ...item, divider: true } : item)),
    { label: t("database.grid.header.copyName"), icon: "lucide:copy", divider: true, onClick: ctx.copyName },
  ];
}

export function columnsMenuItems(t: TFunction, columns: readonly GridColumn[], layout: ColumnLayoutApi): ContextMenuItem[] {
  const items: ContextMenuItem[] = columns.map((meta, column) => {
    const hidden = layout.layout.hidden.has(column);
    return {
      label: meta.name,
      hint: meta.type,
      icon: hidden ? "lucide:eye-off" : "lucide:eye",
      onClick: () => layout.setHidden(column, !hidden),
    };
  });
  if (layout.layout.hidden.size) items.push({ label: t("database.grid.header.showAll"), icon: "lucide:list-checks", divider: true, onClick: layout.showAll });
  return items;
}
