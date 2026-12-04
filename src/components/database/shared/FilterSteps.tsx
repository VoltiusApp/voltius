import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { Icon } from "@iconify/react";
import { useTranslation } from "react-i18next";
import type { DatabaseEngine } from "@/types";
import type { DbColumn, DbCondition, DbFilterOp } from "@/services/database";
import { ToolbarButton } from "@/components/shared/ToolbarButton";
import { ChoiceChip } from "@/components/vault-share/ChoiceChip";
import {
  arity, booleanValue, joinList, newConditionId, operatorLabel, operatorsFor, splitList, typeCategory, valueProblem,
} from "@/lib/database/filters";

export type FilterStepsLayout = "popover" | "sheet";

const SIZE: Record<FilterStepsLayout, {
  text: string; input: string; row: string; chip: string; chipRest?: string; group: string; back: string; pair: string; button: string; footer: string;
}> = {
  popover: {
    text: "text-xs",
    input: "h-8 px-2.5 text-xs",
    row: "px-2 py-1.5 text-xs",
    chip: "px-2 py-1 text-[11px] rounded-lg",
    group: "gap-1",
    back: "w-6 h-6 -ml-0.5",
    pair: "flex items-center gap-2",
    button: "h-7! px-2.5! text-xs!",
    footer: "justify-end",
  },
  sheet: {
    text: "text-sm",
    input: "h-11 px-3 text-sm w-full",
    row: "px-3 py-3 text-sm",
    chip: "px-4 h-11 text-sm rounded-full",
    chipRest: "var(--t-bg-input)",
    group: "gap-2",
    back: "w-11 h-11 -ml-2.5",
    pair: "grid gap-2",
    button: "h-11! px-4! text-sm! flex-1 justify-center rounded-full!",
    footer: "",
  },
};

export const FILTER_INPUT = "form-input min-w-0 flex-1 rounded-lg font-mono outline-hidden bg-(--t-bg-input) border border-(--t-border-hover) text-(--t-text-primary)";

type Target = { search: true } | { search: false; column: DbColumn };

const targetOf = (initial: DbCondition | null, columns: DbColumn[]): Target | null => {
  if (!initial) return null;
  if (initial.kind === "search") return { search: true };
  return { search: false, column: columns.find((c) => c.name === initial.column) ?? { name: initial.column, type_name: "" } };
};

const textsOf = (initial: DbCondition | null): string[] => {
  if (!initial) return [];
  if (initial.kind === "search") return [initial.text];
  return arity(initial.op) === "list" ? [joinList(initial.values)] : initial.values;
};

export function FilterSteps({ engine, columns, initial, layout, onApply, onCancel }: {
  engine: DatabaseEngine;
  columns: DbColumn[];
  initial: DbCondition | null;
  layout: FilterStepsLayout;
  onApply: (condition: DbCondition) => void;
  onCancel: () => void;
}) {
  const [target, setTarget] = useState<Target | null>(() => targetOf(initial, columns));
  const [op, setOp] = useState<DbFilterOp | null>(initial?.kind === "column" ? initial.op : null);
  const [texts, setTexts] = useState<string[]>(() => textsOf(initial));
  const pick = (column: DbColumn) => {
    setTarget({ search: false, column });
    setOp(operatorsFor(engine, column.type_name)[0]);
    setTexts([]);
  };
  if (!target) return <ColumnStep columns={columns} layout={layout} onPick={pick} onCancel={onCancel} />;
  return (
    <ValuesStep
      engine={engine}
      target={target}
      op={op}
      texts={texts}
      layout={layout}
      onOp={setOp}
      onTexts={setTexts}
      onBack={() => setTarget(null)}
      onApply={(make) => onApply(make(initial?.id ?? newConditionId()))}
      onCancel={onCancel}
    />
  );
}

