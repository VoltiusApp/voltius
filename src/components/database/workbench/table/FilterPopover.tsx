// Add/edit one filter: searchable column picker → type-aware operator → value(s).
// Keyboard: type to search, ↑/↓ + Enter to pick a column, Enter in a value
// field applies, Esc closes.
import { useId, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { Icon } from "@iconify/react";
import { useTranslation } from "react-i18next";
import { PickerSurface } from "@/components/shared/PickerSurface";
import { operatorsFor } from "@/lib/database/browse";
import type { FilterCondition, FilterOperator } from "@/lib/database/types";
import { searchMatcher } from "@/utils/search";
import { isFilterComplete, newFilterId, operatorArity } from "./filterChips";
import { ToolButton } from "../results/ToolButton";
import { denseInputClass } from "./TableUi";

export interface FilterColumn {
  name: string;
  type: string;
}

/** i18n key segment per operator (JSON keys cannot be "=" or "<"). */
export const OPERATOR_KEYS: Record<FilterOperator, string> = {
  "=": "eq",
  "!=": "ne",
  "<": "lt",
  "<=": "le",
  ">": "gt",
  ">=": "ge",
  contains: "contains",
  "not-contains": "notContains",
  "starts-with": "startsWith",
  "ends-with": "endsWith",
  like: "like",
  in: "in",
  "not-in": "notIn",
  between: "between",
  "is-null": "isNull",
  "is-not-null": "isNotNull",
};

interface Props {
  anchorRef: { readonly current: HTMLElement | null };
  columns: readonly FilterColumn[];
  /** Existing chip to edit; a new filter is created otherwise. */
  editing?: FilterCondition;
  onSubmit: (filter: FilterCondition) => void;
  onClose: () => void;
}

export function FilterPopover({ anchorRef, columns, editing, onSubmit, onClose }: Props) {
  const [column, setColumn] = useState<number | null>(editing ? editing.column : null);
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      onClose();
    }
  };
  return (
    <PickerSurface open onClose={onClose} anchorRef={anchorRef} width="content" minWidth="19rem" maxHeight={420} glass>
      <div onKeyDown={onKeyDown} className="flex flex-col gap-2 p-1 w-[20rem]">
        {column === null || !columns[column] ? (
          <ColumnStep columns={columns} onPick={setColumn} />
        ) : (
          <ConditionStep
            column={column}
            info={columns[column]}
            editing={editing}
            onBack={editing ? undefined : () => setColumn(null)}
            onSubmit={onSubmit}
            onCancel={onClose}
          />
        )}
      </div>
    </PickerSurface>
  );
}

function ColumnStep({ columns, onPick }: { columns: readonly FilterColumn[]; onPick: (index: number) => void }) {
  const { t } = useTranslation();
  const [search, setSearch] = useState("");
  const [highlight, setHighlight] = useState(0);
  const listId = useId();
  const matches = useMemo(() => {
    const match = searchMatcher(search);
    return columns.flatMap((c, index) => (match(c.name, c.type) ? [{ ...c, index }] : []));
  }, [columns, search]);
  const active = Math.min(highlight, Math.max(0, matches.length - 1));
  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      const step = e.key === "ArrowDown" ? 1 : -1;
      setHighlight((active + step + matches.length) % Math.max(1, matches.length));
    } else if (e.key === "Enter" && matches[active]) {
      e.preventDefault();
      onPick(matches[active].index);
    }
  };
  return (
    <>
      <div className="flex items-center gap-1.5 px-2 h-7 rounded-md bg-(--t-bg-input) border border-(--t-border)">
        <Icon icon="lucide:search" width={12} className="text-(--t-text-dim) shrink-0" />
        <input
          autoFocus
          value={search}
          onChange={(e) => {
            setSearch(e.target.value);
            setHighlight(0);
          }}
          onKeyDown={onKeyDown}
          role="combobox"
          aria-expanded
          aria-controls={listId}
          aria-activedescendant={matches[active] ? listId + "-" + matches[active].index : undefined}
          aria-label={t("database.table.filter.searchColumns")}
          placeholder={t("database.table.filter.searchColumns")}
          className="flex-1 min-w-0 bg-transparent outline-hidden text-xs text-(--t-text-primary)"
        />
      </div>
      <ul id={listId} role="listbox" aria-label={t("database.table.filter.columns")} className="max-h-64 overflow-y-auto flex flex-col">
        {matches.map((c, i) => (
          <li
            key={c.index}
            id={listId + "-" + c.index}
            role="option"
            aria-selected={i === active}
            onMouseEnter={() => setHighlight(i)}
            onClick={() => onPick(c.index)}
            className={`flex items-center gap-2 h-7 px-2 rounded-md cursor-pointer text-xs ${i === active ? "bg-(--t-bg-card-hover) text-(--t-text-primary)" : "text-(--t-text-secondary)"}`}
          >
            <span className="flex-1 truncate font-medium">{c.name}</span>
            <span className="truncate max-w-[45%] font-mono text-[11px] text-(--t-text-dim)">{c.type}</span>
          </li>
        ))}
        {!matches.length && <li className="px-2 py-2 text-xs text-(--t-text-dim)">{t("database.table.filter.noColumns")}</li>}
      </ul>
    </>
  );
}

