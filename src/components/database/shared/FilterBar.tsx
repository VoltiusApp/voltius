import { useEffect, useRef, useState, type KeyboardEvent, type MouseEvent, type ReactNode } from "react";
import { Icon } from "@iconify/react";
import { useTranslation } from "react-i18next";
import type { DbCondition, DbRowFilter } from "@/services/database";
import { useDatabaseStore, type DbQueryTab } from "@/stores/databaseStore";
import { NO_FILTER, conditionLabel, hasFilter, newConditionId, whereChange } from "@/lib/database/filters";
import { tableColumnsOf } from "@/lib/database/editing";
import { PickerSurface } from "@/components/shared/PickerSurface";
import { selectableChipStyle } from "@/components/shared/selectableChip";
import { GREYED_CLASS } from "@/components/shared/greyed";
import { greyedTapProps } from "@/components/mobile/tapOrExplain";
import { Kbd } from "@/components/shared/Kbd";
import { FilterSteps, type FilterStepsLayout } from "./FilterSteps";
import { rowsTotal } from "./tableScroll";
import { useConnectionBlock, useSchemaTree } from "./useTabDatabase";

const QUIET = `flex items-center gap-1.5 h-7 px-2 shrink-0 rounded-lg text-xs text-(--t-text-secondary) enabled:hover:text-(--t-text-primary) ${GREYED_CLASS}`;

export function useFilterActions(sessionId: string, tab: DbQueryTab) {
  const { t } = useTranslation();
  const engine = useDatabaseStore((s) => s.sessions[sessionId]?.engine ?? "postgres");
  const setTableBrowse = useDatabaseStore((s) => s.setTableBrowse);
  const blocked = useConnectionBlock(sessionId);
  const setFilter = (next: DbRowFilter, also?: { resultsFilter: string }) => void setTableBrowse(sessionId, { filter: next, ...also });
  const tree = useSchemaTree(sessionId, tab.database);
  const { filter } = tab;
  const columns = (tab.table ? tableColumnsOf(tree, tab.table) : null) ?? tab.details?.columns ?? tab.result?.columns ?? null;
  return {
    engine,
    filter,
    blocked,
    columns: columns ?? [],
    addBlock: blocked ?? (columns ? null : t("database.filter.columnsLoading")),
    put: (condition: DbCondition, also?: { resultsFilter: string }) => {
      const known = filter.conditions.some((c) => c.id === condition.id);
      setFilter({
        ...filter,
        conditions: known ? filter.conditions.map((c) => (c.id === condition.id ? condition : c)) : [...filter.conditions, condition],
      }, also);
    },
    remove: (id: string) => setFilter({ ...filter, conditions: filter.conditions.filter((c) => c.id !== id) }),
    setWhere: (whereText: string) => setFilter({ ...filter, whereText }),
    clear: () => setFilter(NO_FILTER),
  };
}

const greyed = (layout: FilterStepsLayout, blocked: string | null, run: (e: MouseEvent<HTMLButtonElement>) => void, tip?: string) =>
  layout === "sheet" ? greyedTapProps(blocked, run) : { disabled: !!blocked, title: blocked ?? tip, onClick: run };

const CHIP: Record<FilterStepsLayout, { chip: string; label: string; remove: string; icon: number }> = {
  popover: { chip: "rounded-lg text-[11px]", label: "max-w-80 pl-2 pr-1 py-1", remove: "pr-1.5 py-1", icon: 12 },
  sheet: { chip: "shrink-0 rounded-full text-sm", label: "max-w-64 h-11 pl-4", remove: "justify-center w-11 h-11", icon: 16 },
};

export function FilterChip({ label, layout, blocked, onEdit, onRemove }: {
  label: string;
  layout: FilterStepsLayout;
  blocked: string | null;
  onEdit: (e: MouseEvent<HTMLButtonElement>) => void;
  onRemove: () => void;
}) {
  const { t } = useTranslation();
  const size = CHIP[layout];
  return (
    <span className={`flex items-center min-w-0 font-mono ${size.chip} ${blocked ? "opacity-50" : ""}`} style={selectableChipStyle(true)}>
      <button
        type="button"
        {...greyed(layout, blocked, onEdit, t("database.filter.edit"))}
        className={`min-w-0 truncate disabled:cursor-not-allowed ${size.label}`}
      >
        {label}
      </button>
      <button
        type="button"
        aria-label={t("database.filter.remove")}
        {...greyed(layout, blocked, onRemove, t("database.filter.remove"))}
        className={`flex items-center shrink-0 enabled:hover:text-(--t-text-primary) disabled:cursor-not-allowed ${size.remove}`}
      >
        <Icon icon="lucide:x" width={size.icon} />
      </button>
    </span>
  );
}

