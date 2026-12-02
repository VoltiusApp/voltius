// Data diff: rows of a table here (source) against a table on another open
// connection (target), matched by key columns. Generates sync SQL that makes
// the target match the source, opened as a query tab on the target.
import { useEffect, useMemo, useState } from "react";
import { Icon } from "@iconify/react";
import { useTranslation } from "react-i18next";
import { EmptyState } from "@/components/shared/EmptyState";
import { useTableDetails } from "@/stores/databaseCatalogStore";
import { findSession, useDatabaseWorkbench } from "@/stores/databaseWorkbenchStore";
import type { RowDiff, TableDetails } from "@/lib/database/types";
import { Badge, CheckOption, InlineNotice, TextInput } from "../controls";
import { ToolButton } from "../../results/ToolButton";
import { handleKeys, modKey } from "../keys";
import { ProgressBar } from "../ProgressBar";
import { SchemaSelect, SessionPicker, TableSelect } from "../SessionPicker";
import { ToolFrame } from "../ToolFrame";
import { ToolTable } from "../ToolTable";
import { errorMessage, openQueryTab } from "../toolActions";
import { paramObject, type ToolProps } from "../toolParams";
import { useToolTask } from "../useToolTask";
import { diffColumns, fetchComparedRows, MAX_DIFF_ROWS, type RowComparison } from "./dataDiffRun";
import { commonColumns, rowDiffSummary, syncStatements } from "./diffModel";

const ref = (schema: string, name: string) => (schema && name ? { schema, name, kind: "table" as const } : null);

