// Design sub-tab: visual table designer. Edits accumulate in a draft; the diff
// against the loaded structure (or the CREATE TABLE for a new table) is shown
// as SQL and applied after confirmation, one statement at a time through the
// session queue.
import { useEffect, useMemo, useState, type KeyboardEvent } from "react";
import { useTranslation } from "react-i18next";
import { createTableStatement, designStatements, nativeTypes } from "@/lib/database/metadata";
import type { DatabaseEngine, DesignChange, ObjectRef, TableDetails } from "@/lib/database/types";
import { invalidateCatalog } from "@/stores/databaseCatalogStore";
import type { TableTab, WorkbenchSession } from "@/stores/databaseWorkbenchStore";
import { notify } from "../../results/notify";
import { ToolButton, ToolbarDivider } from "../../results/ToolButton";
import { ConfirmSqlModal } from "../../ConfirmSqlModal";
import { TABLE_CHORDS, chordText, matches } from "../tableKeys";
import { errorText, isProduction, runStatements } from "../tableSupport";
import { Notice, NoticeButton, ViewToolbar, denseInputClass } from "../TableUi";
import { setUnsaved, useUnsaved } from "../unsavedRegistry";
import { ColumnsEditor } from "./ColumnsEditor";
import { validateDraft } from "./designChecks";
import { addColumn, renameNewTable } from "./designEdits";
import { createChanges, diffDesign, draftFromDetails, newTableDraft, type DesignDraft } from "./designModel";
import { ForeignKeysEditor } from "./ForeignKeysEditor";
import { IndexesEditor } from "./IndexesEditor";
import { SqlPanel } from "./SqlPanel";

const ID_TYPE: Record<DatabaseEngine, string> = { postgresql: "bigint", sqlserver: "bigint", mysql: "bigint", mariadb: "bigint", sqlite: "integer" };
const TEXT_TYPE: Record<DatabaseEngine, string> = { postgresql: "text", sqlserver: "nvarchar(255)", mysql: "varchar(255)", mariadb: "varchar(255)", sqlite: "text" };
const DESTRUCTIVE = new Set<DesignChange["kind"]>(["drop-column", "drop-index", "drop-foreign-key"]);

interface Props {
  session: WorkbenchSession;
  tab: TableTab;
  /** null: new table (tab.object.name === ""). */
  details: TableDetails | null;
  /** After the DDL ran; `ref` names the table afterwards (created or renamed). */
  onApplied: (ref: ObjectRef) => void;
}

function useNativeTypes(engine: DatabaseEngine): { types: string[]; error: string | null } {
  return useMemo(() => {
    try {
      return { types: nativeTypes(engine), error: null };
    } catch (e) {
      return { types: [], error: errorText(e) };
    }
  }, [engine]);
}

function useSql(session: WorkbenchSession, tab: TableTab, baseline: TableDetails | null, draft: DesignDraft, changes: DesignChange[]) {
  return useMemo(() => {
    if (!changes.length || (baseline === null && !draft.name.trim())) return { statements: [] as string[], error: null };
    try {
      const statements = baseline
        ? designStatements(session.engine, tab.object, changes, baseline)
        : createTableStatement(session.engine, tab.object.schema, draft.name.trim(), changes);
      return { statements, error: null };
    } catch (e) {
      return { statements: [] as string[], error: errorText(e) };
    }
  }, [session.engine, tab.object, baseline, draft.name, changes]);
}

