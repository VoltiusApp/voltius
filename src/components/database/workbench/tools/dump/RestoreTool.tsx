// Restore a SQL dump: pick a .sql file, preview the first statements, confirm
// (typing the database name on production), run statement by statement with
// progress, stop or continue on errors, then show a summary.
import { useState } from "react";
import { Icon } from "@iconify/react";
import { useTranslation } from "react-i18next";
import { splitStatements } from "@/lib/database/sqlText";
import type { StatementRange } from "@/lib/database/types";
import { invalidateCatalog } from "@/stores/databaseCatalogStore";
import { Badge, CheckOption, InlineNotice, Section, SqlPreview } from "../controls";
import { ToolButton } from "../../results/ToolButton";
import { FileDrop } from "../FileDrop";
import { handleKeys, modKey } from "../keys";
import { ProgressBar } from "../ProgressBar";
import { ToolFrame } from "../ToolFrame";
import { TypedConfirm } from "../ToolDialog";
import { errorMessage, executeStatements, notify, type ExecutionSummary } from "../toolActions";
import type { ToolProps } from "../toolParams";
import { useToolTask } from "../useToolTask";
import { formatBytes, previewStatements, RESTORE_MAX_BYTES, RESTORE_PREVIEW_STATEMENTS } from "./dumpModel";

interface Script {
  name: string;
  size: number;
  statements: StatementRange[];
}

export function RestoreTool({ session }: ToolProps) {
  const { t } = useTranslation();
  const [script, setScript] = useState<Script | null>(null);
  const [fileError, setFileError] = useState<string | null>(null);
  const [reading, setReading] = useState(false);
  const [continueOnError, setContinueOnError] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const task = useToolTask<ExecutionSummary>([session.id]);
  const production = session.environment === "production";

  const read = async (file: File) => {
    if (!file.name.toLowerCase().endsWith(".sql")) {
      setFileError(t("database.tools.restore.notSql", { name: file.name }));
      return;
    }
    if (file.size > RESTORE_MAX_BYTES) {
      setFileError(t("database.tools.restore.tooLarge", { name: file.name, size: formatBytes(RESTORE_MAX_BYTES) }));
      return;
    }
    setReading(true);
    setFileError(null);
    task.reset();
    try {
      const statements = splitStatements(session.engine, await file.text()).filter((s) => s.text.trim());
      if (!statements.length) throw new Error(t("database.tools.restore.empty"));
      setScript({ name: file.name, size: file.size, statements });
    } catch (e) {
      setFileError(errorMessage(e));
    } finally {
      setReading(false);
    }
  };

  const run = () => {
    if (!script) return;
    setConfirming(false);
    void task.run(async ({ signal, report }) => {
      const summary = await executeStatements(session, t("database.tools.restore.title"), script.statements.map((s) => s.text), {
        continueOnError,
        signal,
        onProgress: (done, total) =>
          report({ value: done / total, label: t("database.tools.restore.running"), detail: `${done.toLocaleString()} / ${total.toLocaleString()}` }),
      });
      invalidateCatalog(session.id);
      if (!summary.cancelled && !summary.failures.length) void notify(t("database.tools.restore.done", { count: summary.executed }));
      return summary;
    });
  };

  const ready = !!script && session.writable && !task.running;
  const onKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) =>
    handleKeys(e, [
      { spec: { key: "Enter", mod: true }, when: ready, run: () => setConfirming(true) },
      { spec: { key: "Escape" }, when: task.running, run: task.cancel },
    ]);

  return (
    <ToolFrame
      icon="lucide:hard-drive-upload"
      title={t("database.tools.restore.title")}
      subtitle={`${session.name} · ${session.database}`}
      error={fileError ?? task.error}
      onDismissError={() => {
        setFileError(null);
        task.setError(null);
      }}
      onKeyDown={onKeyDown}
      actions={<ToolButton icon="lucide:play" tone="accent" label={t("database.tools.restore.run")} text={t("database.tools.restore.run")} shortcut={modKey("Enter")} disabled={!ready} onClick={() => setConfirming(true)} />}
    >
      <div className="flex flex-col gap-3 p-3 max-w-5xl">
        {!session.writable && <InlineNotice tone="warning">{t("database.tools.common.readOnlySession")}</InlineNotice>}
        {production && <InlineNotice tone="error">{t("database.tools.restore.productionHint", { database: session.database })}</InlineNotice>}
        {!task.running && (
          <FileDrop
            accept={[".sql"]}
            hint={t("database.tools.restore.dropHint")}
            formats={t("database.tools.restore.formats", { size: formatBytes(RESTORE_MAX_BYTES) })}
            busy={reading}
            onFile={(f) => void read(f)}
            inputTestId="restore-file-input"
          />
        )}
        {script && (
          <Section
            title={t("database.tools.restore.scriptTitle", { name: script.name })}
            actions={<Badge>{t("database.tools.restore.statementCount", { n: script.statements.length.toLocaleString(), size: formatBytes(script.size) })}</Badge>}
          >
            <div className="flex flex-col gap-2 p-3">
              <p className="text-xs text-(--t-text-dim)">
                {t("database.tools.restore.previewHint", { shown: Math.min(RESTORE_PREVIEW_STATEMENTS, script.statements.length), total: script.statements.length.toLocaleString() })}
              </p>
              <SqlPreview sql={previewStatements(script.statements)} maxHeight="18rem" />
              <CheckOption checked={continueOnError} onChange={setContinueOnError} disabled={task.running} label={t("database.tools.restore.continueOnError")} />
            </div>
          </Section>
        )}
        {task.running && (
          <Section title={t("database.tools.restore.running")}>
            <div className="p-3">
              <ProgressBar value={task.progress.value} label={task.progress.label} detail={task.progress.detail} onCancel={task.cancel} cancelling={task.cancelling} />
            </div>
          </Section>
        )}
        {task.result && !task.running && <RestoreSummary summary={task.result} />}
      </div>
      {confirming && script && (
        <TypedConfirm
          title={t("database.tools.restore.confirmTitle", { database: session.database })}
          message={t("database.tools.restore.confirmMessage", { count: script.statements.length, database: session.database, name: session.name })}
          expected={production ? session.database : null}
          confirmLabel={t("database.tools.restore.run")}
          onConfirm={run}
          onCancel={() => setConfirming(false)}
        />
      )}
    </ToolFrame>
  );
}

