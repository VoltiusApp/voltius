import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { Icon } from "@iconify/react";
import { useTranslation } from "react-i18next";
import type { DbCondition, DbRowFilter } from "@/services/database";
import { useDatabaseStore, useDbConnected, type DbQueryTab } from "@/stores/databaseStore";
import { NO_FILTER, conditionLabel, hasFilter, newConditionId } from "@/lib/database/filters";
import { PickerSurface } from "@/components/shared/PickerSurface";
import { selectableChipStyle } from "@/components/shared/selectableChip";
import { GREYED_CLASS } from "@/components/shared/greyed";
import { Kbd } from "@/components/shared/Kbd";
import { FilterSteps } from "./FilterSteps";
import { rowsTotal } from "./tableScroll";

const QUIET = `flex items-center gap-1.5 h-7 px-2 shrink-0 rounded-lg text-xs text-(--t-text-secondary) enabled:hover:text-(--t-text-primary) ${GREYED_CLASS}`;

function useFilterBlock(sessionId: string): string | null {
  const { t } = useTranslation();
  return useDbConnected(sessionId) ? null : t("database.table.needsConnection");
}

function useSetFilter(sessionId: string) {
  const setTableBrowse = useDatabaseStore((s) => s.setTableBrowse);
  return (filter: DbRowFilter) => void setTableBrowse(sessionId, { filter });
}

export function FilterBar({ sessionId, tab }: { sessionId: string; tab: DbQueryTab }) {
  const { t } = useTranslation();
  const engine = useDatabaseStore((s) => s.sessions[sessionId]?.engine ?? "postgres");
  const setFilter = useSetFilter(sessionId);
  const blocked = useFilterBlock(sessionId);
  const anchorRef = useRef<HTMLElement | null>(null);
  const [open, setOpen] = useState(false);
  const [editing, setEditing] = useState<{ initial: DbCondition | null; key: number }>({ initial: null, key: 0 });
  const { filter } = tab;
  const columns = tab.result?.columns ?? tab.details?.columns ?? null;
  const addBlock = blocked ?? (columns ? null : t("database.filter.columnsLoading"));

  const edit = (anchor: HTMLElement, initial: DbCondition | null) => {
    const same = open && anchorRef.current === anchor;
    anchorRef.current = anchor;
    setOpen(!same);
    if (!same) setEditing((e) => ({ initial, key: e.key + 1 }));
  };
  const apply = (condition: DbCondition) => {
    setOpen(false);
    const known = filter.conditions.some((c) => c.id === condition.id);
    setFilter({
      ...filter,
      conditions: known ? filter.conditions.map((c) => (c.id === condition.id ? condition : c)) : [...filter.conditions, condition],
    });
  };
  const remove = (id: string) => setFilter({ ...filter, conditions: filter.conditions.filter((c) => c.id !== id) });

  return (
    <div className="flex flex-wrap items-center gap-1.5 px-3 py-1.5 shrink-0 border-b border-b-(--t-border)" data-db-filter-bar>
      {filter.conditions.map((c) => (
        <span key={c.id} className={`flex items-center min-w-0 rounded-lg font-mono text-[11px] ${blocked ? "opacity-50" : ""}`} style={selectableChipStyle(true)}>
          <button
            type="button"
            disabled={!!blocked}
            title={blocked ?? t("database.filter.edit")}
            className="min-w-0 max-w-80 truncate pl-2 pr-1 py-1 disabled:cursor-not-allowed"
            onClick={(e) => edit(e.currentTarget, c)}
          >
            {conditionLabel(c, t)}
          </button>
          <button
            type="button"
            disabled={!!blocked}
            aria-label={t("database.filter.remove")}
            title={blocked ?? t("database.filter.remove")}
            className="flex items-center pr-1.5 py-1 enabled:hover:text-(--t-text-primary) disabled:cursor-not-allowed"
            onClick={() => remove(c.id)}
          >
            <Icon icon="lucide:x" width={12} />
          </button>
        </span>
      ))}
      <button
        type="button"
        disabled={!!addBlock}
        title={addBlock ?? undefined}
        className={`${QUIET} border border-dashed border-(--t-border-hover)`}
        onClick={(e) => edit(e.currentTarget, null)}
      >
        <Icon icon="lucide:list-filter" width={13} />
        {t("database.filter.add")}
      </button>
      <WhereField whereText={filter.whereText} blocked={blocked} onApply={(whereText) => setFilter({ ...filter, whereText })} />
      {hasFilter(filter) && (
        <button
          type="button"
          disabled={!!blocked}
          title={blocked ?? t("database.filter.clearTip")}
          className={`${QUIET} ml-auto`}
          onClick={() => setFilter(NO_FILTER)}
        >
          {t("database.filter.clear")}
        </button>
      )}
      <PickerSurface open={open} onClose={() => setOpen(false)} anchorRef={anchorRef} width={320} maxHeight={380} gap={6}>
        <div className="flex flex-col min-h-0 p-1">
          <FilterSteps
            key={editing.key}
            engine={engine}
            columns={columns ?? []}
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
    if (draft.trim() !== whereText.trim()) onApply(draft.trim());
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
      <button type="button" disabled={!!blocked} title={blocked ?? t("database.filter.whereTip")} className={QUIET} onClick={() => setOpen(true)}>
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
  const setFilter = useSetFilter(sessionId);
  const setResultsFilter = useDatabaseStore((s) => s.setResultsFilter);
  const blocked = useFilterBlock(sessionId);
  const text = tab.resultsFilter.trim();
  if (!text || !tab.table || !tab.browse || tab.view !== "data") return null;
  const n = rowsTotal(tab, t);
  return {
    label: n ? t("database.table.searchAll", { n, text }) : t("database.table.searchAllNoCount", { text }),
    blocked,
    run: () => {
      if (blocked) return;
      setResultsFilter(sessionId, "");
      setFilter({ ...tab.filter, conditions: [...tab.filter.conditions, { kind: "search", id: newConditionId(), text }] });
    },
  };
}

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
      onKeyDown={(e) => {
        if (e.key !== "Enter" || !offer || offer.blocked) return;
        e.preventDefault();
        offer.run();
      }}
    >
      {children}
      {offer && focused && (
        <div className="surface-float absolute right-0 top-full z-30 mt-1 w-80 p-1.5">
          <button
            type="button"
            data-db-search-all
            disabled={!!offer.blocked}
            title={offer.blocked ?? undefined}
            className={`flex items-center gap-2 w-full px-2.5 py-1.5 rounded-lg text-left text-xs text-(--t-text-primary) bg-(--t-bg-card-hover) ${GREYED_CLASS}`}
            onMouseDown={(e) => e.preventDefault()}
            onClick={offer.run}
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
