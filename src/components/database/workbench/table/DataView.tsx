// Data sub-tab: filter bar, toolbar, the editable grid with infinite scrolling,
// FK navigation and "filter by value". Reloads that would drop pending edits
// ask first; a structure change waits until pending edits are applied or
// discarded, because they refer to the columns they were made on.
import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { Icon } from "@iconify/react";
import { useTranslation } from "react-i18next";
import { ConfirmModal } from "@/components/shared/ConfirmModal";
import type { ContextMenuItem } from "@/components/shared/ContextMenu";
import { DataGrid, type DataGridHandle } from "@/components/database/grid/DataGrid";
import { changeCount, hasChanges, insertRow } from "@/components/database/grid/pendingChanges";
import { validateWhere } from "@/lib/database/browse";
import { tableInfoFromDetails } from "@/lib/database/catalog";
import { query } from "@/lib/database/client";
import type { Cell, DbObject, FilterOperator, SortKey, TableDetails } from "@/lib/database/types";
import { useDatabaseWorkbench, type TableTab, type WorkbenchSession } from "@/stores/databaseWorkbenchStore";
import { assertWritable, track } from "../sessionActions";
import { notify } from "../results/notify";
import { DataToolbar } from "./DataToolbar";
import { FilterBar } from "./FilterBar";
import {
  EMPTY_FILTERS,
  filterForValue,
  hasAnyFilter,
  remapColumns,
  sanitizeFilters,
  sanitizeSort,
  upsertFilter,
  type FilterState,
} from "./filterChips";
import { ConfirmSqlModal } from "../ConfirmSqlModal";
import { TABLE_CHORDS, matches } from "./tableKeys";
import { incomingReferences, openFilteredTab, outgoingReference } from "./tableNavigation";
import { errorText, formatCount, gridColumns, isProduction, readOnlyReason } from "./tableSupport";
import { Notice, NoticeButton } from "./TableUi";
import { useDataEditing, usePendingChanges } from "./useDataEditing";
import { useTableData, type PageRunner, type TableData } from "./useTableData";

interface Props {
  session: WorkbenchSession;
  tab: TableTab;
  details: TableDetails;
  object?: DbObject;
  /** Bumped by the tab when the data changed elsewhere (truncate). */
  reloadToken: number;
  defaultSchema?: string;
}

function initialState(initial: TableTab["initial"], columnCount: number): FilterState {
  return { ...EMPTY_FILTERS, filters: sanitizeFilters(initial?.filters ?? [], columnCount) };
}

const columnList = (details: TableDetails) => details.columns.map((c) => c.name).join("\0");

/**
 * The structure the view works with. While edits are pending, a changed
 * column list is held back (`held`): the edits address columns by position.
 */
function useHeldDetails(details: TableDetails, dirty: boolean): { details: TableDetails; held: boolean } {
  const [kept, setKept] = useState(details);
  const held = dirty && kept !== details && columnList(kept) !== columnList(details);
  if (!held && kept !== details) setKept(details);
  return { details: held ? kept : details, held };
}

