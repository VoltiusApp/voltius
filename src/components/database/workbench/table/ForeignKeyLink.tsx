// Clickable "schema.table(columns)" link of a foreign key, shared by the
// structure and relations views. `incoming` shows the referencing side.
import { Icon } from "@iconify/react";
import { useTranslation } from "react-i18next";
import type { ForeignKeyInfo, ObjectRef } from "@/lib/database/types";
import { tableRef } from "./tableNavigation";
import { displayName } from "./tableSupport";

export function foreignKeyTarget(fk: ForeignKeyInfo, incoming: boolean): { ref: ObjectRef; columns: string[] } {
  return incoming
    ? { ref: tableRef(fk.schema, fk.table), columns: fk.columns }
    : { ref: tableRef(fk.refSchema, fk.refTable), columns: fk.refColumns };
}

export function foreignKeyText(fk: ForeignKeyInfo, incoming: boolean): string {
  const { ref, columns } = foreignKeyTarget(fk, incoming);
  return displayName(ref) + "(" + columns.join(", ") + ")";
}

export function ForeignKeyLink({ fk, incoming, onOpen }: {
  fk: ForeignKeyInfo;
  incoming: boolean;
  onOpen: (ref: ObjectRef) => void;
}) {
  const { t } = useTranslation();
  const { ref } = foreignKeyTarget(fk, incoming);
  return (
    <button
      type="button"
      onClick={() => onOpen(ref)}
      title={t("database.table.openTable", { table: displayName(ref) })}
      className="inline-flex items-center gap-1 max-w-full text-(--t-accent) hover:underline focus-visible:underline outline-hidden"
    >
      <Icon icon={incoming ? "lucide:arrow-down-left" : "lucide:arrow-up-right"} width={12} className="shrink-0" />
      <span className="font-mono truncate">{foreignKeyText(fk, incoming)}</span>
    </button>
  );
}
