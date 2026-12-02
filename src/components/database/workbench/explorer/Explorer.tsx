// Explorer of one session: header (database switcher, session menu), live
// filter, Pinned/Recent sections and the lazily loaded schema tree with
// per-node context menus and the rename/truncate/drop/duplicate dialogs.
import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import { Icon } from "@iconify/react";
import { ContextMenu, type ContextMenuItem } from "@/components/shared/ContextMenu";
import { primaryOnly } from "@/utils/primaryModifier";
import { useDatabaseWorkbench, type WorkbenchSession } from "@/stores/databaseWorkbenchStore";
import { requestCloseSession } from "../closeGuard";
import { useSessionHost } from "../sessionHost";
import { tooltipWithShortcut } from "../results/ToolButton";
import { chordLabel, shortcutLabel } from "../shortcuts";
import { openObjectTab } from "../tabActions";
import { CatalogLoaders } from "./catalogLoaders";
import { ExplorerHeader } from "./ExplorerHeader";
import { ExplorerTree } from "./ExplorerTree";
import { ObjectActionDialog, type ObjectDialogState } from "./ObjectActionDialog";
import { copyItem, objectMenu, schemaMenu, type MenuHandlers } from "./objectMenu";
import type { TreeRow } from "./treeModel";
import { useExplorerTree } from "./useExplorerTree";

function rowMenu(row: TreeRow, session: WorkbenchSession, h: MenuHandlers, t: TFunction): ContextMenuItem[] {
  switch (row.kind) {
    case "object":
      return objectMenu(session, row.object, h, t);
    case "shortcut":
      return objectMenu(session, row.ref, h, t);
    case "schema":
      return schemaMenu(session, row.schema.name, t);
    case "folder":
      return schemaMenu(session, row.schema, t);
    case "column":
      return [copyItem(row.column.name, t), { label: t("database.workbench.explorer.views.structure"), icon: "lucide:table-properties", onClick: () => h.open(row.ref, "structure") }];
    case "index":
      return [copyItem(row.index.name, t)];
    case "foreign-key":
      return [
        copyItem(row.foreignKey.name, t),
        {
          label: t("database.workbench.explorer.openReferenced", { name: row.foreignKey.refTable }),
          icon: "lucide:arrow-up-right",
          onClick: () => h.open({ schema: row.foreignKey.refSchema, name: row.foreignKey.refTable, kind: "table" }),
        },
      ];
    default:
      return [];
  }
}

function FilterBox({
  value,
  onChange,
  inputRef,
  onKeyDown,
}: {
  value: string;
  onChange: (value: string) => void;
  inputRef: React.Ref<HTMLInputElement>;
  onKeyDown: (e: KeyboardEvent<HTMLInputElement>) => void;
}) {
  const { t } = useTranslation();
  return (
    <div className="flex items-center gap-1.5 h-7 mx-1.5 my-1.5 px-2 shrink-0 rounded-md bg-(--t-bg-input) border border-transparent focus-within:border-(--t-accent)">
      <Icon icon="lucide:list-filter" width={13} className="shrink-0 text-(--t-text-dim)" />
      <input
        ref={inputRef}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={onKeyDown}
        spellCheck={false}
        placeholder={tooltipWithShortcut(t("database.workbench.explorer.filter"), chordLabel({ key: "f" }))}
        aria-label={t("database.workbench.explorer.filter")}
        className="flex-1 min-w-0 bg-transparent text-[13px] text-(--t-text-primary) placeholder:text-(--t-text-dim) outline-hidden"
      />
      {value && (
        <button
          type="button"
          aria-label={t("database.workbench.explorer.clearFilter")}
          title={t("database.workbench.explorer.clearFilter")}
          onClick={() => onChange("")}
          className="shrink-0 text-(--t-text-dim) hover:text-(--t-text-primary)"
        >
          <Icon icon="lucide:x" width={13} />
        </button>
      )}
    </div>
  );
}

