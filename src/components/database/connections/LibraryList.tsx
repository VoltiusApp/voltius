import { useState } from "react";
import { useTranslation } from "react-i18next";
import { EmptyState } from "@/components/shared/EmptyState";
import { SectionHeader } from "@/components/shared/SectionHeader";
import { cardGridProps } from "@/components/shared/cardGrid";
import type { LayoutMode } from "@/components/shared/ToolbarViewControls";
import { ConnectionCard, type CardActions } from "./ConnectionCard";
import { groupByFolder, recentEntries, showsRecentSection, type LibraryEntry } from "./libraryModel";
import { isStringList, usePref } from "./prefs";

interface Props {
  entries: LibraryEntry[];
  total: number;
  filtered: boolean;
  layout: LayoutMode;
  openProfileIds: string[];
  openingKey: string | null;
  editingKey: string | null;
  disabled: boolean;
  actions: CardActions;
  onNew: () => void;
  onDiscover: () => void;
}

function CardGroup({
  label,
  entries,
  props,
  focused,
  onFocusChange,
  collapsed,
  onToggle,
}: {
  label: string;
  entries: LibraryEntry[];
  props: Props;
  focused: string | null;
  onFocusChange: (key: string | null) => void;
  collapsed?: boolean;
  onToggle?: () => void;
}) {
  const isList = props.layout === "list";
  return (
    <section aria-label={label} className="mb-5">
      <SectionHeader
        label={label}
        count={entries.length}
        collapsed={collapsed}
        onToggle={onToggle}
      />
      {!collapsed && (
        <div role="list" aria-label={label} {...cardGridProps(props.layout, "wide")}>
          {entries.map((entry) => (
            <ConnectionCard
              key={entry.key}
              entry={entry}
              isList={isList}
              connected={props.openProfileIds.includes(entry.row.id)}
              opening={props.openingKey === entry.key}
              disabled={props.disabled}
              editing={props.editingKey === entry.key}
              focused={focused === entry.key}
              actions={props.actions}
              onFocusChange={onFocusChange}
            />
          ))}
        </div>
      )}
    </section>
  );
}

export function LibraryList(props: Props) {
  const { t } = useTranslation();
  const [collapsed, setCollapsed] = usePref<string[]>("collapsedFolders", [], isStringList);
  const [focused, setFocused] = useState<string | null>(null);
  if (props.total === 0)
    return (
      <EmptyState
        icon="lucide:database"
        title={t("database.connections.empty.title")}
        body={t("database.connections.empty.body")}
        action={[
          { label: t("database.connections.toolbar.newBlank"), onClick: props.onNew },
          { label: t("database.connections.toolbar.discover"), icon: "lucide:container", onClick: props.onDiscover },
        ]}
      />
    );
  if (props.entries.length === 0)
    return (
      <p role="status" className="text-sm text-(--t-text-dim)">
        {t("database.connections.empty.noMatch")}
      </p>
    );
  const recent = showsRecentSection(props.entries, props.filtered) ? recentEntries(props.entries) : [];
  const groups = groupByFolder(props.entries);
  const hasFolders = groups.some((g) => g.folder);
  const toggle = (folder: string) =>
    setCollapsed(collapsed.includes(folder) ? collapsed.filter((f) => f !== folder) : [...collapsed, folder]);
  const shared = { props, focused, onFocusChange: setFocused };
  return (
    <>
      {recent.length > 0 && <CardGroup label={t("database.connections.sections.recent")} entries={recent} {...shared} />}
      {groups.map((group) => {
        const name = group.folder
          ? group.folder
          : hasFolders
            ? t("database.connections.sections.noFolder")
            : t("database.connections.sections.all");
        const id = group.folder || "\u0000";
        return (
          <CardGroup
            key={id}
            label={name}
            entries={group.entries}
            collapsed={hasFolders && !props.filtered && collapsed.includes(id)}
            onToggle={hasFolders ? () => toggle(id) : undefined}
            {...shared}
          />
        );
      })}
    </>
  );
}
