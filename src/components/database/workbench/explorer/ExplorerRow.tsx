// One row of the explorer tree: indentation, chevron, kind icon, label with
// filter highlight, a dim meta column (row estimate, column type, counts) and
// a tooltip with the details (comment, size, nullability, key targets).
import { memo, type CSSProperties, type Ref } from "react";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import { Icon } from "@iconify/react";
import { formatNumber } from "@/utils/localeFormat";
import { formatSize } from "@/components/filetransfer/SFTPTypes";
import { OBJECT_KIND_ICON } from "../icons";
import type { MatchRange, RetryTarget, TreeRow } from "./treeModel";

export interface RowEvents {
  onSelect: (row: TreeRow) => void;
  onToggle: (row: TreeRow) => void;
  onActivate: (row: TreeRow) => void;
  onMenu: (row: TreeRow, pos: { x: number; y: number }) => void;
  onRetry: (target: RetryTarget) => void;
}

const DIM = "text-(--t-text-dim)";

function rowIcon(row: TreeRow): { icon: string; tone?: string } {
  switch (row.kind) {
    case "section":
      return { icon: row.section === "pinned" ? "lucide:pin" : "lucide:history" };
    case "schema":
      return { icon: "lucide:box" };
    case "folder":
    case "group":
      return { icon: row.expanded ? "lucide:folder-open" : "lucide:folder" };
    case "object":
      return { icon: OBJECT_KIND_ICON[row.object.kind], tone: "text-(--t-text-secondary)" };
    case "shortcut":
      return { icon: OBJECT_KIND_ICON[row.ref.kind], tone: "text-(--t-text-secondary)" };
    case "column":
      if (row.column.primaryKeyOrdinal > 0) return { icon: "lucide:key-round", tone: "text-(--t-status-warning)" };
      if (row.foreignKey) return { icon: "lucide:link-2", tone: "text-(--t-accent)" };
      return { icon: "lucide:rectangle-horizontal" };
    case "index":
      return { icon: row.index.unique ? "lucide:fingerprint" : "lucide:arrow-down-a-z" };
    case "foreign-key":
      return { icon: "lucide:link-2", tone: "text-(--t-accent)" };
    case "status":
      return row.status === "error"
        ? { icon: "lucide:circle-alert", tone: "text-(--t-status-error)" }
        : { icon: row.status === "loading" ? "lucide:loader-circle" : "lucide:circle-dashed" };
  }
}

function rowLabel(row: TreeRow, t: TFunction): string {
  switch (row.kind) {
    case "section":
      return t("database.workbench.explorer." + row.section);
    case "folder":
      return t("database.shared.objectKinds." + row.objectKind);
    case "group":
      return t("database.workbench.explorer.groups." + row.group);
    case "status":
      if (row.status === "error") return row.error ?? t("database.workbench.explorer.loadFailed");
      return t(row.status === "loading" ? "database.shared.loading" : "database.workbench.explorer.empty");
    default:
      return row.label;
  }
}

function rowMeta(row: TreeRow): string | undefined {
  switch (row.kind) {
    case "section":
    case "group":
      return String(row.count);
    case "folder":
      return row.count === undefined ? undefined : String(row.count);
    case "object":
      return row.object.rowEstimate === undefined || row.object.rowEstimate < 0
        ? undefined
        : formatNumber(row.object.rowEstimate, { notation: "compact" });
    case "shortcut":
      return row.ref.schema;
    case "column":
      return row.column.type;
    case "index":
      return row.index.columns.join(", ");
    case "foreign-key":
      return "→ " + row.foreignKey.refTable;
    default:
      return undefined;
  }
}

function rowTooltip(row: TreeRow, t: TFunction): string | undefined {
  if (row.kind === "object") {
    const o = row.object;
    const lines = [o.schema + "." + o.name, t("database.shared.objectKind." + o.kind)];
    if (o.comment) lines.push(o.comment);
    const stats = [];
    if (o.rowEstimate !== undefined && o.rowEstimate >= 0)
      stats.push(t("database.workbench.explorer.rowEstimate", { rows: formatNumber(o.rowEstimate) }));
    if (o.sizeBytes !== undefined) stats.push(formatSize(o.sizeBytes));
    if (stats.length) lines.push(stats.join(" · "));
    return lines.join("\n");
  }
  if (row.kind === "column") {
    const c = row.column;
    const head = [c.name, c.type, c.nullable ? "" : "NOT NULL", c.defaultValue ? "DEFAULT " + c.defaultValue : ""];
    return [head.filter(Boolean).join(" "), c.comment ?? ""].filter(Boolean).join("\n");
  }
  if (row.kind === "index")
    return row.index.name + " (" + row.index.columns.join(", ") + ")" + (row.index.unique ? " UNIQUE" : "");
  if (row.kind === "foreign-key") {
    const fk = row.foreignKey;
    return fk.columns.join(", ") + " → " + fk.refSchema + "." + fk.refTable + " (" + fk.refColumns.join(", ") + ")";
  }
  if (row.kind === "shortcut") return row.ref.schema + "." + row.ref.name;
  if (row.kind === "status" && row.error) return row.error;
  return undefined;
}

