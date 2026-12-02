// Copy a table's rows to another open connection: into an existing table
// (with a column mapping) or into a new table created from the source columns.
import { useEffect, useMemo, useState } from "react";
import { Icon } from "@iconify/react";
import { useTranslation } from "react-i18next";
import { tableInfoFromDetails } from "@/lib/database/catalog";
import type { ColumnMapping } from "@/lib/database/transfer";
import type { ColumnDraft } from "@/lib/database/types";
import { useTableDetails } from "@/stores/databaseCatalogStore";
import { findSession, useDatabaseWorkbench } from "@/stores/databaseWorkbenchStore";
import { ConfirmSqlModal } from "../../ConfirmSqlModal";
import { Badge, InlineNotice, Section, TextInput } from "../controls";
import { ToolButton } from "../../results/ToolButton";
import { MappingStep } from "../import/ImportSteps";
import { handleKeys, modKey } from "../keys";
import { ProgressBar } from "../ProgressBar";
import { SchemaSelect, SessionPicker, TableSelect, useSchemaTables } from "../SessionPicker";
import { ToolFrame } from "../ToolFrame";
import { TypedConfirm } from "../ToolDialog";
import { errorMessage, notify } from "../toolActions";
import { paramObject, type ToolProps } from "../toolParams";
import { useToolTask } from "../useToolTask";
import { DraftEditor } from "./DraftEditor";
import { draftsFrom, draftsProblem, mappingByName, NEW_TABLE } from "./copyModel";
import { createTargetSql, runCopy, type CopySummary } from "./runCopy";

const ref = (schema: string, name: string) => (schema && name ? { schema, name, kind: "table" as const } : null);

