// Schema diff: this connection + schema (source, desired state) against
// another open connection + schema (target). Shows grouped differences and the
// migration SQL, which opens as a query tab on the target for review.
import { useMemo, useState } from "react";
import { Icon } from "@iconify/react";
import { useTranslation } from "react-i18next";
import { EmptyState } from "@/components/shared/EmptyState";
import { snapshotSchema } from "@/lib/database/schemaDiff";
import type { SchemaSnapshot } from "@/lib/database/types";
import { findSession, useDatabaseWorkbench } from "@/stores/databaseWorkbenchStore";
import { Badge, Section, SqlPreview } from "../controls";
import { ToolButton } from "../../results/ToolButton";
import { handleKeys, modKey } from "../keys";
import { ProgressBar } from "../ProgressBar";
import { SchemaSelect, SessionPicker, sessionLabel } from "../SessionPicker";
import { ToolFrame } from "../ToolFrame";
import { errorMessage, openQueryTab, trackedRead } from "../toolActions";
import { paramSchema, type ToolProps } from "../toolParams";
import { useToolTask, type TaskProgress } from "../useToolTask";
import { DiffGroups } from "./DiffGroups";
import { compareSchemas, groupSchemaDiff, schemaDiffSummary, schemaMigration } from "./diffModel";

interface Comparison {
  source: SchemaSnapshot;
  target: SchemaSnapshot;
  targetId: string;
}

