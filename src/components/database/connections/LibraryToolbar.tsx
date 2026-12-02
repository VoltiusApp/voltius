import { useTranslation } from "react-i18next";
import { ToolbarButton } from "@/components/shared/ToolbarButton";
import { ToolbarDropdown } from "@/components/shared/ToolbarDropdown";
import {
  ToolbarViewControls,
  type LayoutMode,
  type SortMode,
} from "@/components/shared/ToolbarViewControls";
import type { NewConnectionStart } from "./form/draft";

interface Props {
  search: string;
  onSearch: (text: string) => void;
  layout: LayoutMode;
  onLayout: (mode: LayoutMode) => void;
  sort: SortMode;
  onSort: (mode: SortMode) => void;
  tags: string[];
  tagCounts: Record<string, number>;
  tagFilter: string[];
  onTagFilter: (tags: string[]) => void;
  disabled: boolean;
  onNew: (start?: NewConnectionStart) => void;
  onDiscover: () => void;
}

export function LibraryToolbar(props: Props) {
  const { t } = useTranslation();
  const { onNew, disabled } = props;
  return (
    <div className="chrome-toolbar flex flex-wrap items-center gap-2 px-5 py-2.5">
      <ToolbarViewControls
        search={props.search}
        onSearchChange={props.onSearch}
        filterPlaceholder={t("database.connections.toolbar.filter")}
        filterShortcutId="filter"
        filterWidth={200}
        layoutMode={props.layout}
        onLayoutModeChange={props.onLayout}
        sortMode={props.sort}
        onSortModeChange={props.onSort}
        availableTags={props.tags}
        tagCounts={props.tagCounts}
        tagFilter={props.tagFilter}
        onTagFilterChange={props.onTagFilter}
      />
      <div className="ml-auto flex items-center gap-2">
        <ToolbarButton
          icon="lucide:container"
          iconSize={16}
          label={t("database.connections.toolbar.discover")}
          title={t("database.connections.toolbar.discoverTitle") + " (Shift+D)"}
          disabled={disabled}
          onClick={props.onDiscover}
        />
        <span title={t("database.connections.toolbar.new") + " (N)"} className="flex">
          <ToolbarDropdown
            icon="lucide:plus"
            label={t("database.connections.toolbar.new")}
            variant="accent"
            align="right"
            menuWidth={230}
            disabled={disabled}
            onAction={() => onNew()}
            items={[
              { label: t("database.connections.toolbar.newBlank"), icon: "lucide:database", onClick: () => onNew() },
              { label: t("database.connections.toolbar.fromUrl"), icon: "lucide:link", onClick: () => onNew("url") },
              { label: t("database.connections.toolbar.fromPgpass"), icon: "lucide:file-key", onClick: () => onNew("pgpass") },
              { separator: true },
              { label: t("database.connections.toolbar.discover"), icon: "lucide:container", onClick: props.onDiscover },
            ]}
          />
        </span>
      </div>
    </div>
  );
}