export function DataView({ session, tab, details: latestDetails, object, reloadToken, defaultSchema }: Props) {
  const { t } = useTranslation();
  const pendingState = usePendingChanges();
  const { details, held } = useHeldDetails(latestDetails, hasChanges(pendingState[0]));
  const reason = readOnlyReason(session, details, object);
  const editable = reason === null;
  const table = useMemo(() => tableInfoFromDetails(details, editable), [details, editable]);
  const columns = useMemo(() => gridColumns(details, editable), [details, editable]);
  const [filters, setFilters] = useState(() => initialState(tab.initial, columns.length));
  const [sort, setSort] = useState<SortKey[]>(() => sanitizeSort(tab.initial?.sort ?? [], columns.length));
  const [discardThen, setDiscardThen] = useState<(() => void) | null>(null);
  const [confirmApply, setConfirmApply] = useState(false);
  const [addRequest, setAddRequest] = useState(0);
  const gridRef = useRef<DataGridHandle>(null);
  const validWhere =
    filters.where.trim() && validateWhere(filters.where, session.engine) === null ? filters.where : undefined;

  const run = useCallback<PageRunner>(
    async (kind, statement, maxRows) => {
      // The raw WHERE filter is user SQL: a read-only session refuses writing constructs in it.
      assertWritable(session, statement.sql);
      return track(
        session,
        t(kind === "page" ? "database.table.data.loadLabel" : "database.table.data.countLabel", { table: details.ref.name }),
        () => query(session.id, statement, { maxRows }),
        (sets) => (kind === "page" ? (sets[0]?.rows.length ?? null) : null),
      );
    },
    [session, details.ref.name, t],
  );
  const data = useTableData({ engine: session.engine, table, filters, sort, where: validWhere, estimate: details.rowEstimate, run });
  const { reload } = data;
  const reloadKeeping = useCallback(() => reload({ keepLoaded: true }), [reload]);
  const editing = useDataEditing({ session, table, rows: data.rows, tabId: tab.id, pending: pendingState, onApplied: reloadKeeping });
  const pending = changeCount(editing.changes);

  /** Runs `action` now, or after the user agreed to drop pending edits. */
  const guard = (action: () => void) => {
    if (!hasChanges(editing.changes)) return action();
    setDiscardThen(() => action);
  };
  const changeFilters = (next: FilterState) => guard(() => { editing.discard(); setFilters(next); });
  const changeSort = (next: SortKey[]) => guard(() => { editing.discard(); setSort(next); });
  const refresh = () => guard(() => { editing.discard(); data.reload(); });

  // Navigation into an open tab replaces its filters (tab.initial changes identity).
  const seenInitial = useRef(tab.initial);
  useEffect(() => {
    if (tab.initial === seenInitial.current) return;
    seenInitial.current = tab.initial;
    if (!tab.initial) return;
    const next = initialState(tab.initial, columns.length);
    const nextSort = sanitizeSort(tab.initial.sort ?? [], columns.length);
    guard(() => { editing.discard(); setFilters(next); setSort(nextSort); });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- reacts to navigation only
  }, [tab.initial]);

  // The rows changed elsewhere (table actions): reload, asking first when edits are pending.
  const seenToken = useRef(reloadToken);
  useEffect(() => {
    if (reloadToken === seenToken.current) return;
    seenToken.current = reloadToken;
    guard(() => { editing.discard(); data.reload(); });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- reacts to the token only
  }, [reloadToken]);

  // The structure changed (designer, refresh) and no edits are pending (see
  // useHeldDetails): filters and sort follow their columns by name.
  const names = useMemo(() => details.columns.map((c) => c.name), [details]);
  const seenNames = useRef(names);
  useEffect(() => {
    const before = seenNames.current;
    seenNames.current = names;
    if (before.join("\0") === names.join("\0")) return;
    const moved = remapColumns(filters, sort, before, names);
    setFilters(moved.state);
    setSort(moved.sort);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- reacts to the column list only
  }, [names]);

  const addRow = () => editing.setChanges(insertRow(editing.changes));

  const requestApply = () => {
    if (!pending || editing.applying) return;
    if (isProduction(session)) setConfirmApply(true);
    else void editing.apply();
  };

  const deleteSelected = () => {
    // The grid owns the selection; it marks the selected rows and keeps focus.
    gridRef.current?.deleteSelectedRows();
    gridRef.current?.focus();
  };

  const navigate = (column: number, value: Cell) => {
    const target = outgoingReference(details, column);
    if (target)
      openFilteredTab(session, target.ref, target.column, value, defaultSchema).catch((e) => notify(errorText(e), "error"));
  };

  const extraActions = (row: number, column: number): ContextMenuItem[] => {
    const value = data.rows[row]?.[column];
    if (value === undefined || value === null) return [];
    return incomingReferences(details, column).map((reference, i) => ({
      label: t("database.table.data.showReferencing", { table: reference.ref.name, column: reference.column }),
      icon: "lucide:corner-down-right",
      divider: i === 0,
      onClick: () =>
        void openFilteredTab(session, reference.ref, reference.column, value, defaultSchema).catch((e) =>
          notify(errorText(e), "error")),
    }));
  };

  const onKeyDown = (e: KeyboardEvent) => {
    if (matches(e, TABLE_CHORDS.refresh)) {
      e.preventDefault();
      refresh();
    } else if (matches(e, TABLE_CHORDS.apply)) {
      e.preventDefault();
      requestApply();
    } else if (matches(e, TABLE_CHORDS.addFilter)) {
      e.preventDefault();
      setAddRequest((n) => n + 1);
    } else if (editable && !editing.applying && matches(e, TABLE_CHORDS.addRow)) {
      // Reached only when focus is outside the grid (the grid handles the chord itself).
      e.preventDefault();
      addRow();
    }
  };

  const openImport = () =>
    useDatabaseWorkbench.getState().openTab(session.id, {
      kind: "tool",
      tool: "import",
      title: t("database.table.data.importTitle", { table: details.ref.name }),
      params: { object: details.ref },
    });

  return (
    <div className="flex flex-col h-full min-h-0" onKeyDown={onKeyDown}>
      <DataToolbar
        busy={data.status === "loading" || editing.applying}
        editable={editable}
        pending={pending}
        applying={editing.applying}
        onRefresh={refresh}
        onAddRow={addRow}
        onDeleteRows={deleteSelected}
        onApply={requestApply}
        onDiscard={editing.discard}
        preview={editing.preview}
        exportInput={() => ({ columns: columns.map((c) => c.name), rows: data.rows, engine: session.engine, table: details.ref })}
        fileName={details.ref.name}
        exportTable={{ sessionId: session.id, schema: details.ref.schema, name: details.ref.name }}
        onImport={editable ? openImport : undefined}
        status={<RowStatus data={data} estimate={details.rowEstimate} />}
      />
      <FilterBar
        columns={columns}
        state={filters}
        onChange={changeFilters}
        sort={sort}
        onSortChange={changeSort}
        addRequest={addRequest}
        engine={session.engine}
      />
      {reason && <Notice icon="lucide:lock">{t("database.table.data.readOnly." + reason)}</Notice>}
      {held && (
        <Notice
          tone="warning"
          action={<NoticeButton label={t("database.table.data.discardConfirm")} onClick={editing.discard} />}
        >
          {t("database.table.data.structurePending")}
        </Notice>
      )}

      {data.error && (
        <Notice tone="error" action={<NoticeButton label={t("database.shared.retry")} onClick={refresh} />}>
          {data.error}
        </Notice>
      )}
      {editing.error && (
        <Notice tone="error" action={<NoticeButton label={t("database.table.dismiss")} onClick={editing.clearError} />}>
          {t("database.table.data.applyFailed", { error: editing.error })}
        </Notice>
      )}
      {data.capped && <Notice tone="warning">{t("database.table.data.capped", { count: data.rows.length })}</Notice>}
      <div className="flex-1 min-h-0">
        <DataGrid
          ref={gridRef}
          columns={columns}
          rows={data.rows}
          rowOffset={0}
          editable={editable && !editing.applying}
          changes={editing.changes}
          onChangesChange={editing.setChanges}
          sort={sort}
          onSortChange={changeSort}
          hasMore={data.hasMore && !data.capped}
          loadingMore={data.loadingMore}
          onLoadMore={data.loadMore}
          onFilterByValue={(column: number, value: Cell, op: FilterOperator) =>
            changeFilters(upsertFilter(filters, filterForValue(column, value, op)))}
          onNavigateForeignKey={navigate}
          extraCellActions={extraActions}
          engine={session.engine}
          table={{ schema: details.ref.schema, name: details.ref.name }}
          busy={data.status === "loading" || editing.applying}
          emptyText={t(hasAnyFilter(filters) ? "database.table.data.noMatches" : "database.table.data.empty")}
        />
      </div>
      {discardThen && (
        <ConfirmModal
          tone="warning"
          icon="lucide:undo-2"
          title={t("database.table.data.discardTitle")}
          message={t("database.table.data.discardMessage", { count: pending })}
          confirmLabel={t("database.table.data.discardConfirm")}
          onConfirm={() => {
            const action = discardThen;
            setDiscardThen(null);
            action();
          }}
          onCancel={() => setDiscardThen(null)}
        />
      )}
      {confirmApply && (
        <ConfirmSqlModal
          tone="warning"
          title={t("database.table.data.applyProductionTitle", { count: pending })}
          message={t("database.table.data.applyProductionMessage", { session: session.name })}
          statements={editing.preview().statements}
          error={editing.error}
          busy={editing.applying}
          confirmLabel={t("database.table.data.apply")}
          onConfirm={() => void editing.apply().then((ok) => ok && setConfirmApply(false))}
          onCancel={() => setConfirmApply(false)}
        />
      )}
    </div>
  );
}

