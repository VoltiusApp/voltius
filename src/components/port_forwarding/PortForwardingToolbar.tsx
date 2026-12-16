import { useTranslation } from "react-i18next";
import { Icon } from "@iconify/react";
import { ToolbarViewControls, type LayoutMode, type SortMode } from "@/components/shared/ToolbarViewControls";
import { ToolbarDropdown } from "@/components/shared/ToolbarDropdown";
import { useToolbarResize } from "@/hooks/useToolbarResize";
import type { TunnelType } from "@/types";
import { tunnelTypeChoices } from "./tunnelTypeChoices";

interface Props {
  search: string;
  onSearchChange: (v: string) => void;
  layoutMode: LayoutMode;
  onLayoutModeChange: (v: LayoutMode) => void;
  sortMode: SortMode;
  onSortModeChange: (v: SortMode) => void;
  onNewRule?: (type?: TunnelType) => void;
  onNewFolder?: () => void;
  newFolderBlocked?: string;
  selectedCount?: number;
  onDeleteSelected?: () => void;
}

export function PortForwardingToolbar({
  search, onSearchChange,
  layoutMode, onLayoutModeChange,
  sortMode, onSortModeChange,
  onNewRule, onNewFolder, newFolderBlocked,
  selectedCount = 0,
  onDeleteSelected,
}: Props) {
  const { t } = useTranslation();
  const { compact, rowRef, leftRef, rightRef } = useToolbarResize();

  return (
    <>
      <div ref={rowRef} className="flex items-center gap-2 px-(--bar-gutter) py-2.5 shrink-0 chrome-toolbar">
        <div ref={leftRef} className="flex items-center">
          <ToolbarViewControls
            search={search}
            onSearchChange={onSearchChange}
            filterPlaceholder={t("portForwarding.toolbar.filterPlaceholder")}
            filterShortcutId="filter"
            filterWidth={176}
            layoutMode={layoutMode}
            onLayoutModeChange={onLayoutModeChange}
            sortMode={sortMode}
            onSortModeChange={onSortModeChange}
            customOrder
          />
        </div>

        <div ref={rightRef} className="flex items-center gap-2 ml-auto shrink-0">
          {selectedCount > 0 && onDeleteSelected && (
            <button
              onClick={onDeleteSelected}
              title={t("portForwarding.toolbar.deleteSelected")}
              className="flex items-center gap-2 px-3 h-8 rounded-lg text-sm font-bold tracking-wider transition-colors bg-status-error/10 text-status-error border border-status-error/20 hover:bg-status-error/20"
              type="button"
            >
              <Icon icon="lucide:trash-2" width={15} />
              {!compact && (
                <span>
                  {t("portForwarding.toolbar.deleteButton")}{" "}
                  <span className="opacity-70">({selectedCount})</span>
                </span>
              )}
            </button>
          )}
          <ToolbarDropdown
            icon="lucide:plus"
            label={compact ? undefined : t("portForwarding.toolbar.newRule")}
            onAction={() => onNewRule?.()}
            items={[
              ...(onNewRule ? tunnelTypeChoices(t).map((c) => ({ label: c.label, icon: c.icon, onClick: () => onNewRule(c.type) })) : []),
              ...(onNewRule && onNewFolder ? [{ separator: true } as const] : []),
              ...(onNewFolder ? [{ label: t("portForwarding.toolbar.newFolder"), icon: "lucide:folder-plus", onClick: onNewFolder, disabledReason: newFolderBlocked }] : []),
            ]}
            disabled={!onNewRule}
            variant="accent"
            align="right"
            menuWidth={200}
          />
        </div>
      </div>
    </>
  );
}
