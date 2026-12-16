import type { MouseEvent, ReactNode } from "react";
import { Icon } from "@iconify/react";
import { useTranslation } from "react-i18next";
import type { DbColumnNode } from "@/services/database";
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

export const columnIcon = (column: Pick<DbColumnNode, "primary_key" | "type_name">) => (column.primary_key ? "lucide:key-round" : FAMILY_ICON[typeFamily(column.type_name)]);

export function ColumnTypeTag({ column }: { column: DbColumnNode }) {
  const { t } = useTranslation();
  return (
    <>
      {column.nullable && <span className="text-3xs italic text-(--t-text-muted) opacity-70">{t("database.workspace.explorer.nullable")}</span>}
      <DetailTag text={column.type_name} />
    </>
  );
}

export const DetailTag = ({ text }: { text: string }) => <span className="min-w-0 truncate text-xs font-mono text-(--t-text-dim)">{text}</span>;

export const CountTag = ({ count }: { count: number | string }) => <span className="text-xs tabular-nums text-(--t-text-dim)">{count}</span>;

export const DATABASE_ICON = "lucide:database";

export function DefaultTag() {
  const { t } = useTranslation();
  return <span className="text-3xs font-semibold uppercase section-label tracking-wide text-(--t-accent)">{t("database.workspace.explorer.default")}</span>;
}

const TRAILING_SHRINK = { none: "shrink-0", column: "", object: "shrink-[1000]" } as const;

interface SchemaTreeRowProps {
  depth: number;
  expanded?: boolean;
  icon: string;
  iconColor?: string;
  label: string;
  trailing?: ReactNode;
  selected?: boolean;
  /** Column rows keep the label whole and the type tag gives way; object rows truncate both, the detail first. */
  leaf?: "column" | "object";
  muted?: boolean;
  title?: string;
  onClick?: () => void;
  onDoubleClick?: () => void;
  onContextMenu?: (e: MouseEvent) => void;
}

export function SchemaTreeRow({
  depth, expanded, icon, iconColor = "var(--t-text-dim)", label, trailing, selected = false, leaf, muted = false, title, onClick, onDoubleClick, onContextMenu,
}: SchemaTreeRowProps) {
  const { hovered, hoverHandlers } = useRowHover();
  return (
    <div
      role="treeitem"
      aria-level={depth + 1}
      aria-expanded={expanded}
      aria-selected={selected}
      title={title}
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
      <span className={`text-sm truncate ${leaf === "column" ? "shrink-0" : "min-w-0"} ${muted ? "italic text-(--t-text-dim)" : leaf ? "text-(--t-text-secondary)" : "text-(--t-text-primary)"}`}>
        {label}
      </span>
      {trailing && (
        <span className={`ml-auto flex items-center gap-1.5 min-w-0 overflow-hidden whitespace-nowrap ${TRAILING_SHRINK[leaf ?? "none"]}`}>{trailing}</span>
      )}
    </div>
  );
}
