import { useState, type ReactNode } from "react";
import { Icon } from "@iconify/react";
import { useTranslation } from "react-i18next";
import type { DbCondition } from "@/services/database";
import type { DbQueryTab } from "@/stores/databaseStore";
import { conditionLabel, hasFilter, whereChange } from "@/lib/database/filters";
import { formIdentifierProps } from "@/components/shared/Panel";
import { selectableChipStyle } from "@/components/shared/selectableChip";
import BottomSheet from "@/components/mobile/sheets/BottomSheet";
import { greyedTapProps } from "@/components/mobile/tapOrExplain";
import { FilterChip, searchAllOnEnter, useFilterActions, useSearchAll } from "../shared/FilterBar";
import { FILTER_INPUT, FilterSteps, StepFooter } from "../shared/FilterSteps";

type Sheet = { kind: "filter"; initial: DbCondition | null } | { kind: "where" };

const PILL = "shrink-0 flex items-center gap-2 h-11 px-4 rounded-full text-sm text-(--t-text-secondary) aria-disabled:opacity-50";

export function MobileFilterChips({ sessionId, tab, search }: { sessionId: string; tab: DbQueryTab; search?: ReactNode }) {
  const { t } = useTranslation();
  const actions = useFilterActions(sessionId, tab);
  const offer = useSearchAll(sessionId, tab);
  const [sheet, setSheet] = useState<Sheet | null>(null);
  const { filter, blocked } = actions;
  const where = filter.whereText.trim();
  const close = () => setSheet(null);
  const chip = { layout: "sheet" as const, blocked };

  return (
    <>
      {search && <div className="shrink-0" onKeyDown={searchAllOnEnter(offer)}>{search}</div>}
      {offer && (
        <button
          type="button"
          data-mobile-db-search-all
          {...greyedTapProps(offer.blocked, offer.run)}
          className="shrink-0 flex items-center gap-3 mx-4 mb-1 px-4 min-h-11 rounded-xl text-left text-sm text-(--t-text-primary) aria-disabled:opacity-50"
          style={{ background: "var(--t-bg-card)" }}
        >
          <Icon icon="lucide:list-filter" width={18} className="shrink-0 text-(--t-accent)" />
          <span className="flex-1 min-w-0 truncate">{offer.label}</span>
        </button>
      )}
      <div data-mobile-db-filters className="shrink-0 flex items-center gap-2 px-4 py-1 overflow-x-auto scrollbar-none">
        <button
          type="button"
          data-mobile-db-add-filter
          {...greyedTapProps(actions.addBlock, () => setSheet({ kind: "filter", initial: null }))}
          className={`${PILL} border border-dashed border-(--t-border-hover)`}
          style={{ background: "var(--t-bg-card)" }}
        >
          <Icon icon="lucide:list-filter" width={18} />
          {t("database.filter.add")}
        </button>
        {filter.conditions.map((c) => (
          <FilterChip
            key={c.id}
            {...chip}
            label={conditionLabel(c, t)}
            onEdit={() => setSheet({ kind: "filter", initial: c })}
            onRemove={() => actions.remove(c.id)}
          />
        ))}
        {where ? (
          <FilterChip {...chip} label={`WHERE ${where}`} onEdit={() => setSheet({ kind: "where" })} onRemove={() => actions.setWhere("")} />
        ) : (
          <button
            type="button"
            {...greyedTapProps(blocked, () => setSheet({ kind: "where" }))}
            className={`${PILL} font-mono`}
            style={selectableChipStyle(false)}
          >
            <Icon icon="lucide:code" width={18} />
            WHERE…
          </button>
        )}
        {hasFilter(filter) && (
          <button type="button" {...greyedTapProps(blocked, actions.clear)} className={PILL}>
            {t("database.filter.clear")}
          </button>
        )}
      </div>
      {sheet?.kind === "filter" && (
        <BottomSheet title={t(sheet.initial ? "database.filter.edit" : "database.filter.add")} onClose={close}>
          <div className="flex flex-col h-[65vh]">
            <FilterSteps
              engine={actions.engine}
              columns={actions.columns}
              initial={sheet.initial}
              layout="sheet"
              onApply={(condition) => {
                close();
                actions.put(condition);
              }}
              onCancel={close}
            />
          </div>
        </BottomSheet>
      )}
      {sheet?.kind === "where" && (
        <WhereSheet
          whereText={filter.whereText}
          onApply={(text) => {
            close();
            actions.setWhere(text);
          }}
          onClose={close}
        />
      )}
    </>
  );
}

function WhereSheet({ whereText, onApply, onClose }: { whereText: string; onApply: (text: string) => void; onClose: () => void }) {
  const { t } = useTranslation();
  const [draft, setDraft] = useState(whereText);
  const next = whereChange(draft, whereText);
  return (
    <BottomSheet title="WHERE" onClose={onClose}>
      <div className="flex flex-col gap-2.5">
        <textarea
          {...formIdentifierProps}
          value={draft}
          rows={4}
          aria-label="WHERE"
          placeholder={t("database.filter.wherePlaceholder")}
          className={`${FILTER_INPUT} flex-none px-3 py-2.5 text-sm resize-none`}
          onChange={(e) => setDraft(e.target.value)}
        />
        <StepFooter layout="sheet" ready={next !== null} onApply={() => next !== null && onApply(next)} onCancel={onClose} />
      </div>
    </BottomSheet>
  );
}
