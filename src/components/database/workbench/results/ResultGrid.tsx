// One result set: info bar (rows, truncation + "load all", elapsed, edit
// state, apply/discard, export) above the data grid. Simple single-table
// SELECTs with the full primary key are editable in place; pending edits are
// registered as unsaved work of the tab until applied or discarded.
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Icon } from "@iconify/react";
import { applyEdits, MAX_ROWS_LIMIT } from "@/lib/database/client";
import type { ResultSet } from "@/lib/database/types";
import { DataGrid } from "@/components/database/grid/DataGrid";
import { changeCount, emptyChanges, toGridEdits, type PendingChanges } from "@/components/database/grid/pendingChanges";
import { findSession, type WorkbenchSession } from "@/stores/databaseWorkbenchStore";
import { beforeExecute, track } from "../sessionActions";
import { representativeSql } from "../query/editableResult";
import { setUnsaved, type UnsavedSource } from "../table/unsavedRegistry";
import type { ExecutedResult } from "./executedResult";
import { ExportMenu } from "./ExportMenu";
import { notify } from "./notify";
import { ToolButton } from "./ToolButton";
import { useEditableResult, type EditState } from "./useEditableResult";

interface Props {
  session: WorkbenchSession;
  /** Query tab that shows the grid (unsaved-work registry). */
  tabId: string;
  /** Stable key of this grid within the tab; survives in-place re-runs. */
  gridKey: string;
  result: ExecutedResult;
  set: ResultSet;
  /** 1-based number of this grid among the run's result sets. */
  index: number;
  running: boolean;
  onLoadAll?: (result: ExecutedResult) => void;
  onReload?: (result: ExecutedResult) => void;
}

function EditBadge({ state }: { state: EditState }) {
  const { t } = useTranslation();
  if (state.status === "checking") return null;
  const editable = state.status === "editable";
  const text = editable
    ? t("database.results.grid.editable", { table: state.table.name })
    : t("database.results.grid.readOnly." + state.reason, { table: state.table ?? "" });
  return (
    <span
      className="inline-flex items-center gap-1 text-(--t-text-dim)"
      title={text}
      aria-label={text}
    >
      <Icon icon={editable ? "lucide:pencil" : "lucide:lock"} width={12} />
      {editable && <span className="truncate max-w-48">{state.table.name}</span>}
    </span>
  );
}

export function ResultGrid({ session, tabId, gridKey, result, set, index, running, onLoadAll, onReload }: Props) {
  const { t } = useTranslation();
  const edit = useEditableResult(session, result, set);
  const [pending, setPending] = useState<{ rows: ResultSet["rows"]; changes: PendingChanges }>({
    rows: set.rows,
    changes: emptyChanges(),
  });
  const [applying, setApplying] = useState(false);
  const changes = pending.rows === set.rows ? pending.changes : emptyChanges();
  const count = changeCount(changes);
  const editable = edit.status === "editable" && !running && !applying;
  const canLoadAll = set.truncated && result.readOnly && result.maxRows < MAX_ROWS_LIMIT && !!onLoadAll;
  const source: UnsavedSource = `result:${gridKey}`;
  const dirty = count > 0;

  useEffect(() => setUnsaved(tabId, dirty, source), [tabId, dirty, source]);
  // Pending edits live in this component; once it unmounts they are gone.
  useEffect(() => () => setUnsaved(tabId, false, source), [tabId, source]);


  async function apply() {
    if (edit.status !== "editable" || !count) return;
    const table = edit.table;
    const edits = toGridEdits(changes, set.rows);
    setApplying(true);
    try {
      await track(
        session,
        t("database.results.grid.applyLabel", { table: table.name }),
        async () => {
          for (const e of edits) await beforeExecute(session.id, representativeSql(session.engine, table, e));
          const inTransaction = findSession(session.id)?.transaction.open ?? false;
          await applyEdits(session, table, edits, inTransaction);
        },
        () => edits.length,
      );
      setPending({ rows: set.rows, changes: emptyChanges() });
      notify(t("database.results.grid.applied", { count: edits.length, table: table.name }));
      onReload?.(result);
    } catch (error) {
      notify(t("database.results.grid.applyFailed", { error: String(error) }), "error");
    } finally {
      setApplying(false);
    }
  }

  const exportInput = () => ({
    columns: set.columns,
    rows: set.rows,
    engine: session.engine,
    table: edit.status === "editable" ? { schema: edit.table.schema, name: edit.table.name } : undefined,
  });

  return (
    <div className="flex flex-col h-full min-h-0">
      <div className="flex items-center gap-3 h-8 px-2 shrink-0 border-b border-(--t-border) bg-(--t-bg-toolbar) text-xs text-(--t-text-secondary)">
        <span className="tabular-nums font-medium text-(--t-text-primary)">
          {t("database.results.grid.rows", { count: set.rows.length })}
        </span>
        {set.truncated && (
          <span className="inline-flex items-center gap-1 text-(--t-status-warning)">
            <Icon icon="lucide:scissors" width={12} />
            {t("database.results.grid.truncated", { count: set.rows.length })}
          </span>
        )}
        {canLoadAll && (
          <ToolButton
            icon="lucide:chevrons-down"
            label={t("database.results.grid.loadAll", { max: MAX_ROWS_LIMIT.toLocaleString() })}
            text={t("database.results.grid.loadAll", { max: MAX_ROWS_LIMIT.toLocaleString() })}
            disabled={running || count > 0}
            onClick={() => onLoadAll?.(result)}
          />
        )}
        <span className="tabular-nums text-(--t-text-dim)">{t("database.results.grid.elapsed", { ms: result.elapsedMs })}</span>
        <EditBadge state={edit} />
        <span className="flex-1" />
        {count > 0 && (
          <>
            <ToolButton
              icon="lucide:undo-2"
              label={t("database.results.grid.discard")}
              text={t("database.results.grid.discard")}
              disabled={applying}
              onClick={() => setPending({ rows: set.rows, changes: emptyChanges() })}
            />
            <ToolButton
              icon="lucide:check"
              tone="accent"
              label={t("database.results.grid.apply", { count })}
              text={applying ? t("database.results.grid.applying") : t("database.results.grid.apply", { count })}
              disabled={applying || running}
              onClick={() => void apply()}
            />
          </>
        )}
        <ExportMenu input={exportInput} fileName={"result-" + index} disabled={!set.columns.length} />
      </div>
      <div className="flex-1 min-h-0">
        <DataGrid
          columns={edit.columns}
          rows={set.rows}
          editable={editable}
          changes={changes}
          onChangesChange={(next) => setPending({ rows: set.rows, changes: next })}
          engine={session.engine}
          table={edit.status === "editable" ? { schema: edit.table.schema, name: edit.table.name } : undefined}
          busy={running || applying}
          emptyText={t("database.results.grid.noRows")}
        />
      </div>
    </div>
  );
}
