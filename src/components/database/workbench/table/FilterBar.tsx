// Filter and sort chips above the data grid: "col op value" chips with an
// enable toggle and remove button, AND/OR, a validated raw WHERE editor and
// sort chips mirrored from the grid header.
import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { Icon } from "@iconify/react";
import { useTranslation } from "react-i18next";
import { describeFilter, validateWhere } from "@/lib/database/browse";
import type { DatabaseEngine, FilterCondition, SortKey } from "@/lib/database/types";
import {
  hasAnyFilter,
  removeFilter,
  removeSort,
  flipSort,
  setConjunction,
  setWhere,
  toggleFilter,
  upsertFilter,
  type FilterState,
} from "./filterChips";
import { FilterPopover, type FilterColumn } from "./FilterPopover";
import { ToolButton } from "../results/ToolButton";
import { denseInputClass } from "./TableUi";

interface Props {
  columns: readonly FilterColumn[];
  state: FilterState;
  onChange: (next: FilterState) => void;
  sort: readonly SortKey[];
  onSortChange: (next: SortKey[]) => void;
  /** Bumped by the view's shortcut to open the add-filter popover. */
  addRequest?: number;
  disabled?: boolean;
  /** Dialect used to validate the raw WHERE text. */
  engine?: DatabaseEngine;
}

type Popover = { kind: "add" } | { kind: "edit"; id: string; anchor: HTMLElement | null };

export function FilterBar({
  columns,
  state,
  onChange,
  sort,
  onSortChange,
  addRequest = 0,
  disabled,
  engine = "postgresql",
}: Props) {
  const { t } = useTranslation();
  const [popover, setPopover] = useState<Popover | null>(null);
  const [whereDraft, setWhereDraft] = useState<string | null>(null);
  const addRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (addRequest > 0) setPopover({ kind: "add" });
  }, [addRequest]);

  const editing = popover?.kind === "edit" ? state.filters.find((f) => f.id === popover.id) : undefined;
  const editAnchor = useMemo(() => ({ current: popover?.kind === "edit" ? popover.anchor : null }), [popover]);
  const anchor = popover?.kind === "edit" ? editAnchor : addRef;
  const submit = (filter: FilterCondition) => {
    onChange(upsertFilter(state, filter));
    setPopover(null);
  };

  return (
    <div
      role="region"
      aria-label={t("database.table.filter.bar")}
      className="flex flex-wrap items-center gap-1 px-2 py-1 min-h-9 border-b border-(--t-border) bg-(--t-bg-base) shrink-0"
    >
      <Icon icon="lucide:filter" width={13} className="text-(--t-text-dim) mx-1 shrink-0" />
      {state.filters.map((filter, index) => (
        <FilterChipView
          key={filter.id}
          filter={filter}
          text={describeFilter(columns[filter.column]?.name ?? "?", filter)}
          join={index > 0 ? t("database.table.filter." + state.conjunction) : null}
          onToggle={() => onChange(toggleFilter(state, filter.id))}
          onEdit={(anchorEl) => setPopover({ kind: "edit", id: filter.id, anchor: anchorEl })}
          onRemove={() => onChange(removeFilter(state, filter.id))}
        />
      ))}
      {state.where.trim() && whereDraft === null && (
        <Chip>
          <button type="button" onClick={() => setWhereDraft(state.where)} title={t("database.table.filter.editWhere")} className="px-1.5 font-mono truncate max-w-[24rem] text-(--t-text-primary)">
            <span className="text-(--t-accent) font-semibold">WHERE</span> {state.where}
          </button>
          <RemoveButton label={t("database.table.filter.removeWhere")} onClick={() => onChange(setWhere(state, ""))} />
        </Chip>
      )}
      <ToolButton
        ref={addRef}
        icon="lucide:plus"
        label={t("database.table.filter.addFilter")}
        text={state.filters.length ? undefined : t("database.table.filter.addFilter")}
        shortcut="Ctrl+Shift+F"
        disabled={disabled || !columns.length}
        aria-haspopup="dialog"
        onClick={() => setPopover({ kind: "add" })}
      />
      <ToolButton
        icon="lucide:code"
        label={t("database.table.filter.whereToggle")}
        pressed={whereDraft !== null}
        disabled={disabled}
        onClick={() => setWhereDraft(whereDraft === null ? state.where : null)}
      />
      {state.filters.length > 1 && (
        <Conjunction value={state.conjunction} onChange={(c) => onChange(setConjunction(state, c))} />
      )}
      {sort.length > 0 && <SortChips sort={sort} columns={columns} onChange={onSortChange} />}
      <span className="flex-1" />
      {hasAnyFilter(state) && (
        <ToolButton
          icon="lucide:filter-x"
          label={t("database.table.filter.clearAll")}
          text={t("database.table.filter.clear")}
          onClick={() => onChange({ ...state, filters: [], where: "" })}
        />
      )}
      {whereDraft !== null && (
        <WhereEditor
          engine={engine}
          value={whereDraft}
          onChange={setWhereDraft}
          onApply={(where) => {
            onChange(setWhere(state, where));
            setWhereDraft(null);
          }}
          onCancel={() => setWhereDraft(null)}
        />
      )}
      {popover && (popover.kind === "add" || editing) && (
        <FilterPopover anchorRef={anchor} columns={columns} editing={editing} onSubmit={submit} onClose={() => setPopover(null)} />
      )}
    </div>
  );
}

function Chip({ children, dim }: { children: ReactNode; dim?: boolean }) {
  return (
    <span
      className={`inline-flex items-center h-6 max-w-full rounded-md border text-xs overflow-hidden ${dim ? "border-dashed border-(--t-border) opacity-60" : "border-(--t-border-hover) bg-(--t-bg-elevated)"}`}
    >
      {children}
    </span>
  );
}

