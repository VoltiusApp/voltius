import { Fragment, useMemo } from "react";
import { Icon } from "@iconify/react";
import { useTranslation } from "react-i18next";
import type { DumpEntry } from "@/lib/database/dumpModel";
import { CheckboxBox } from "@/components/shared/Checkbox";
import { ToolbarButton } from "@/components/shared/ToolbarButton";
import { formatNumber } from "@/utils/localeFormat";
import { tableIcon } from "@/lib/database/schemaObjects";
import { EmptyNote } from "../../shared/ResultStates";
import { SMALL_BUTTON } from "../shared/ToolFrame";

const bySchema = (entries: readonly DumpEntry[]) => {
  const groups = new Map<string, DumpEntry[]>();
  for (const e of entries) {
    const group = groups.get(e.schema);
    if (group) group.push(e);
    else groups.set(e.schema, [e]);
  }
  return [...groups];
};

function ObjectRow({ label, icon, checked, nested, busy, onToggle, ...data }: {
  label: string; icon: string; checked: boolean | "mixed"; nested?: boolean; busy: string | undefined; onToggle: () => void;
  "data-dump-object"?: string; "data-dump-schema"?: string;
}) {
  return (
    <button
      {...data}
      type="button"
      role="checkbox"
      aria-checked={checked}
      aria-disabled={!!busy || undefined}
      title={busy}
      onClick={() => { if (!busy) onToggle(); }}
      className={`flex items-center gap-2 w-full min-w-0 py-1.5 pr-3 text-left text-sm hover:bg-(--t-bg-hover) aria-disabled:opacity-50 ${nested ? "pl-9" : "pl-3"}`}
    >
      <CheckboxBox checked={checked} small />
      <Icon icon={icon} width={14} className="shrink-0 text-(--t-text-dim)" />
      <span className={`min-w-0 truncate ${nested ? "text-(--t-text-primary)" : "font-medium text-(--t-text-secondary)"}`}>{label}</span>
    </button>
  );
}

export function DumpObjects({ entries, chosen, loading, busy, onSet }: {
  entries: readonly DumpEntry[];
  chosen: ReadonlySet<string>;
  loading: boolean;
  busy: string | undefined;
  onSet: (keys: readonly string[], on: boolean) => void;
}) {
  const { t } = useTranslation();
  const schemas = useMemo(() => bySchema(entries), [entries]);
  if (!entries.length) return <EmptyNote>{t(loading ? "database.dump.loading" : "database.dump.empty")}</EmptyNote>;
  const all = entries.map((e) => e.key);
  const bulk = (label: string, on: boolean) => (
    <ToolbarButton
      icon={on ? "lucide:square-check" : "lucide:square"}
      iconSize={14}
      className={SMALL_BUTTON}
      label={label}
      aria-disabled={!!busy || undefined}
      title={busy}
      onClick={() => { if (!busy) onSet(all, on); }}
    />
  );
  return (
    <>
      <div className="flex items-center gap-2 shrink-0 px-3 py-2 border-b border-b-(--t-border)">
        <span className="flex-1 min-w-0 truncate text-xs tabular-nums text-(--t-text-dim)">
          {t("database.dump.chosen", { count: chosen.size, n: formatNumber(chosen.size), total: formatNumber(entries.length) })}
        </span>
        {bulk(t("database.dump.all"), true)}
        {bulk(t("database.dump.none"), false)}
      </div>
      <div data-dump-objects className="flex-1 min-h-0 overflow-y-auto py-1">
        {schemas.map(([schema, items]) => {
          const ticked = items.filter((e) => chosen.has(e.key)).length;
          const keys = items.map((e) => e.key);
          return (
            <Fragment key={schema}>
              <ObjectRow
                data-dump-schema={schema}
                label={schema}
                icon="lucide:layers"
                checked={ticked === 0 ? false : ticked === items.length ? true : "mixed"}
                busy={busy}
                onToggle={() => onSet(keys, ticked !== items.length)}
              />
              {items.map((e) => (
                <ObjectRow
                  key={e.key}
                  data-dump-object={e.key}
                  label={e.name}
                  icon={tableIcon({ kind: e.view ? "view" : "table" })}
                  checked={chosen.has(e.key)}
                  nested
                  busy={busy}
                  onToggle={() => onSet([e.key], !chosen.has(e.key))}
                />
              ))}
            </Fragment>
          );
        })}
      </div>
    </>
  );
}
