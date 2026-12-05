import { useTranslation } from "react-i18next";
import type { DbPrincipal, DbPrincipalId } from "@/services/database";
import { principalKey, sameId } from "@/lib/database/usersModel";
import { FilterInput } from "@/components/shared/ToolbarViewControls";
import MobileListRow from "@/components/mobile/MobileListRow";
import MobileFilterBar from "@/components/mobile/MobileFilterBar";
import { tapOrExplain } from "@/components/mobile/tapOrExplain";
import { EmptyNote } from "../../shared/ResultStates";
import { IconOnlyButton } from "../../shared/IconOnlyButton";
import { SMALL_BUTTON } from "../shared/ToolFrame";
import { MOBILE_SCROLL, RowCard } from "../monitor/monitorParts";
import { BlockedButton, ICON_BUTTON, KindIcon, PrincipalBadges, U, nameOf, principalSummary } from "./usersParts";

/** SQL Server logins with no user in this database are listed apart, after everything else. */
const groups = (rows: DbPrincipal[]) => [
  { key: "principals", rows: rows.filter((p) => p.kind !== "login") },
  { key: "logins", rows: rows.filter((p) => p.kind === "login") },
].filter((g) => g.rows.length);

interface ListProps {
  rows: DbPrincipal[];
  filter: string;
  empty: string;
  createBlocked: string | null;
  refreshBlocked: string | null;
  loading: boolean;
  onFilter: (filter: string) => void;
  onCreate: () => void;
  onRefresh: () => void;
}

const GroupHeading = ({ group }: { group: string }) => {
  const { t } = useTranslation();
  return group === "logins" ? <h4 data-users-group={group} className="px-3 pt-3 pb-1 text-xs font-semibold text-(--t-text-secondary)">{t(`${U}.group.logins`)}</h4> : null;
};

export function PrincipalList({ rows, filter, empty, createBlocked, refreshBlocked, loading, selected, onFilter, onCreate, onRefresh, onSelect }: ListProps & {
  selected: DbPrincipalId | null; onSelect: (id: DbPrincipalId) => void;
}) {
  const { t } = useTranslation();
  return (
    <div data-users-list="" className="flex flex-col min-h-0 h-full">
      <div className="flex items-center gap-2 px-3 py-2 shrink-0 border-b border-b-(--t-border)">
        <FilterInput full value={filter} onChange={onFilter} placeholder={t(`${U}.filter`)} />
        <BlockedButton
          data-users-refresh=""
          compact
          icon="lucide:refresh-cw"
          iconSize={14}
          label={t(`${U}.refresh`)}
          aria-label={t(`${U}.refresh`)}
          aria-busy={loading || undefined}
          className={ICON_BUTTON}
          blocked={refreshBlocked}
          onRun={onRefresh}
        />
        <BlockedButton
          data-users-create=""
          icon="lucide:user-plus"
          iconSize={14}
          label={t(`${U}.action.create`)}
          className={`shrink-0 ${SMALL_BUTTON}`}
          blocked={createBlocked}
          onRun={onCreate}
        />
      </div>
      {rows.length ? (
        <div className="flex-1 min-h-0 overflow-y-auto py-1">
          {groups(rows).map((g) => (
            <div key={g.key}>
              <GroupHeading group={g.key} />
              {g.rows.map((p) => (
                <button
                  key={principalKey(p.id)}
                  type="button"
                  data-users-principal={principalKey(p.id)}
                  data-selected={(selected && sameId(selected, p.id)) || undefined}
                  className="flex items-center gap-2 w-full min-w-0 px-3 py-1.5 text-left text-sm text-(--t-text-primary) hover:bg-(--t-bg-card-hover) data-selected:bg-[color-mix(in_srgb,var(--t-accent)_14%,transparent)]"
                  title={principalSummary(t, p)}
                  onClick={() => onSelect(p.id)}
                >
                  <KindIcon kind={p.kind} />
                  <span className="min-w-0 truncate">{nameOf(p)}</span>
                  <PrincipalBadges principal={p} />
                </button>
              ))}
            </div>
          ))}
        </div>
      ) : <EmptyNote>{empty}</EmptyNote>}
    </div>
  );
}

export const KindTile = ({ principal }: { principal: DbPrincipal }) => (
  <span className="shrink-0 flex items-center justify-center w-10 h-10 rounded-lg bg-(--t-bg-input)">
    <KindIcon kind={principal.kind} size={18} className="text-(--t-text-secondary)!" />
  </span>
);

export function MobilePrincipalList({ rows, filter, empty, createBlocked, refreshBlocked, loading, onFilter, onCreate, onRefresh, onOpen }: ListProps & {
  onOpen: (id: DbPrincipalId) => void;
}) {
  const { t } = useTranslation();
  return (
    <div data-users-list="" className="flex flex-col flex-1 min-h-0">
      <MobileFilterBar
        attr="users-filter"
        value={filter}
        onChange={onFilter}
        placeholder={t(`${U}.filter`)}
        inset="px-4 pt-3 pb-2"
        trailing={[
          { key: "refresh", icon: "lucide:refresh-cw", label: t(`${U}.refresh`), blocked: refreshBlocked, run: onRefresh },
          { key: "create", icon: "lucide:user-plus", label: t(`${U}.action.create`), blocked: createBlocked, run: onCreate },
        ].map((b) => (
          <IconOnlyButton
            key={b.key}
            {...{ [`data-users-${b.key}`]: "" }}
            icon={b.icon}
            size={20}
            label={b.label}
            aria-disabled={!!b.blocked || undefined}
            aria-busy={(b.key === "refresh" && loading) || undefined}
            className="w-10 h-10 rounded-full text-(--t-text-secondary) aria-disabled:opacity-50"
            onClick={tapOrExplain(b.blocked, b.run)}
          />
        ))}
      />
      {rows.length ? (
        <div className={MOBILE_SCROLL} style={{ overscrollBehavior: "contain" }}>
          {groups(rows).map((g) => (
            <div key={g.key}>
              {g.key === "logins" && <div className="px-4"><GroupHeading group={g.key} /></div>}
              <RowCard
                rows={g.rows}
                rowKey={(p) => principalKey(p.id)}
                render={(p) => (
                  <MobileListRow
                    attr="users-principal"
                    id={principalKey(p.id)}
                    leading={<KindTile principal={p} />}
                    title={<><span className="truncate">{nameOf(p)}</span><PrincipalBadges principal={p} /></>}
                    name={nameOf(p)}
                    subtitle={principalSummary(t, p)}
                    onTap={() => onOpen(p.id)}
                  />
                )}
              />
            </div>
          ))}
        </div>
      ) : <EmptyNote>{empty}</EmptyNote>}
    </div>
  );
}