function RowStatus({ data, estimate }: { data: TableData; estimate?: number }) {
  const { t } = useTranslation();
  if (data.status === "loading" && !data.rows.length)
    return <span>{t("database.shared.loading")}</span>;
  if (data.status !== "ready" && data.status !== "loading") return null;
  if (!data.rows.length && data.total === 0) return <span>{t("database.table.data.noRows")}</span>;
  const to = formatCount(data.rows.length);
  const total = data.total !== null ? formatCount(data.total) : null;
  return (
    <>
      {(data.counting || data.loadingMore || data.status === "loading") && (
        <Icon icon="lucide:loader-circle" width={12} className="animate-spin" aria-label={t("database.shared.loading")} />
      )}
      <span title={data.countError ?? undefined}>
        {total !== null
          ? t("database.table.data.range", { from: 1, to, total })
          : data.countDeferred && estimate !== undefined
            ? t("database.table.data.rangeEstimate", { from: 1, to, estimate: formatCount(estimate) })
            : t("database.table.data.rangeOpen", { from: 1, to })}
      </span>
      {data.countDeferred && (
        <button type="button" onClick={data.count} className="underline hover:text-(--t-text-primary)" title={t("database.table.data.countHint")}>
          {t("database.table.data.count")}
        </button>
      )}
      {data.countError && (
        <button type="button" onClick={data.count} className="text-(--t-status-error) underline" title={data.countError}>
          {t("database.table.data.countFailed")}
        </button>
      )}
    </>
  );
}
