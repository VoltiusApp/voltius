// Frame of the query tab's side panels (history, saved queries): header with
// title and close button, search field, scrolling body.
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Icon } from "@iconify/react";
import { ToolButton } from "../results/ToolButton";

interface Props {
  title: string;
  icon: string;
  search: string;
  onSearch: (value: string) => void;
  searchLabel: string;
  onClose: () => void;
  actions?: ReactNode;
  toolbar?: ReactNode;
  children: ReactNode;
}

export function SidePanelFrame({ title, icon, search, onSearch, searchLabel, onClose, actions, toolbar, children }: Props) {
  const { t } = useTranslation();
  return (
    <aside
      aria-label={title}
      className="flex flex-col w-72 shrink-0 min-h-0 border-l border-(--t-border) bg-(--t-bg-card)"
    >
      <div className="flex items-center gap-1.5 h-8 pl-3 pr-1 shrink-0 border-b border-(--t-border) bg-(--t-bg-toolbar)">
        <Icon icon={icon} width={13} className="text-(--t-text-dim)" />
        <span className="flex-1 text-xs font-semibold text-(--t-text-primary)">{title}</span>
        {actions}
        <ToolButton icon="lucide:x" label={t("database.shared.close")} onClick={onClose} />
      </div>
      <div className="flex flex-col gap-1.5 p-2 shrink-0 border-b border-(--t-border)">
        <div className="flex items-center gap-1.5 px-2 h-7 rounded-md bg-(--t-bg-input) border border-(--t-border) focus-within:border-(--t-accent)">
          <Icon icon="lucide:search" width={12} className="text-(--t-text-dim) shrink-0" />
          <input
            type="search"
            aria-label={searchLabel}
            placeholder={searchLabel}
            value={search}
            onChange={(e) => onSearch(e.target.value)}
            className="flex-1 min-w-0 bg-transparent text-xs outline-hidden text-(--t-text-primary) placeholder:text-(--t-text-muted)"
          />
        </div>
        {toolbar}
      </div>
      <div className="flex-1 min-h-0 overflow-y-auto">{children}</div>
    </aside>
  );
}
