import type { MouseEvent, ReactNode } from "react";
import { Icon } from "@iconify/react";
import { useTranslation } from "react-i18next";
import type { DbColumnNode, DbSchemaNode, DbTableNode } from "@/services/database";
import { typeFamily, type TypeFamily } from "@/lib/database/values";
import { listRowSurface, useRowHover } from "@/components/shared/ListGrid";

const FAMILY_ICON: Record<TypeFamily, string> = {
  number: "lucide:hash",
  time: "lucide:clock",
  bool: "lucide:toggle-left",
  json: "lucide:braces",
  binary: "lucide:binary",
  uuid: "lucide:fingerprint",
  network: "lucide:network",
  text: "lucide:type",
};

const TABLE_KINDS = [
  { kind: "table", labelKey: "database.workspace.explorer.tables" },
  { kind: "view", labelKey: "database.workspace.explorer.views" },
] as const;

export const tableGroups = (schema: DbSchemaNode | undefined, needle = "") => TABLE_KINDS.map((k) => ({
  ...k,
  tables: schema?.tables.filter((tb) => tb.kind === k.kind && (!needle || tb.name.toLowerCase().includes(needle))) ?? [],
}));

export const tableIcon = (table: Pick<DbTableNode, "kind">) => (table.kind === "view" ? "lucide:eye" : "lucide:table");

export const columnIcon = (column: Pick<DbColumnNode, "primary_key" | "type_name">) => (column.primary_key ? "lucide:key-round" : FAMILY_ICON[typeFamily(column.type_name)]);

export function ColumnTypeTag({ column }: { column: DbColumnNode }) {
  const { t } = useTranslation();
  return (
    <>
      {column.nullable && <span className="text-[10px] italic text-(--t-text-muted) opacity-70">{t("database.workspace.explorer.nullable")}</span>}
      <span className="text-xs font-mono text-(--t-text-dim)">{column.type_name}</span>
    </>
  );
}

export const CountTag = ({ count }: { count: number }) => <span className="text-xs tabular-nums text-(--t-text-dim)">{count}</span>;

export const DATABASE_ICON = "lucide:database";

export function DefaultTag() {
  const { t } = useTranslation();
  return <span className="text-[10px] font-semibold uppercase tracking-wide text-(--t-accent)">{t("database.workspace.explorer.default")}</span>;
}

interface SchemaTreeRowProps {
  depth: number;
  expanded?: boolean;
  icon: string;
  iconColor?: string;
  label: string;
  trailing?: ReactNode;
  selected?: boolean;
  /** Column rows: the label keeps its width and the type tag gives way. */
  leaf?: boolean;
  onClick?: () => void;
  onDoubleClick?: () => void;
  onContextMenu?: (e: MouseEvent) => void;
}

export function SchemaTreeRow({
  depth, expanded, icon, iconColor = "var(--t-text-dim)", label, trailing, selected = false, leaf = false, onClick, onDoubleClick, onContextMenu,
}: SchemaTreeRowProps) {
  const { hovered, hoverHandlers } = useRowHover();
  return (
    <div
      role="treeitem"
      aria-level={depth + 1}
      aria-expanded={expanded}
      aria-selected={selected}
      className="flex items-center gap-1.5 h-7 pr-2 my-px mx-1.5 rounded-lg transition-colors cursor-default select-none"
      style={{ ...listRowSurface({ selected, hovered }), paddingLeft: 6 + depth * 14 }}
      onClick={onClick}
      onDoubleClick={onDoubleClick}
      onContextMenu={onContextMenu}
      {...hoverHandlers}
    >
      {expanded === undefined
        ? <span className="w-3 shrink-0" />
        : <Icon icon={expanded ? "lucide:chevron-down" : "lucide:chevron-right"} width={12} className="shrink-0 text-(--t-text-dim)" />}
      <Icon icon={icon} width={15} className="shrink-0" style={{ color: iconColor }} />
      <span className={`text-sm truncate ${leaf ? "shrink-0 text-(--t-text-secondary)" : "min-w-0 text-(--t-text-primary)"}`}>{label}</span>
      {trailing && (
        <span className={`ml-auto flex items-center gap-1.5 min-w-0 overflow-hidden whitespace-nowrap ${leaf ? "" : "shrink-0"}`}>{trailing}</span>
      )}
    </div>
  );
}