export function TableDesigner({ session, tab, details, onApplied }: Props) {
  const { t } = useTranslation();
  const isNew = details === null;
  const { types, error: typesError } = useNativeTypes(session.engine);
  const blank = () => newTableDraft(types.find((x) => x.toLowerCase() === ID_TYPE[session.engine]) ?? ID_TYPE[session.engine]);
  const [baseline, setBaseline] = useState(details);
  const [draft, setDraft] = useState<DesignDraft>(() => (details ? draftFromDetails(details) : blank()));
  const [touched, setTouched] = useState(false);
  const [awaitingReload, setAwaitingReload] = useState(false);
  const [focusKey, setFocusKey] = useState<string | null>(null);
  const [showSql, setShowSql] = useState(true);
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [applyError, setApplyError] = useState<string | null>(null);

  const changes = useMemo(() => (baseline ? diffDesign(baseline, draft) : createChanges(draft)), [baseline, draft]);
  const dirty = baseline ? changes.length > 0 : touched;
  // Fresh structure from the server: adopt it unless the user is mid-edit.
  if (details && details !== baseline && (!dirty || awaitingReload)) {
    setBaseline(details);
    setDraft(draftFromDetails(details));
    setAwaitingReload(false);
  }
  const stale = details !== null && details !== baseline;
  const issues = useMemo(() => validateDraft(draft), [draft]);
  const sql = useSql(session, tab, baseline, draft, changes);
  // Pending row edits address the current columns (and a rename reopens the
  // tab), so the structure changes only after they are applied or discarded.
  const rowEditsPending = useUnsaved(tab.id, "data");
  const canApply =
    dirty && changes.length > 0 && !issues.length && !sql.error && sql.statements.length > 0 && session.writable && !rowEditsPending;

  useEffect(() => setUnsaved(tab.id, dirty, "design"), [tab.id, dirty]);
  useEffect(() => () => setUnsaved(tab.id, false, "design"), [tab.id]);

  const edit = (next: DesignDraft) => {
    setDraft(next);
    setTouched(true);
  };
  const addNewColumn = () => {
    const next = addColumn(draft, TEXT_TYPE[session.engine]);
    setFocusKey(next.columns[next.columns.length - 1].key);
    edit(next);
  };
  const discard = () => {
    setDraft(baseline ? draftFromDetails(baseline) : blank());
    setTouched(false);
    setApplyError(null);
  };
  const reset = () => {
    if (!details) return;
    setBaseline(details);
    setDraft(draftFromDetails(details));
  };

  const apply = async () => {
    setBusy(true);
    setApplyError(null);
    const name = draft.name.trim();
    try {
      await runStatements(session, t(isNew ? "database.table.design.createLabel" : "database.table.design.applyLabel", { table: name }), sql.statements);
      setConfirming(false);
      setTouched(false);
      setAwaitingReload(true);
      notify(t(isNew ? "database.table.design.created" : "database.table.design.applied", { table: name, count: sql.statements.length }));
      onApplied({ ...tab.object, name });
    } catch (e) {
      setApplyError(errorText(e));
      // Earlier statements may have run: re-read the structure so the stale notice can offer a reset.
      if (sql.statements.length > 1) invalidateCatalog(session.id, tab.object.schema);
    } finally {
      setBusy(false);
    }
  };

  const onKeyDown = (e: KeyboardEvent) => {
    if (matches(e, TABLE_CHORDS.apply)) {
      e.preventDefault();
      if (canApply) setConfirming(true);
    } else if (matches(e, TABLE_CHORDS.addColumn)) {
      e.preventDefault();
      addNewColumn();
    }
  };

  return (
    <div className="flex flex-col h-full min-h-0" onKeyDown={onKeyDown}>
      <ViewToolbar label={t("database.table.design.toolbar")}>
        <label className="flex items-center gap-1.5 text-xs text-(--t-text-dim) shrink-0">
          {t("database.table.design.tableName")}
          <input
            value={draft.name}
            onChange={(e) => edit(baseline ? { ...draft, name: e.target.value } : renameNewTable(draft, e.target.value, tab.object.schema))}
            autoFocus={isNew}
            aria-invalid={!draft.name.trim()}
            spellCheck={false}
            className={denseInputClass + " font-mono w-48"}
          />
        </label>
        <label className="flex items-center gap-1.5 text-xs text-(--t-text-dim) flex-1 min-w-[10rem]">
          {t("database.table.design.comment")}
          <input value={draft.comment} onChange={(e) => edit({ ...draft, comment: e.target.value })} className={denseInputClass} />
        </label>
        <ToolbarDivider />
        <ToolButton icon="lucide:undo-2" label={t("database.table.design.discard")} disabled={!dirty || busy} onClick={discard} />
        <ToolButton icon="lucide:file-code-2" label={t("database.table.design.toggleSql")} pressed={showSql} onClick={() => setShowSql((v) => !v)} />
        <ToolButton
          icon={isNew ? "lucide:table-properties" : "lucide:check"}
          tone={canApply ? "accent" : "default"}
          label={t(isNew ? "database.table.design.create" : "database.table.design.apply")}
          text={t(isNew ? "database.table.design.create" : "database.table.design.applyCount", { count: changes.length })}
          shortcut={chordText(TABLE_CHORDS.apply)}
          disabled={!canApply || busy}
          onClick={() => setConfirming(true)}
        />
      </ViewToolbar>
      {!session.writable && <Notice icon="lucide:lock">{t("database.table.design.readOnly")}</Notice>}
      {rowEditsPending && dirty && <Notice tone="warning">{t("database.table.design.pendingRowEdits")}</Notice>}

      {stale && (
        <Notice tone="warning" action={<NoticeButton label={t("database.table.design.reset")} onClick={reset} />}>
          {t("database.table.design.stale")}
        </Notice>
      )}
      {typesError && <Notice tone="warning">{t("database.table.design.typesUnavailable", { error: typesError })}</Notice>}
      {dirty && issues.length > 0 && (
        <Notice tone="warning">
          {t("database.table.design.issues." + issues[0].key, issues[0].params)}
          {issues.length > 1 && " " + t("database.table.design.moreIssues", { count: issues.length - 1 })}
        </Notice>
      )}
      <div className="flex flex-1 min-h-0">
        <div className="flex-1 min-w-0 overflow-auto">
          <ColumnsEditor draft={draft} original={baseline} types={types} focusKey={focusKey} onChange={edit} onAdd={addNewColumn} />
          <IndexesEditor draft={draft} original={baseline} onChange={edit} />
          <ForeignKeysEditor session={session} schema={tab.object.schema} draft={draft} original={baseline} onChange={edit} />
        </div>
        {showSql && <SqlPanel statements={sql.statements} error={sql.error} />}
      </div>
      {confirming && (
        <ConfirmSqlModal
          tone={changes.some((c) => DESTRUCTIVE.has(c.kind)) ? "danger" : "primary"}
          title={t(isNew ? "database.table.design.confirmCreate" : "database.table.design.confirmApply", { table: draft.name.trim() || tab.object.name })}
          message={t("database.table.design.confirmMessage", { count: sql.statements.length })}
          statements={sql.statements}
          confirmLabel={t(isNew ? "database.table.design.create" : "database.table.design.apply")}
          typeToConfirm={isProduction(session) ? (isNew ? draft.name.trim() : tab.object.name) : undefined}
          busy={busy}
          canConfirm={!rowEditsPending}
          error={applyError ?? (rowEditsPending ? t("database.table.design.pendingRowEdits") : null)}
          onConfirm={() => void apply()}
          onCancel={() => setConfirming(false)}
        />
      )}
    </div>
  );
}