function ConditionStep({ column, info, editing, onBack, onSubmit, onCancel }: {
  column: number;
  info: FilterColumn;
  editing?: FilterCondition;
  onBack?: () => void;
  onSubmit: (filter: FilterCondition) => void;
  onCancel: () => void;
}) {
  const { t } = useTranslation();
  const operators = useMemo(() => operatorsFor(info.type), [info.type]);
  const [op, setOp] = useState<FilterOperator>(
    editing && editing.column === column ? editing.op : (operators[0] ?? "="),
  );
  const [value, setValue] = useState(editing?.value ?? "");
  const [value2, setValue2] = useState(editing?.value2 ?? "");
  const [id] = useState(() => editing?.id ?? newFilterId());
  const firstValue = useRef<HTMLInputElement>(null);
  const draft: FilterCondition = {
    id,
    column,
    op,
    value: operatorArity(op) === 0 ? "" : value,
    ...(operatorArity(op) === 2 ? { value2 } : {}),
    enabled: editing?.enabled ?? true,
  };
  const complete = isFilterComplete(draft);
  const submit = () => {
    if (complete) onSubmit(draft);
  };
  const onValueKey = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Enter") {
      e.preventDefault();
      submit();
    }
  };
  const arity = operatorArity(op);
  const placeholder = op === "in" || op === "not-in" ? t("database.table.filter.listPlaceholder") : t("database.table.filter.valuePlaceholder");
  return (
    <>
      <div className="flex items-center gap-1.5 min-w-0">
        {onBack && (
          <button type="button" onClick={onBack} aria-label={t("database.table.filter.back")} title={t("database.table.filter.back")} className="h-6 w-6 inline-flex items-center justify-center rounded-md text-(--t-text-dim) hover:bg-(--t-bg-card-hover) hover:text-(--t-text-primary)">
            <Icon icon="lucide:arrow-left" width={13} />
          </button>
        )}
        <span className="text-xs font-semibold text-(--t-text-primary) truncate">{info.name}</span>
        <span className="text-[11px] font-mono text-(--t-text-dim) truncate">{info.type}</span>
      </div>
      <div role="group" aria-label={t("database.table.filter.operator")} className="flex flex-wrap gap-1">
        {operators.map((o) => (
          <button
            key={o}
            type="button"
            aria-pressed={o === op}
            onClick={() => {
              setOp(o);
              requestAnimationFrame(() => firstValue.current?.focus());
            }}
            className={`h-6 px-2 rounded-md border text-[11px] font-medium transition-colors ${o === op ? "border-(--t-accent) bg-[color-mix(in_srgb,var(--t-accent)_14%,transparent)] text-(--t-accent)" : "border-(--t-border) text-(--t-text-secondary) hover:bg-(--t-bg-card-hover)"}`}
          >
            {t("database.table.filter.ops." + OPERATOR_KEYS[o])}
          </button>
        ))}
      </div>
      {arity > 0 && (
        <div className="flex items-center gap-1.5">
          <input
            ref={firstValue}
            autoFocus
            value={value}
            onChange={(e) => setValue(e.target.value)}
            onKeyDown={onValueKey}
            aria-label={t("database.table.filter.value")}
            placeholder={placeholder}
            className={denseInputClass + " font-mono"}
            spellCheck={false}
          />
          {arity === 2 && (
            <>
              <span className="text-[11px] text-(--t-text-dim)">{t("database.table.filter.and")}</span>
              <input
                value={value2}
                onChange={(e) => setValue2(e.target.value)}
                onKeyDown={onValueKey}
                aria-label={t("database.table.filter.value2")}
                placeholder={placeholder}
                className={denseInputClass + " font-mono"}
                spellCheck={false}
              />
            </>
          )}
        </div>
      )}
      <div className="flex justify-end gap-1.5 pt-1">
        <ToolButton icon="lucide:x" label={t("database.shared.cancel")} text={t("database.shared.cancel")} shortcut="Esc" onClick={onCancel} />
        <ToolButton
          tone="accent"
          icon="lucide:check"
          label={editing ? t("database.table.filter.update") : t("database.table.filter.add")}
          text={editing ? t("database.table.filter.update") : t("database.table.filter.add")}
          shortcut="Enter"
          disabled={!complete}
          onClick={submit}
        />
      </div>
    </>
  );
}