export function FilterBar({ sessionId, tab }: { sessionId: string; tab: DbQueryTab }) {
  const { t } = useTranslation();
  const actions = useFilterActions(sessionId, tab);
  const { filter, blocked } = actions;
  const anchorRef = useRef<HTMLElement | null>(null);
  const [open, setOpen] = useState(false);
  const [editing, setEditing] = useState<{ initial: DbCondition | null; key: number }>({ initial: null, key: 0 });

  const edit = (anchor: HTMLElement, initial: DbCondition | null) => {
    const same = open && anchorRef.current === anchor;
    anchorRef.current = anchor;
    setOpen(!same);
    if (!same) setEditing((e) => ({ initial, key: e.key + 1 }));
  };
  const apply = (condition: DbCondition) => {
    setOpen(false);
    actions.put(condition);
  };

  return (
    <div className="flex flex-wrap items-center gap-1.5 px-3 py-1.5 shrink-0 border-b border-b-(--t-border)" data-db-filter-bar>
      {filter.conditions.map((c) => (
        <FilterChip
          key={c.id}
          label={conditionLabel(c, t)}
          layout="popover"
          blocked={blocked}
          onEdit={(e) => edit(e.currentTarget, c)}
          onRemove={() => actions.remove(c.id)}
        />
      ))}
      <button
        type="button"
        {...greyed("popover", actions.addBlock, (e) => edit(e.currentTarget, null))}
        className={`${QUIET} border border-dashed border-(--t-border-hover)`}
      >
        <Icon icon="lucide:list-filter" width={13} />
        {t("database.filter.add")}
      </button>
      <WhereField whereText={filter.whereText} blocked={blocked} onApply={actions.setWhere} />
      {hasFilter(filter) && (
        <button type="button" {...greyed("popover", blocked, actions.clear, t("database.filter.clearTip"))} className={`${QUIET} ml-auto`}>
          {t("database.filter.clear")}
        </button>
      )}
      <PickerSurface open={open} onClose={() => setOpen(false)} anchorRef={anchorRef} width={320} maxHeight={380} gap={6}>
        <div className="flex flex-col min-h-0 p-1">
          <FilterSteps
            key={editing.key}
            engine={actions.engine}
            columns={actions.columns}
            initial={editing.initial}
            layout="popover"
            onApply={apply}
            onCancel={() => setOpen(false)}
          />
        </div>
      </PickerSurface>
    </div>
  );
}

function WhereField({ whereText, blocked, onApply }: { whereText: string; blocked: string | null; onApply: (whereText: string) => void }) {
  const { t } = useTranslation();
  const [draft, setDraft] = useState(whereText);
  const [open, setOpen] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  useEffect(() => setDraft(whereText), [whereText]);
  useEffect(() => {
    if (open) inputRef.current?.focus();
  }, [open]);

  const commit = () => {
    const next = whereChange(draft, whereText);
    if (next !== null) onApply(next);
  };
  const keys = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Enter") {
      e.preventDefault();
      commit();
    } else if (e.key === "Escape") {
      e.preventDefault();
      if (draft === whereText) e.currentTarget.blur();
      else setDraft(whereText);
    }
  };

  if (!open && !whereText) {
    return (
      <button type="button" {...greyed("popover", blocked, () => setOpen(true), t("database.filter.whereTip"))} className={QUIET}>
        <Icon icon="lucide:code" width={13} />
        WHERE…
      </button>
    );
  }
  return (
    <label
      className={`flex flex-1 items-center gap-2 h-7 min-w-48 px-2.5 rounded-lg bg-(--t-bg-input) border border-(--t-border-hover) ${blocked ? "opacity-50" : ""}`}
      title={blocked ?? t("database.filter.whereTip")}
    >
      <span className="shrink-0 font-mono text-[10px] font-bold tracking-wider text-(--t-text-dim)">WHERE</span>
      <input
        ref={inputRef}
        value={draft}
        disabled={!!blocked}
        aria-label="WHERE"
        placeholder={t("database.filter.wherePlaceholder")}
        spellCheck={false}
        className="flex-1 min-w-0 bg-transparent outline-hidden font-mono text-xs text-(--t-text-primary) disabled:cursor-not-allowed"
        onChange={(e) => setDraft(e.target.value)}
        onKeyDown={keys}
        onBlur={() => {
          commit();
          setOpen(false);
        }}
      />
    </label>
  );
}

export function useSearchAll(sessionId: string, tab: DbQueryTab) {
  const { t } = useTranslation();
  const { put, blocked } = useFilterActions(sessionId, tab);
  const text = tab.resultsFilter.trim();
  if (!text || !tab.table || !tab.browse || tab.view !== "data") return null;
  const n = rowsTotal(tab, t);
  return {
    label: n ? t("database.table.searchAll", { n, text }) : t("database.table.searchAllNoCount", { text }),
    blocked,
    run: () => {
      if (!blocked) put({ kind: "search", id: newConditionId(), text }, { resultsFilter: "" });
    },
  };
}

export const searchAllOnEnter = (offer: ReturnType<typeof useSearchAll>) => (e: KeyboardEvent) => {
  if (e.key !== "Enter" || !offer || offer.blocked) return;
  e.preventDefault();
  offer.run();
};

export function SearchAllOffer({ sessionId, tab, children }: { sessionId: string; tab: DbQueryTab; children: ReactNode }) {
  const offer = useSearchAll(sessionId, tab);
  const [focused, setFocused] = useState(false);
  return (
    <div
      className="relative"
      onFocus={() => setFocused(true)}
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setFocused(false);
      }}
      onKeyDown={searchAllOnEnter(offer)}
    >
      {children}
      {offer && focused && (
        <div className="surface-float absolute right-0 top-full z-30 mt-1 w-80 p-1.5">
          <button
            type="button"
            data-db-search-all
            {...greyed("popover", offer.blocked, offer.run)}
            className={`flex items-center gap-2 w-full px-2.5 py-1.5 rounded-lg text-left text-xs text-(--t-text-primary) bg-(--t-bg-card-hover) ${GREYED_CLASS}`}
            onMouseDown={(e) => e.preventDefault()}
          >
            <Icon icon="lucide:list-filter" width={13} className="shrink-0 text-(--t-accent)" />
            <span className="flex-1 min-w-0 truncate">{offer.label}</span>
            <Kbd>↵</Kbd>
          </button>
        </div>
      )}
    </div>
  );
}