function RestoreSummary({ summary }: { summary: ExecutionSummary }) {
  const { t } = useTranslation();
  const failed = summary.failures.filter((f) => f.index >= 0);
  const icon = summary.cancelled ? "lucide:circle-pause" : failed.length ? "lucide:circle-alert" : "lucide:circle-check";
  const color = summary.cancelled ? "var(--t-status-warning)" : failed.length ? "var(--t-status-error)" : "var(--t-status-connected)";
  return (
    <Section title={t("database.tools.restore.summary")}>
      <div className="flex flex-col gap-2 p-3">
        <div className="flex flex-wrap items-center gap-2">
          <Icon icon={icon} width={16} style={{ color }} />
          <Badge tone="ok">{t("database.tools.restore.executed", { done: summary.executed.toLocaleString(), total: summary.total.toLocaleString() })}</Badge>
          {failed.length > 0 && <Badge tone="error">{t("database.tools.restore.failed", { n: summary.failures.length })}</Badge>}
          {summary.cancelled && <Badge tone="warning">{t("database.tools.common.cancelled")}</Badge>}
          <Badge>{t("database.tools.common.elapsed", { seconds: (summary.elapsedMs / 1000).toFixed(1) })}</Badge>
        </div>
        {summary.failures.length > 0 && (
          <ol className="flex flex-col gap-1.5 max-h-80 overflow-auto">
            {summary.failures.map((f, i) => (
              <li key={i} className="rounded-md border border-(--t-border) p-2 text-xs">
                {f.index >= 0 && <p className="text-(--t-text-dim)">{t("database.tools.restore.statementNumber", { n: f.index + 1 })}</p>}
                <p className="text-(--t-status-error) break-words">{f.error}</p>
                {f.statement && <pre className="m-0 mt-1 font-mono whitespace-pre-wrap break-all text-(--t-text-secondary) max-h-20 overflow-auto">{f.statement.slice(0, 500)}</pre>}
              </li>
            ))}
          </ol>
        )}
      </div>
    </Section>
  );
}