function Highlight({ text, match, className }: { text: string; match?: MatchRange; className: string }) {
  if (!match) return <span className={className}>{text}</span>;
  const [from, to] = match;
  return (
    <span className={className}>
      {text.slice(0, from)}
      <mark className="rounded-[2px] bg-[color-mix(in_srgb,var(--t-accent)_30%,transparent)] text-(--t-text-bright)">
        {text.slice(from, to)}
      </mark>
      {text.slice(to)}
    </span>
  );
}

function labelClass(row: TreeRow): string {
  if (row.kind === "section") return "truncate text-[11px] font-semibold uppercase tracking-wider " + DIM;
  if (row.kind === "schema") return "truncate font-medium text-(--t-text-primary)";
  if (row.kind === "status") return "truncate italic " + (row.status === "error" ? "text-(--t-status-error)" : DIM);
  if (row.kind === "group" || row.kind === "folder") return "truncate text-(--t-text-secondary)";
  return "truncate text-(--t-text-primary)";
}

export const ExplorerRow = memo(function ExplorerRow({
  row, domId, index, selected, focused, events, style, measureRef,
}: {
  row: TreeRow;
  domId: string;
  index: number;
  selected: boolean;
  focused: boolean;
  events: RowEvents;
  style?: CSSProperties;
  measureRef?: Ref<HTMLDivElement>;
}) {
  const { t } = useTranslation();
  const icon = rowIcon(row);
  const meta = rowMeta(row);
  const folderLike = row.kind === "section" || row.kind === "schema" || row.kind === "folder" || row.kind === "group";
  const tint = selected
    ? focused
      ? "bg-[color-mix(in_srgb,var(--t-accent)_22%,transparent)]"
      : "bg-[color-mix(in_srgb,var(--t-accent)_12%,transparent)]"
    : "hover:bg-(--t-bg-card-hover)";
  return (
    <div
      ref={measureRef}
      id={domId}
      data-index={index}
      role="treeitem"
      aria-level={row.depth + 1}
      aria-expanded={row.expandable ? row.expanded : undefined}
      aria-selected={selected}
      title={rowTooltip(row, t)}
      style={{ paddingLeft: 6 + row.depth * 14, ...style }}
      className={`flex items-center gap-1.5 h-[1.6rem] pr-2 text-[13px] cursor-default select-none ${tint}`}
      onClick={() => {
        events.onSelect(row);
        if (folderLike) events.onToggle(row);
      }}
      onDoubleClick={() => {
        if (!folderLike) events.onActivate(row);
      }}
      onContextMenu={(e) => {
        e.preventDefault();
        events.onSelect(row);
        events.onMenu(row, { x: e.clientX, y: e.clientY });
      }}
    >
      <span
        aria-hidden
        className={`flex items-center justify-center size-4 shrink-0 ${DIM}`}
        onClick={(e) => {
          if (!row.expandable || folderLike) return;
          e.stopPropagation();
          events.onSelect(row);
          events.onToggle(row);
        }}
      >
        {row.expandable && (
          <Icon icon="lucide:chevron-right" width={13} className={`transition-transform ${row.expanded ? "rotate-90" : ""}`} />
        )}
      </span>
      <Icon
        icon={icon.icon}
        width={14}
        className={`shrink-0 ${icon.tone ?? DIM} ${row.kind === "status" && row.status === "loading" ? "animate-spin" : ""}`}
      />
      <Highlight text={rowLabel(row, t)} match={row.match} className={`min-w-0 ${labelClass(row)}`} />
      {row.kind === "status" && row.retry && (
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            if (row.retry) events.onRetry(row.retry);
          }}
          className="shrink-0 text-xs underline text-(--t-text-secondary) hover:text-(--t-text-primary)"
        >
          {t("database.shared.retry")}
        </button>
      )}
      {meta && (
        <span className={`ml-auto pl-2 shrink-0 max-w-[45%] truncate text-[11px] tabular-nums ${DIM}`}>{meta}</span>
      )}
    </div>
  );
});
