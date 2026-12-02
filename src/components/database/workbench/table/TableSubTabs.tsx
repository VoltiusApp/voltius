// Sub-tab bar of a table tab (Data | Structure | DDL | Relations | Design),
// adapted to the object kind. ←/→ move between tabs, Alt+1…5 jump directly.
import { useRef, type KeyboardEvent } from "react";
import { Icon } from "@iconify/react";
import { useTranslation } from "react-i18next";
import type { ObjectKind } from "@/lib/database/types";
import type { TableView } from "@/stores/databaseWorkbenchStore";
import { tooltipWithShortcut } from "../results/ToolButton";

export const VIEW_ICON: Record<TableView, string> = {
  data: "lucide:table",
  structure: "lucide:columns-3",
  ddl: "lucide:file-code-2",
  relations: "lucide:network",
  design: "lucide:pencil-ruler",
};

/** Sub-tabs an object offers. A new table (empty name) only has the designer. */
export function viewsFor(kind: ObjectKind, isNew: boolean): TableView[] {
  if (isNew) return ["design"];
  if (kind === "table") return ["data", "structure", "ddl", "relations", "design"];
  if (kind === "view" || kind === "materialized-view") return ["data", "structure", "ddl"];
  return ["ddl"];
}

export function subTabId(tabId: string, view: TableView): string {
  return "table-subtab-" + tabId + "-" + view;
}

export function TableSubTabs({ tabId, views, active, onChange }: {
  tabId: string;
  views: readonly TableView[];
  active: TableView;
  onChange: (view: TableView) => void;
}) {
  const { t } = useTranslation();
  const list = useRef<HTMLDivElement>(null);
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key !== "ArrowRight" && e.key !== "ArrowLeft") return;
    e.preventDefault();
    const index = views.indexOf(active);
    const next = views[(index + (e.key === "ArrowRight" ? 1 : -1) + views.length) % views.length];
    onChange(next);
    requestAnimationFrame(() => list.current?.querySelector<HTMLElement>(`[data-view="${next}"]`)?.focus());
  };
  if (views.length < 2) return null;
  return (
    <div ref={list} role="tablist" aria-label={t("database.table.views.label")} onKeyDown={onKeyDown} className="flex items-stretch h-full gap-0.5">
      {views.map((view, index) => {
        const selected = view === active;
        return (
          <button
            key={view}
            id={subTabId(tabId, view)}
            data-view={view}
            type="button"
            role="tab"
            aria-selected={selected}
            aria-controls={selected ? subTabId(tabId, view) + "-panel" : undefined}
            tabIndex={selected ? 0 : -1}
            title={tooltipWithShortcut(t("database.table.views." + view), "Alt+" + (index + 1))}
            onClick={() => onChange(view)}
            className={`relative inline-flex items-center gap-1.5 px-2.5 text-xs font-medium transition-colors outline-hidden focus-visible:bg-(--t-bg-card-hover) ${selected ? "text-(--t-text-primary)" : "text-(--t-text-dim) hover:text-(--t-text-secondary)"}`}
          >
            <Icon icon={VIEW_ICON[view]} width={13} className={selected ? "text-(--t-accent)" : ""} />
            {t("database.table.views." + view)}
            {selected && <span aria-hidden className="absolute left-1.5 right-1.5 bottom-0 h-0.5 rounded-full bg-(--t-accent)" />}
          </button>
        );
      })}
    </div>
  );
}
