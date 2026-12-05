import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { tableIcon } from "@/lib/database/schemaObjects";
import { PickerSurface } from "@/components/shared/PickerSurface";
import { FilterInput } from "@/components/shared/ToolbarViewControls";
import { formatNumber } from "@/utils/localeFormat";
import { ToolCheckRow, ToolSmallButton } from "../shared/ToolFrame";

export interface ErPickActions {
  select: (ids: readonly string[], on: boolean) => void;
  all: () => void;
  none: () => void;
  related: () => void;
}

export function ErTablePicker({ tables, selected, blocked, actions }: {
  tables: readonly { id: string; table: string }[]; selected: readonly string[]; blocked: string | null; actions: ErPickActions;
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const anchor = useRef<HTMLSpanElement>(null);
  const chosen = new Set(selected);
  const needle = query.trim().toLowerCase();
  const shown = needle ? tables.filter((item) => item.table.toLowerCase().includes(needle)) : tables;
  const bulk = (key: "all" | "none" | "related") => (
    <ToolSmallButton
      data-er-bulk={key}
      icon={key === "none" ? "lucide:square" : "lucide:square-check"}
      label={t(`database.tools.er.${key}`)}
      blocked={null}
      onRun={actions[key]}
    />
  );

  return (
    <span ref={anchor} className="flex">
      <ToolSmallButton
        data-er-tables
        icon="lucide:list-checks"
        label={`${t("database.tools.er.tables")} · ${formatNumber(chosen.size)}/${formatNumber(tables.length)}`}
        blocked={blocked}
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
            {shown.map((item) => (
              <ToolCheckRow
                key={item.id}
                data-er-pick={item.table}
                label={item.table}
                icon={tableIcon({ kind: "table" })}
                checked={chosen.has(item.id)}
                busy={undefined}
                onToggle={() => actions.select([item.id], !chosen.has(item.id))}
              />
            ))}
          </div>
        </div>
      </PickerSurface>
    </span>
  );
}