export function SchemaDiff({ session, tab }: ToolProps) {
  const { t } = useTranslation();
  const sessions = useDatabaseWorkbench((s) => s.sessions);
  const [schema, setSchema] = useState(paramSchema(tab.params) ?? session.explorer.schema ?? "");
  const [targetId, setTargetId] = useState(() => sessions.find((s) => s.id !== session.id)?.id ?? session.id);
  const [targetSchema, setTargetSchema] = useState("");
  const target = sessions.find((s) => s.id === targetId) ?? null;
  const task = useToolTask<Comparison>([session.id, targetId]);

  const compare = () => {
    const targetSession = findSession(targetId);
    if (!targetSession || !schema || !targetSchema) return;
    void task.run(async ({ report, signal }) => {
      const parts = { source: [0, 0], target: [0, 0] };
      const progress = (side: "source" | "target") => (done: number, total: number) => {
        parts[side] = [done, total];
        const all = parts.source[1] + parts.target[1];
        const finished = parts.source[0] + parts.target[0];
        const next: TaskProgress = {
          value: all ? finished / all : null,
          label: t("database.tools.diff.reading"),
          detail: t("database.tools.er.tablesProgress", { done: finished, total: all }),
        };
        report(next);
      };
      const label = t("database.tools.diff.schemaTitle");
      const [source, targetSnap] = await Promise.all([
        trackedRead(session, label, (ctx) => snapshotSchema(ctx, schema, progress("source")), signal),
        trackedRead(targetSession, label, (ctx) => snapshotSchema(ctx, targetSchema, progress("target")), signal),
      ]);
      return { source, target: targetSnap, targetId };
    });
  };

  const outcome = useMemo(() => {
    const result = task.result;
    if (!result) return null;
    try {
      const entries = compareSchemas(result.source, result.target);
      const groups = groupSchemaDiff(entries);
      return { groups, summary: schemaDiffSummary(groups), sql: schemaMigration(entries, result.source, result.target), error: null };
    } catch (e) {
      return { groups: [], summary: null, sql: "", error: errorMessage(e) };
    }
  }, [task.result]);

  const ready = !!schema && !!targetSchema && !!target && !task.running;
  const openMigration = () => {
    if (!outcome?.sql || !task.result) return;
    const header = `-- ${t("database.tools.diff.migrationHeader", {
      source: `${sessionLabel(session)} / ${task.result.source.schema}`,
      target: `${sessionLabel(target ?? session)} / ${task.result.target.schema}`,
    })}\n`;
    openQueryTab(task.result.targetId, header + outcome.sql, t("database.tools.diff.migrationTab"));
  };

  const onKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) =>
    handleKeys(e, [
      { spec: { key: "Enter", mod: true }, when: ready, run: compare },
      { spec: { key: "F5" }, when: ready, run: compare },
      { spec: { key: "o", mod: true, shift: true }, when: !!outcome?.sql, run: openMigration },
    ]);

  return (
    <ToolFrame
      icon="lucide:git-compare"
      title={t("database.tools.diff.schemaTitle")}
      error={task.error ?? outcome?.error ?? null}
      onDismissError={() => task.setError(null)}
      onKeyDown={onKeyDown}
      scroll={false}
      toolbar={
        <>
          <span className="text-xs font-medium text-(--t-text-dim)">{t("database.tools.diff.source")}</span>
          <span className="text-sm truncate max-w-48" title={sessionLabel(session)}>{sessionLabel(session)}</span>
          <SchemaSelect session={session} value={schema} onChange={setSchema} ariaLabel={t("database.tools.diff.sourceSchema")} />
          <Icon icon="lucide:arrow-right" width={14} className="text-(--t-text-dim)" />
          <span className="text-xs font-medium text-(--t-text-dim)">{t("database.tools.diff.target")}</span>
          <SessionPicker value={targetId} currentId={session.id} onChange={(id) => { setTargetId(id); setTargetSchema(""); }} ariaLabel={t("database.tools.diff.targetConnection")} />
          {target && <SchemaSelect key={target.id} session={target} value={targetSchema} onChange={setTargetSchema} ariaLabel={t("database.tools.diff.targetSchema")} />}
          <ToolButton icon="lucide:play" tone="accent" label={t("database.tools.diff.compare")} text={t("database.tools.diff.compare")} shortcut={modKey("Enter")} onClick={compare} disabled={!ready} />
        </>
      }
    >
      {task.running && (
        <div className="px-4 py-3 border-b border-(--t-border)">
          <ProgressBar value={task.progress.value} label={task.progress.label ?? t("database.tools.diff.reading")} detail={task.progress.detail} onCancel={task.cancel} cancelling={task.cancelling} />
        </div>
      )}
      {!outcome && !task.running && (
        <EmptyState icon="lucide:git-compare" title={t("database.tools.diff.schemaIntroTitle")} body={t("database.tools.diff.schemaIntroBody")} />
      )}
      {outcome && outcome.groups.length === 0 && !outcome.error && (
        <EmptyState icon="lucide:check-check" title={t("database.tools.diff.identicalTitle")} body={t("database.tools.diff.identicalBody")} />
      )}
      {outcome && outcome.groups.length > 0 && (
        <div className="flex-1 min-h-0 grid grid-cols-[minmax(18rem,1fr)_minmax(20rem,1.2fr)] gap-3 p-3">
          <Section
            title={t("database.tools.diff.differences")}
            actions={outcome.summary && (
              <span className="flex gap-1">
                <Badge tone="ok">{t("database.tools.diff.createCount", { n: outcome.summary.create })}</Badge>
                <Badge tone="warning">{t("database.tools.diff.alterCount", { n: outcome.summary.alter })}</Badge>
                <Badge tone="error">{t("database.tools.diff.dropCount", { n: outcome.summary.drop })}</Badge>
              </span>
            )}
          >
            <div className="flex-1 min-h-0 overflow-auto"><DiffGroups groups={outcome.groups} /></div>
          </Section>
          <Section
            title={t("database.tools.diff.migration")}
            actions={
              <ToolButton
                icon="lucide:square-terminal"
                label={t("database.tools.diff.openOnTarget")} text={t("database.tools.diff.openOnTarget")}
                shortcut={modKey("O", true)}
                onClick={openMigration}
                disabled={!outcome.sql}
              />
            }
          >
            <div className="flex-1 min-h-0 overflow-auto p-2 flex flex-col gap-2">
              <p className="text-xs text-(--t-text-dim)">{t("database.tools.diff.migrationHint")}</p>
              <SqlPreview sql={outcome.sql || "--"} maxHeight="none" />
            </div>
          </Section>
        </div>
      )}
    </ToolFrame>
  );
}
