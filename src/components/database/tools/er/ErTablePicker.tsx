import { useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { DbSchemaSnapshot } from "@/services/database";
import { erId } from "@/lib/database/erLayout";
import { tableIcon } from "@/lib/database/schemaObjects";
import { PickerSurface } from "@/components/shared/PickerSurface";
import { FilterInput } from "@/components/shared/ToolbarViewControls";
import { formatNumber } from "@/utils/localeFormat";
import { SMALL_BUTTON, ToolCheckRow, ToolRunButton } from "../shared/ToolFrame";

export interface ErPickActions {
  select: (ids: readonly string[], on: boolean) => void;
  all: () => void;
  none: () => void;
  related: () => void;
}

export function ErTablePicker({ snapshot, selected, blocked, actions }: {
  snapshot: DbSchemaSnapshot | null; selected: readonly string[]; blocked: string | null; actions: ErPickActions;
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const anchor = useRef<HTMLSpanElement>(null);
  const tables = useMemo(
    () => (snapshot?.objects ?? []).filter((o) => !o.view).map((o) => ({ id: erId(o.table.schema, o.table.table), name: o.table.table })),
    [snapshot],
  );
  const chosen = new Set(selected);
  const needle = query.trim().toLowerCase();
  const shown = needle ? tables.filter((table) => table.name.toLowerCase().includes(needle)) : tables;
  const bulk = (key: "all" | "none" | "related") => (
    <ToolRunButton
      data-er-bulk={key}
      variant="neutral"
      icon={key === "none" ? "lucide:square" : "lucide:square-check"}
      iconSize={14}
      className={SMALL_BUTTON}
      label={t(`database.tools.er.${key}`)}
      blocked={null}
      mobile={false}
      onRun={actions[key]}
    />
  );

  return (
    <span ref={anchor} className="flex">
      <ToolRunButton
        data-er-tables
        variant="neutral"
        icon="lucide:list-checks"
        iconSize={14}
        className={SMALL_BUTTON}
        label={`${t("database.tools.er.tables")} · ${formatNumber(chosen.size)}/${formatNumber(tables.length)}`}
        blocked={blocked}
        mobile={false}
        onRun={() => setOpen((o) => !o)}
      />
      <PickerSurface open={open && !blocked} onClose={() => setOpen(false)} anchorRef={anchor} width={300} maxHeight={420} gap={6}>
        <div data-er-picker className="flex flex-col min-h-0 gap-1.5">
          <div className="flex shrink-0">
            <FilterInput full value={query} onChange={setQuery} placeholder={t("database.tools.er.find")} />
          </div>
          <div className="flex shrink-0 items-center gap-1.5">
            {bulk("all")}
            {bulk("none")}
            {bulk("related")}
          </div>
          <div className="flex-1 min-h-0 overflow-y-auto">
            {shown.map((table) => (
              <ToolCheckRow
                key={table.id}
                data-er-pick={table.name}
                label={table.name}
                icon={tableIcon({ kind: "table" })}
                checked={chosen.has(table.id)}
                busy={undefined}
                onToggle={() => actions.select([table.id], !chosen.has(table.id))}
              />
            ))}
          </div>
        </div>
      </PickerSurface>
    </span>
  );
}
