// Grouped, collapsible list of schema differences.
import { useState } from "react";
import { Icon } from "@iconify/react";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import type { SchemaDiffEntry } from "@/lib/database/types";
import { columnSignature, type ChangeKind, type DiffGroup } from "./diffModel";

const CHANGE_STYLE: Record<ChangeKind, { icon: string; color: string }> = {
  create: { icon: "lucide:plus", color: "var(--t-status-connected)" },
  drop: { icon: "lucide:minus", color: "var(--t-status-error)" },
  alter: { icon: "lucide:pencil", color: "var(--t-status-warning)" },
};

function entryText(entry: SchemaDiffEntry, t: TFunction): { sign: ChangeKind; text: string } {
  const p = "database.tools.diff.entry.";
  switch (entry.kind) {
    case "table-added":
      return { sign: "create", text: t(p + "tableAdded") };
    case "table-removed":
      return { sign: "drop", text: t(p + "tableRemoved") };
    case "view-added":
      return { sign: "create", text: t(p + "viewAdded") };
    case "view-removed":
      return { sign: "drop", text: t(p + "viewRemoved") };
    case "view-changed":
      return { sign: "alter", text: t(p + "viewChanged") };
    case "column-added":
      return { sign: "create", text: t(p + "columnAdded", { name: entry.column.name, type: columnSignature(entry.column) }) };
    case "column-removed":
      return { sign: "drop", text: t(p + "columnRemoved", { name: entry.column.name }) };
    case "column-changed":
      return {
        sign: "alter",
        text: t(p + "columnChanged", { name: entry.column, before: columnSignature(entry.before), after: columnSignature(entry.after) }),
      };
    case "index-added":
    case "index-removed":
      return {
        sign: entry.kind === "index-added" ? "create" : "drop",
        text: t(p + (entry.kind === "index-added" ? "indexAdded" : "indexRemoved"), { name: entry.index.name, columns: entry.index.columns.join(", ") }),
      };
    case "foreign-key-added":
    case "foreign-key-removed":
      return {
        sign: entry.kind === "foreign-key-added" ? "create" : "drop",
        text: t(p + (entry.kind === "foreign-key-added" ? "foreignKeyAdded" : "foreignKeyRemoved"), {
          name: entry.foreignKey.name,
          columns: entry.foreignKey.columns.join(", "),
          target: `${entry.foreignKey.refTable}(${entry.foreignKey.refColumns.join(", ")})`,
        }),
      };
  }
}

export function DiffGroups({ groups }: { groups: DiffGroup[] }) {
  const { t } = useTranslation();
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const toggle = (key: string) =>
    setCollapsed((current) => {
      const next = new Set(current);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  return (
    <ul role="tree" aria-label={t("database.tools.diff.differences")} className="flex flex-col py-1">
      {groups.map((group) => {
        const key = group.objectType + ":" + group.name;
        const open = !collapsed.has(key);
        const style = CHANGE_STYLE[group.change];
        return (
          <li key={key} role="treeitem" aria-expanded={open}>
            <button
              type="button"
              onClick={() => toggle(key)}
              className="w-full flex items-center gap-2 px-3 h-[1.867rem] text-left hover:bg-(--t-bg-card-hover)"
            >
              <Icon icon="lucide:chevron-right" width={13} className={`text-(--t-text-dim) transition-transform ${open ? "rotate-90" : ""}`} />
              <Icon icon={style.icon} width={13} style={{ color: style.color }} />
              <Icon icon={group.objectType === "view" ? "lucide:eye" : "lucide:table"} width={13} className="text-(--t-text-dim)" />
              <span className="flex-1 truncate font-medium">{group.name}</span>
              <span className="text-xs text-(--t-text-dim)">{t(`database.tools.diff.change.${group.change}`)}</span>
            </button>
            {open && (
              <ul role="group" className="pb-1">
                {group.entries.map((entry, i) => {
                  const { sign, text } = entryText(entry, t);
                  return (
                    <li key={i} role="treeitem" className="flex items-start gap-2 pl-12 pr-3 py-0.5 text-xs text-(--t-text-secondary)">
                      <Icon icon={CHANGE_STYLE[sign].icon} width={11} className="mt-0.5 shrink-0" style={{ color: CHANGE_STYLE[sign].color }} />
                      <span className="font-mono break-all">{text}</span>
                    </li>
                  );
                })}
              </ul>
            )}
          </li>
        );
      })}
    </ul>
  );
}