const escapeCancels = (e: KeyboardEvent, onCancel: () => void) => {
  if (e.key !== "Escape") return false;
  e.preventDefault();
  e.stopPropagation();
  onCancel();
  return true;
};

function ColumnStep({ columns, layout, onPick, onCancel }: {
  columns: DbColumn[]; layout: FilterStepsLayout; onPick: (column: DbColumn) => void; onCancel: () => void;
}) {
  const { t } = useTranslation();
  const size = SIZE[layout];
  const [query, setQuery] = useState("");
  const needle = query.trim().toLowerCase();
  const matches = needle ? columns.filter((c) => c.name.toLowerCase().includes(needle)) : columns;
  const keys = (e: KeyboardEvent<HTMLInputElement>) => {
    if (escapeCancels(e, onCancel) || e.key !== "Enter" || !matches[0]) return;
    e.preventDefault();
    onPick(matches[0]);
  };
  return (
    <div className="flex flex-col gap-1.5 min-h-0" data-filter-step="column">
      <input
        autoFocus={layout === "popover"}
        value={query}
        aria-label={t("database.filter.searchColumns")}
        placeholder={t("database.filter.searchColumns")}
        className={`${FILTER_INPUT} flex-none font-sans ${size.input}`}
        onChange={(e) => setQuery(e.target.value)}
        onKeyDown={keys}
      />
      <div className="flex flex-col min-h-0 overflow-y-auto">
        {matches.map((c) => (
          <button
            key={c.name}
            type="button"
            className={`flex items-center gap-3 rounded-lg text-left hover:bg-(--t-bg-card-hover) ${size.row}`}
            onClick={() => onPick(c)}
          >
            <span className="flex-1 min-w-0 truncate text-(--t-text-primary)">{c.name}</span>
            <span className="shrink-0 font-mono text-[10px] text-(--t-text-dim)">{c.type_name}</span>
          </button>
        ))}
        {matches.length === 0 && <p className={`text-(--t-text-dim) ${size.row}`}>{t("database.filter.noColumns")}</p>}
      </div>
    </div>
  );
}