function RemoveButton({ label, onClick }: { label: string; onClick: () => void }) {
  return (
    <button type="button" aria-label={label} title={label} onClick={onClick} className="h-full px-1 text-(--t-text-dim) hover:text-(--t-status-error) hover:bg-(--t-bg-card-hover)">
      <Icon icon="lucide:x" width={11} />
    </button>
  );
}

function FilterChipView({ filter, text, join, onToggle, onEdit, onRemove }: {
  filter: FilterCondition;
  text: string;
  join: string | null;
  onToggle: () => void;
  /** Receives the chip element to anchor the edit popover. */
  onEdit: (anchor: HTMLElement | null) => void;
  onRemove: () => void;
}) {
  const { t } = useTranslation();
  return (
    <>
      {join && <span className="text-[10px] font-semibold uppercase text-(--t-text-dim)">{join}</span>}
      <Chip dim={!filter.enabled}>
        <input
          type="checkbox"
          checked={filter.enabled}
          onChange={onToggle}
          aria-label={t("database.table.filter.toggle", { filter: text })}
          title={t(filter.enabled ? "database.table.filter.disable" : "database.table.filter.enable")}
          className="ml-1.5 checkbox-box-sm"
        />
        <button type="button" onClick={(e) => onEdit(e.currentTarget.parentElement)} title={t("database.table.filter.edit")} className={`px-1.5 truncate max-w-[20rem] font-mono ${filter.enabled ? "text-(--t-text-primary)" : "line-through text-(--t-text-dim)"}`}>
          {text}
        </button>
        <RemoveButton label={t("database.table.filter.remove", { filter: text })} onClick={onRemove} />
      </Chip>
    </>
  );
}

function Conjunction({ value, onChange }: { value: "and" | "or"; onChange: (c: "and" | "or") => void }) {
  const { t } = useTranslation();
  return (
    <div role="group" aria-label={t("database.table.filter.conjunction")} className="inline-flex h-6 rounded-md border border-(--t-border) overflow-hidden text-[10px] font-semibold">
      {(["and", "or"] as const).map((c) => (
        <button
          key={c}
          type="button"
          aria-pressed={value === c}
          onClick={() => onChange(c)}
          className={`px-2 uppercase ${value === c ? "bg-(--t-accent) text-(--t-on-accent)" : "text-(--t-text-secondary) hover:bg-(--t-bg-card-hover)"}`}
        >
          {t("database.table.filter." + c)}
        </button>
      ))}
    </div>
  );
}

function SortChips({ sort, columns, onChange }: { sort: readonly SortKey[]; columns: readonly FilterColumn[]; onChange: (s: SortKey[]) => void }) {
  const { t } = useTranslation();
  return (
    <>
      <span aria-hidden className="mx-1 h-4 w-px bg-(--t-border)" />
      <Icon icon="lucide:arrow-up-down" width={13} className="text-(--t-text-dim) shrink-0" aria-label={t("database.table.filter.sortedBy")} />
      {sort.map((key, index) => {
        const name = columns[key.column]?.name ?? "?";
        const direction = t(key.descending ? "database.table.filter.descending" : "database.table.filter.ascending");
        return (
          <Chip key={key.column}>
            <button type="button" onClick={() => onChange(flipSort(sort, key.column))} title={t("database.table.filter.flipSort", { column: name, direction })} className="flex items-center gap-1 px-1.5 text-(--t-text-primary)">
              {sort.length > 1 && <span className="text-[10px] text-(--t-text-dim) tabular-nums">{index + 1}</span>}
              <Icon icon={key.descending ? "lucide:arrow-down-wide-narrow" : "lucide:arrow-up-narrow-wide"} width={12} className="text-(--t-accent)" />
              <span className="font-mono">{name}</span>
            </button>
            <RemoveButton label={t("database.table.filter.removeSort", { column: name })} onClick={() => onChange(removeSort(sort, key.column))} />
          </Chip>
        );
      })}
    </>
  );
}

function WhereEditor({ engine, value, onChange, onApply, onCancel }: {
  engine: DatabaseEngine;
  value: string;
  onChange: (v: string) => void;
  onApply: (where: string) => void;
  onCancel: () => void;
}) {
  const { t } = useTranslation();
  const [error, setError] = useState<string | null>(null);
  const apply = () => {
    const problem = value.trim() ? validateWhere(value, engine) : null;
    setError(problem);
    if (!problem) onApply(value.trim());
  };
  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Enter") {
      e.preventDefault();
      apply();
    } else if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      onCancel();
    }
  };
  return (
    <div className="basis-full flex items-center gap-1.5 pt-0.5">
      <span className="text-[11px] font-mono font-semibold text-(--t-accent) shrink-0">WHERE</span>
      <input
        autoFocus
        value={value}
        onChange={(e) => {
          onChange(e.target.value);
          setError(null);
        }}
        onKeyDown={onKeyDown}
        aria-label={t("database.table.filter.whereLabel")}
        aria-invalid={!!error}
        placeholder={t("database.table.filter.wherePlaceholder")}
        className={denseInputClass + " font-mono flex-1"}
        spellCheck={false}
      />
      <ToolButton icon="lucide:check" tone="accent" label={t("database.table.filter.applyWhere")} shortcut="Enter" onClick={apply} />
      <ToolButton icon="lucide:x" label={t("database.shared.cancel")} shortcut="Esc" onClick={onCancel} />
      {error && <span role="alert" className="text-[11px] text-(--t-status-error) truncate">{error}</span>}
    </div>
  );
}