export function Explorer({ session }: { session: WorkbenchSession }) {
  const { t } = useTranslation();
  const host = useSessionHost();
  const [menu, setMenu] = useState<{ row: TreeRow; pos: { x: number; y: number } } | null>(null);
  const [dialog, setDialog] = useState<ObjectDialogState | null>(null);
  const [treeFocused, setTreeFocused] = useState(false);
  const tree = useExplorerTree(session, (row, pos) => setMenu({ row, pos }));
  const filterRef = useRef<HTMLInputElement>(null);
  const treeRef = useRef<HTMLDivElement>(null);
  const rows = tree.model.rows;

  // The shared context menu closes on outside clicks; Escape matters for keyboard-opened menus.
  useEffect(() => {
    if (!menu) return;
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key !== "Escape") return;
      setMenu(null);
      treeRef.current?.focus();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [menu]);

  const handlers: MenuHandlers = {
    open: (ref, view) => openObjectTab(session.id, ref, { view, defaultSchema: tree.defaultSchema }),
    dialog: (kind, ref) => setDialog({ kind, ref }),
    disconnect: () => requestCloseSession(session.id, host),
  };

  const focusTree = (selectFirst: boolean) => {
    const first = rows.find((r) => r.kind === "object" || r.kind === "shortcut") ?? rows[0];
    if (selectFirst && first) tree.events.onSelect(first);
    treeRef.current?.focus();
  };

  const onFilterKey = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      focusTree(true);
    } else if (e.key === "Enter") {
      const first = rows.find((r) => r.kind === "object" || r.kind === "shortcut");
      if (first) tree.events.onActivate(first);
    } else if (e.key === "Escape") {
      e.stopPropagation();
      if (tree.filter) tree.setFilter("");
      else focusTree(false);
    }
  };

  const onRootKey = (e: KeyboardEvent<HTMLElement>) => {
    if (primaryOnly(e) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === "f") {
      e.preventDefault();
      e.stopPropagation();
      filterRef.current?.focus();
      filterRef.current?.select();
    }
  };

  const items = menu ? rowMenu(menu.row, session, handlers, t) : [];
  return (
    <aside
      aria-label={t("database.workbench.explorer.label")}
      onKeyDown={onRootKey}
      className="flex flex-col h-full min-h-0 min-w-0"
    >
      <ExplorerHeader session={session} handlers={handlers} onCollapseAll={tree.collapseAll} />
      <FilterBox value={tree.filter} onChange={tree.setFilter} inputRef={filterRef} onKeyDown={onFilterKey} />
      <ExplorerTree
        rows={rows}
        selectedId={tree.selectedId}
        focused={treeFocused}
        label={t("database.workbench.explorer.treeLabel", { name: session.database || session.name })}
        events={tree.events}
        treeRef={treeRef}
        onFocusChange={setTreeFocused}
      />
      {tree.filter && !tree.model.filterLoadsAll && (
        <p className="flex items-center gap-1.5 px-2.5 py-1.5 shrink-0 border-t border-(--t-border) text-[11px] text-(--t-text-dim)">
          <Icon icon="lucide:info" width={12} className="shrink-0" />
          <span className="flex-1">{t("database.workbench.explorer.filterHint")}</span>
          <button
            type="button"
            className="shrink-0 underline hover:text-(--t-text-primary)"
            onClick={() => useDatabaseWorkbench.getState().setPaletteOpen(true)}
          >
            {t("database.workbench.explorer.searchAll", { shortcut: shortcutLabel("palette") })}
          </button>
        </p>
      )}
      <CatalogLoaders session={session} wanted={tree.model.wanted} report={tree.report} />
      {menu && items.length > 0 && (
        <ContextMenu
          pos={menu.pos}
          onClose={() => setMenu(null)}
          header={menu.row.kind === "object" ? { title: menu.row.object.name, subtitle: menu.row.object.schema } : undefined}
          items={items}
        />
      )}
      {dialog && <ObjectActionDialog session={session} state={dialog} onClose={() => setDialog(null)} />}
    </aside>
  );
}