export function CopyTable({ session, tab }: ToolProps) {
  const { t } = useTranslation();
  const initial = paramObject(tab.params);
  const sessions = useDatabaseWorkbench((s) => s.sessions);
  const [schema, setSchema] = useState(initial?.schema ?? session.explorer.schema ?? "");
  const [table, setTable] = useState(initial?.name ?? "");
  const [targetId, setTargetId] = useState(() => sessions.find((s) => s.id !== session.id && s.writable)?.id ?? "");
  const [targetSchema, setTargetSchema] = useState("");
  const [targetTable, setTargetTable] = useState(NEW_TABLE);
  const [newName, setNewName] = useState(initial?.name ?? "");
  const [drafts, setDrafts] = useState<ColumnDraft[]>([]);
  const [mapping, setMapping] = useState<ColumnMapping[]>([]);
  const [confirming, setConfirming] = useState(false);
  const target = sessions.find((s) => s.id === targetId) ?? null;
  const creating = targetTable === NEW_TABLE;
  const source = useTableDetails(session, ref(schema, table));
  const destination = useTableDetails(target ?? session, target && !creating ? ref(targetSchema, targetTable) : null);
  const existing = useSchemaTables(target ?? session, target ? targetSchema || null : null);
  const task = useToolTask<CopySummary>([]);

  useEffect(() => {
    if (source.data) setDrafts(draftsFrom(source.data.columns, target?.engine === session.engine));
  }, [source.data, target?.engine, session.engine]);
  useEffect(() => {
    if (source.data && destination.data) setMapping(mappingByName(source.data, destination.data));
  }, [source.data, destination.data]);
  // The new table is named after the source until the user renames it.
  useEffect(() => {
    if (table) setNewName(table);
  }, [table]);

  const targetInfo = useMemo(() => (destination.data ? tableInfoFromDetails(destination.data, true) : null), [destination.data]);
  const problem = creating
    ? draftsProblem(newName, drafts, existing.objects.map((o) => o.name))
    : mapping.length ? null : "noMapping";
  const ready = !!source.data && !!target && !!targetSchema && target.writable && !problem && !task.running && (creating || !!targetInfo);
  const targetName = creating ? newName.trim() : targetTable;
  const createPreview = useMemo(() => {
    if (!confirming || !creating || !target) return { sql: [] as string[], error: null as string | null };
    try {
      return { sql: createTargetSql(target.engine, targetSchema, targetName, drafts), error: null };
    } catch (e) {
      return { sql: [], error: errorMessage(e) };
    }
  }, [confirming, creating, target, targetSchema, targetName, drafts]);

  const start = () => {
    const targetSession = findSession(targetId);
    if (!ready || !source.data || !targetSession) return;
    setConfirming(false);
    const request = { source: session, sourceDetails: source.data, target: targetSession, targetSchema, targetName, create: creating ? drafts : null, mapping };
    void task.run((ctx) => runCopy(request, ctx)).then((summary) => {
      if (summary && !summary.cancelled) void notify(t("database.tools.copy.done", { count: summary.rows, table: targetName }));
    });
  };

  const onKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) =>
    handleKeys(e, [
      { spec: { key: "Enter", mod: true }, when: ready, run: () => setConfirming(true) },
      { spec: { key: "Escape" }, when: task.running, run: task.cancel },
    ]);

  const sourceNames = source.data?.columns.map((c) => c.name) ?? [];
  return (
    <ToolFrame
      icon="lucide:copy-plus"
      title={t("database.tools.copy.title")}
      error={task.error ?? source.error ?? destination.error ?? null}
      onDismissError={() => task.setError(null)}
      onKeyDown={onKeyDown}
      scroll={false}
      actions={<ToolButton icon="lucide:play" tone="accent" label={t("database.tools.copy.start")} text={t("database.tools.copy.start")} shortcut={modKey("Enter")} onClick={() => setConfirming(true)} disabled={!ready} />}
      toolbar={
        <>
          <span className="text-xs font-medium text-(--t-text-dim)">{t("database.tools.diff.source")}</span>
          <SchemaSelect session={session} value={schema} onChange={(v) => { setSchema(v); setTable(""); }} ariaLabel={t("database.tools.diff.sourceSchema")} />
          <TableSelect session={session} schema={schema || null} value={table} onChange={setTable} ariaLabel={t("database.tools.diff.sourceTable")} />
          <Icon icon="lucide:arrow-right" width={14} className="text-(--t-text-dim)" />
          <SessionPicker value={targetId} currentId={session.id} onChange={(id) => { setTargetId(id); setTargetSchema(""); setTargetTable(NEW_TABLE); }} ariaLabel={t("database.tools.diff.targetConnection")} />
          {target && <SchemaSelect key={target.id} session={target} value={targetSchema} onChange={(v) => { setTargetSchema(v); setTargetTable(NEW_TABLE); }} ariaLabel={t("database.tools.diff.targetSchema")} />}
          {target && (
            <TableSelect
              session={target}
              schema={targetSchema || null}
              value={targetTable}
              onChange={setTargetTable}
              ariaLabel={t("database.tools.diff.targetTable")}
              extraOptions={[{ value: NEW_TABLE, label: t("database.tools.copy.newTable") }]}
            />
          )}
          {target && creating && (
            <TextInput value={newName} onChange={(e) => setNewName(e.target.value)} aria-label={t("database.tools.copy.newName")} placeholder={t("database.tools.copy.newName")} className="w-48" spellCheck={false} />
          )}
        </>
      }
    >
      <div className="flex-1 min-h-0 overflow-auto p-3 flex flex-col gap-3">
        {!target && <InlineNotice tone="info">{t("database.tools.copy.needTarget")}</InlineNotice>}
        {target && !target.writable && <InlineNotice tone="warning">{t("database.tools.copy.targetReadOnly")}</InlineNotice>}
        {problem && source.data && target && <InlineNotice tone="error">{t(`database.tools.copy.${problem}`)}</InlineNotice>}
        {source.data && target && (
          <Section
            title={creating ? t("database.tools.copy.columnsNew", { table: newName || "…" }) : t("database.tools.copy.columnsMapping")}
            actions={source.data.rowEstimate !== undefined && <Badge>{t("database.tools.copy.estimate", { n: source.data.rowEstimate.toLocaleString() })}</Badge>}
          >
            <div className="p-3">
              {creating ? (
                <DraftEditor drafts={drafts} onChange={setDrafts} />
              ) : targetInfo ? (
                <MappingStep
                  data={{ header: sourceNames, rows: [] }}
                  table={targetInfo}
                  mapping={mapping}
                  onChange={setMapping}
                  onAuto={() => source.data && destination.data && setMapping(mappingByName(source.data, destination.data))}
                  sourceLabel={t("database.tools.copy.sourceColumn")}
                  hint={t("database.tools.copy.mappingHint", { table: targetTable })}
                />
              ) : (
                <p className="text-xs text-(--t-text-dim)">{t("database.shared.loading")}</p>
              )}
            </div>
          </Section>
        )}
        {task.running && (
          <Section title={t("database.tools.copy.running")}>
            <div className="p-3">
              <ProgressBar value={task.progress.value} label={task.progress.label} detail={task.progress.detail} onCancel={task.cancel} cancelling={task.cancelling} />
              <p className="mt-2 text-xs text-(--t-text-dim)">{t("database.tools.import.cancelHint")}</p>
            </div>
          </Section>
        )}
        {task.result && !task.running && (
          <Section title={task.result.cancelled ? t("database.tools.common.cancelled") : t("database.tools.copy.finished")}>
            <div className="flex flex-wrap gap-2 p-3">
              <Badge tone={task.result.cancelled ? "warning" : "ok"}>{t("database.tools.common.rows", { count: task.result.rows })}</Badge>
              {task.result.created && <Badge>{t("database.tools.copy.created")}</Badge>}
              <Badge>{t("database.tools.common.elapsed", { seconds: (task.result.elapsedMs / 1000).toFixed(1) })}</Badge>
              {task.result.pendingCommit && <InlineNotice tone="warning">{t("database.tools.import.pendingCommit")}</InlineNotice>}
            </div>
          </Section>
        )}
      </div>
      {confirming && target && creating && (
        <ConfirmSqlModal
          tone="warning"
          title={t("database.tools.copy.confirmTitle", { table: targetName })}
          message={t("database.tools.copy.confirmCreate", { source: `${schema}.${table}`, target: `${target.name} · ${targetSchema}.${targetName}` })}
          statements={createPreview.sql}
          error={createPreview.error}
          typeToConfirm={target.environment === "production" ? targetName : undefined}
          confirmLabel={t("database.tools.copy.start")}
          onConfirm={start}
          onCancel={() => setConfirming(false)}
        />
      )}
      {confirming && target && !creating && (
        <TypedConfirm
          tone="warning"
          title={t("database.tools.copy.confirmTitle", { table: targetName })}
          message={t("database.tools.copy.confirmInsert", { source: `${schema}.${table}`, target: `${target.name} · ${targetSchema}.${targetName}` })}
          expected={target.environment === "production" ? targetName : null}
          confirmLabel={t("database.tools.copy.start")}
          onConfirm={start}
          onCancel={() => setConfirming(false)}
        />
      )}
    </ToolFrame>
  );
}