export function DataDiff({ session, tab }: ToolProps) {
  const { t } = useTranslation();
  const initial = paramObject(tab.params);
  const sessions = useDatabaseWorkbench((s) => s.sessions);
  const [schema, setSchema] = useState(initial?.schema ?? session.explorer.schema ?? "");
  const [table, setTable] = useState(initial?.name ?? "");
  const [targetId, setTargetId] = useState(() => sessions.find((s) => s.id !== session.id)?.id ?? session.id);
  const [targetSchema, setTargetSchema] = useState("");
  const [targetTable, setTargetTable] = useState("");
  const [keys, setKeys] = useState<string[]>([]);
  const [maxRows, setMaxRows] = useState("1000");
  const target = sessions.find((s) => s.id === targetId) ?? null;
  const sourceDetails = useTableDetails(session, ref(schema, table));
  const targetDetails = useTableDetails(target ?? session, target ? ref(targetSchema, targetTable) : null);
  const task = useToolTask<RowComparison>([]);

  // Default target table: same name as the source; default keys: the primary key.
  useEffect(() => {
    if (table) setTargetTable(table);
  }, [table]);
  useEffect(() => {
    setKeys(sourceDetails.data?.primaryKey ?? []);
  }, [sourceDetails.data]);

  const shared = useMemo(() => sharedColumns(sourceDetails.data, targetDetails.data), [sourceDetails.data, targetDetails.data]);
  const limit = Math.min(MAX_DIFF_ROWS, Math.max(1, Math.floor(Number(maxRows) || 0)));
  const keyIndexes = keys.map((k) => shared.indexOf(k)).filter((i) => i >= 0);
  const ready = !!sourceDetails.data && !!targetDetails.data && keyIndexes.length > 0 && shared.length > 0 && !task.running;

  const compare = () => {
    const targetSession = findSession(targetId);
    if (!ready || !targetSession || !sourceDetails.data || !targetDetails.data) return;
    const source = sourceDetails.data;
    const destination = targetDetails.data;
    void task.run(({ report }) =>
      fetchComparedRows({ session, details: source }, { session: targetSession, details: destination }, shared, keyIndexes, limit, report, t),
    );
  };

  const outcome = task.result;
  const summary = useMemo(() => (outcome ? rowDiffSummary(outcome.diffs) : null), [outcome]);
  const columns = useMemo(() => (outcome ? diffColumns(outcome, t) : []), [outcome, t]);

  const openSync = () => {
    if (!outcome || !target) return;
    try {
      const sql = syncStatements(target.engine, outcome.target, outcome.columns, outcome.keys, outcome.diffs);
      openQueryTab(outcome.targetId, sql.join(";\n") + ";\n", t("database.tools.diff.syncTab"));
    } catch (e) {
      task.setError(errorMessage(e));
    }
  };

  const onKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) =>
    handleKeys(e, [
      { spec: { key: "Enter", mod: true }, when: ready, run: compare },
      { spec: { key: "F5" }, when: ready, run: compare },
      { spec: { key: "o", mod: true, shift: true }, when: !!outcome?.diffs.length, run: openSync },
    ]);

  return (
    <ToolFrame
      icon="lucide:diff"
      title={t("database.tools.diff.dataTitle")}
      error={task.error ?? sourceDetails.error ?? targetDetails.error ?? null}
      onDismissError={() => task.setError(null)}
      onKeyDown={onKeyDown}
      scroll={false}
      toolbar={
        <div className="flex flex-col gap-2 w-full">
          <div className="flex flex-wrap items-center gap-2">
            <span className="w-14 text-xs font-medium text-(--t-text-dim)">{t("database.tools.diff.source")}</span>
            <SchemaSelect session={session} value={schema} onChange={(v) => { setSchema(v); setTable(""); }} ariaLabel={t("database.tools.diff.sourceSchema")} />
            <TableSelect session={session} schema={schema || null} value={table} onChange={setTable} ariaLabel={t("database.tools.diff.sourceTable")} />
            <Icon icon="lucide:arrow-right" width={14} className="text-(--t-text-dim)" />
            <SessionPicker value={targetId} currentId={session.id} onChange={(id) => { setTargetId(id); setTargetSchema(""); }} ariaLabel={t("database.tools.diff.targetConnection")} />
            {target && <SchemaSelect key={target.id} session={target} value={targetSchema} onChange={setTargetSchema} ariaLabel={t("database.tools.diff.targetSchema")} />}
            {target && <TableSelect session={target} schema={targetSchema || null} value={targetTable} onChange={setTargetTable} ariaLabel={t("database.tools.diff.targetTable")} />}
          </div>
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <span className="w-14 text-xs font-medium text-(--t-text-dim)">{t("database.tools.diff.keys")}</span>
            {shared.length === 0 && <span className="text-xs text-(--t-text-dim)">{t("database.tools.diff.pickTables")}</span>}
            {shared.map((name) => (
              <CheckOption
                key={name}
                checked={keys.includes(name)}
                onChange={(on) => setKeys((current) => (on ? [...current, name] : current.filter((k) => k !== name)))}
                label={<span className="font-mono text-xs">{name}</span>}
              />
            ))}
            <div className="flex-1" />
            <label className="flex items-center gap-1.5 text-xs text-(--t-text-dim)">
              {t("database.tools.diff.maxRows")}
              <TextInput type="number" min={1} max={MAX_DIFF_ROWS} value={maxRows} onChange={(e) => setMaxRows(e.target.value)} className="w-24" aria-label={t("database.tools.diff.maxRows")} />
            </label>
            <ToolButton icon="lucide:play" tone="accent" label={t("database.tools.diff.compare")} text={t("database.tools.diff.compare")} shortcut={modKey("Enter")} onClick={compare} disabled={!ready} />
          </div>
        </div>
      }
    >
      {task.running && (
        <div className="px-4 py-3 border-b border-(--t-border)">
          <ProgressBar value={task.progress.value} label={task.progress.label} detail={task.progress.detail} onCancel={task.cancel} cancelling={task.cancelling} />
        </div>
      )}
      {!outcome && !task.running && (
        <EmptyState icon="lucide:diff" title={t("database.tools.diff.dataIntroTitle")} body={t("database.tools.diff.dataIntroBody")} />
      )}
      {outcome && summary && (
        <div className="flex-1 min-h-0 flex flex-col">
          <div className="flex flex-wrap items-center gap-2 px-3 py-2 border-b border-(--t-border)">
            <Badge tone="ok">{t("database.tools.diff.addedCount", { n: summary.added })}</Badge>
            <Badge tone="warning">{t("database.tools.diff.changedCount", { n: summary.changed })}</Badge>
            <Badge tone="error">{t("database.tools.diff.removedCount", { n: summary.removed })}</Badge>
            <span className="text-xs text-(--t-text-dim)">
              {t("database.tools.diff.compared", { source: outcome.sourceRows, target: outcome.targetRows })}
            </span>
            <div className="flex-1" />
            <ToolButton icon="lucide:square-terminal" label={t("database.tools.diff.syncSql")} text={t("database.tools.diff.syncSql")} shortcut={modKey("O", true)} onClick={openSync} disabled={!outcome.diffs.length} />
          </div>
          {outcome.truncated && <div className="px-3 pt-2"><InlineNotice tone="warning">{t("database.tools.diff.truncated", { n: outcome.limit })}</InlineNotice></div>}
          {outcome.diffs.length === 0 ? (
            <EmptyState size="section" icon="lucide:check-check" title={t("database.tools.diff.rowsIdentical")} />
          ) : (
            <ToolTable<RowDiff>
              ariaLabel={t("database.tools.diff.changes")}
              columns={columns}
              rows={outcome.diffs}
              rowKey={(d) => d.kind + "\u0000" + d.key}
              rowTone={(d) => (d.kind === "added" ? "added" : d.kind === "removed" ? "removed" : "changed")}
            />
          )}
        </div>
      )}
    </ToolFrame>
  );
}

/** Column names present in both tables, in source order. */
function sharedColumns(source: TableDetails | undefined, target: TableDetails | undefined): string[] {
  if (!source || !target) return [];
  const names = source.columns.map((c) => c.name);
  return commonColumns(names, target.columns.map((c) => c.name)).map((i) => names[i]);
}