function ValuesStep({ engine, target, op, texts, layout, onOp, onTexts, onBack, onApply, onCancel }: {
  engine: DatabaseEngine;
  target: Target;
  op: DbFilterOp | null;
  texts: string[];
  layout: FilterStepsLayout;
  onOp: (op: DbFilterOp) => void;
  onTexts: (texts: string[]) => void;
  onBack: () => void;
  onApply: (make: (id: string) => DbCondition) => void;
  onCancel: () => void;
}) {
  const { t } = useTranslation();
  const size = SIZE[layout];
  const firstRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (layout === "popover") firstRef.current?.focus();
  }, [op, layout]);

  const type = target.search ? "text" : target.column.type_name;
  const offered: DbFilterOp[] = target.search ? [] : operatorsFor(engine, type);
  const ops = op && !target.search && !offered.includes(op) ? [...offered, op] : offered;
  const shape = target.search ? 1 : op ? arity(op) : 0;
  const category = typeCategory(engine, type);
  const boolean = category === "boolean" && (op === "eq" || op === "ne");
  const items = shape === "list" ? splitList(texts[0] ?? "") : Array.from({ length: shape }, (_, i) => texts[i] ?? "");
  const blankAllowed = !target.search && (op === "eq" || op === "ne") && category === "text";
  const complete = shape === "list" ? items.length > 0 : items.every((v) => v.trim() !== "" || blankAllowed);
  const problem = items.map((v) => valueProblem(engine, type, v)).find((p) => p !== null) ?? null;
  const ready = (target.search || op !== null) && complete && problem === null;

  const apply = () => {
    if (!ready) return;
    if (target.search) onApply((id) => ({ kind: "search", id, text: items[0].trim() }));
    else if (op) {
      const column = target.column.name;
      onApply((id) => ({ kind: "column", id, column, op, values: items }));
    }
  };
  const keys = (e: KeyboardEvent<HTMLInputElement>) => {
    if (escapeCancels(e, onCancel) || e.key !== "Enter") return;
    e.preventDefault();
    apply();
  };
  const setText = (i: number, value: string) => {
    const next = [...texts];
    next[i] = value;
    onTexts(next);
  };
  const input = (i: number, label: string) => (
    <input
      key={i}
      ref={i === 0 ? firstRef : undefined}
      value={texts[i] ?? ""}
      aria-label={label}
      placeholder={label}
      aria-invalid={(shape === "list" ? problem : valueProblem(engine, type, texts[i] ?? "")) !== null || undefined}
      className={`${FILTER_INPUT} ${size.input}`}
      onChange={(e) => setText(i, e.target.value)}
      onKeyDown={keys}
    />
  );
  const value = t("database.filter.value");

  return (
    <div className={`flex flex-col gap-2.5 ${size.text}`} data-filter-step="values">
      <div className="flex items-center gap-2 min-w-0">
        <button
          type="button"
          aria-label={t("database.filter.back")}
          title={t("database.filter.back")}
          className={`flex items-center justify-center rounded-md shrink-0 text-(--t-text-secondary) hover:text-(--t-text-primary) ${size.back}`}
          onClick={onBack}
        >
          <Icon icon="lucide:arrow-left" width={14} />
        </button>
        <span className="truncate font-semibold text-(--t-text-primary)">
          {target.search ? t("database.filter.anyColumnName") : target.column.name}
        </span>
        {!target.search && <span className="shrink-0 font-mono text-[10px] text-(--t-text-dim)">{type}</span>}
      </div>
      {ops.length > 0 && (
        <div role="group" aria-label={t("database.filter.operator")} className={`flex flex-wrap ${size.group}`}>
          {ops.map((o) => (
            <ChoiceChip
              key={o}
              className={size.chip}
              restBackground={size.chipRest}
              label={operatorLabel(o, t)}
              selected={o === op}
              onClick={() => onOp(o)}
            />
          ))}
        </div>
      )}
      {boolean ? (
        <div className="flex gap-1.5">
          {[true, false].map((b) => (
            <ChoiceChip
              key={String(b)}
              className={`${size.chip} font-mono`}
              restBackground={size.chipRest}
              label={String(b)}
              selected={texts[0] === booleanValue(engine, b)}
              onClick={() => onTexts([booleanValue(engine, b)])}
            />
          ))}
        </div>
      ) : shape === 2 ? (
        <div className={size.pair}>
          {input(0, value)}
          {layout === "popover" && <span className="shrink-0 text-(--t-text-secondary)">{t("database.filter.and")}</span>}
          {input(1, value)}
        </div>
      ) : shape === "list" ? (
        <div className="flex">{input(0, t("database.filter.list"))}</div>
      ) : shape === 1 ? (
        <div className="flex">{input(0, target.search ? t("database.filter.searchText") : value)}</div>
      ) : null}
      {problem && <p role="alert" className="text-[11px] text-(--t-status-error)">{t(problem)}</p>}
      <StepFooter layout={layout} ready={ready} onApply={apply} onCancel={onCancel} />
    </div>
  );
}

export function StepFooter({ layout, ready, onApply, onCancel }: {
  layout: FilterStepsLayout; ready: boolean; onApply: () => void; onCancel?: () => void;
}) {
  const { t } = useTranslation();
  const size = SIZE[layout];
  return (
    <div className={`flex items-center gap-2 ${size.footer}`}>
      {layout === "popover" && (
        <ToolbarButton icon="lucide:x" iconSize={14} className={size.button} label={t("common.action.cancel")} onClick={onCancel} />
      )}
      <ToolbarButton
        variant="accent"
        icon="lucide:check"
        iconSize={14}
        className={size.button}
        label={t("database.filter.apply")}
        disabled={!ready}
        onClick={onApply}
      />
    </div>
  );
}
