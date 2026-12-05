import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { SERVER_LEVEL } from "@/stores/databaseStore";
import { busyElsewhere, readingFile } from "@/stores/databaseToolRun";
import { useDatabaseRestoreStore, useRestoreState } from "@/stores/databaseRestoreStore";
import { restoreBlocker, restoreOptions, restoreWarnings } from "@/lib/database/restoreModel";
import { BackendError } from "@/services/backendErrors";
import { formatSize } from "@/components/filetransfer/SFTPTypes";
import { connectionDisplayName } from "@/utils/connectionDisplayName";
import { formatNumber } from "@/utils/localeFormat";
import { confirmMessage, useProductionConfirm } from "../../shared/useProductionConfirm";
import { ToolIdleFooter, ToolLayout, ToolNote, ToolRunButton, ToolSection } from "../shared/ToolFrame";
import { ToolFileRow } from "../shared/ToolFileRow";
import { ToolDone, ToolFailed, ToolProgress, elapsedSeconds, percentOf } from "../shared/ToolOutcome";
import { needsDatabase, toolDatabase, toolDatabaseName } from "../shared/toolDatabase";
import type { ToolViewProps } from "../ToolTabView";
import { RestoreOptions } from "./RestoreOptions";
import { RestoreStatements } from "./RestoreStatements";

export function RestoreTool({ sessionId, session, tab, connection, connected, layout }: ToolViewProps) {
  const { t } = useTranslation();
  const state = useRestoreState(tab.id);
  const pick = useDatabaseRestoreStore((s) => s.pick);
  const run = useDatabaseRestoreStore((s) => s.run);
  const cancel = useDatabaseRestoreStore((s) => s.cancel);
  const { file, preview, phase, progress, summary, error } = state;
  const options = restoreOptions(state);
  const running = phase === "running";
  const busy = running ? t("database.restore.blocked.running") : phase === "staging" ? t("database.restore.blocked.inspecting") : undefined;
  const mobile = layout === "mobile";
  const settings = connection.database;
  const blockedKey = restoreBlocker({
    readOnly: !!settings?.read_only,
    connected,
    noDatabase: needsDatabase(session, tab),
    busy: busyElsewhere(session, phase),
    inspecting: readingFile(phase),
    file: !!file && !!preview,
    statements: preview?.statements ?? 0,
  });
  const blocked = blockedKey && t(blockedKey);
  const statements = preview?.statements ?? 0;
  const n = formatNumber(statements);
  const drops = preview?.drops ?? 0;
  const database = toolDatabase(session, tab);
  const target = toolDatabaseName(session, tab, connection);
  const host = connectionDisplayName(connection);

  const environment = settings?.environment;
  const extra = [
    drops > 0 && t("database.restore.dropsMessage", { count: drops, n: formatNumber(drops), database: target }),
    !options.transaction && t("database.restore.noTransactionMessage"),
  ].filter(Boolean).join(" ");
  const message = confirmMessage(t, connection, "database.restore.productionMessage", { count: statements, n, database: target }, extra);
  const ask = drops > 0 ? t("database.restore.dropsTitle") : !options.transaction ? t("database.restore.noTransactionTitle") : undefined;
  const confirm = useProductionConfirm(environment, () => void run(sessionId, tab.id, tab.database), message, {
    confirmLabel: t("database.restore.button"),
    productionTitle: t("database.restore.productionTitle"),
    ask,
  });

  const runButton = (label: string, icon: string) => (
    <ToolRunButton data-restore-run label={label} icon={icon} blocked={blocked} mobile={mobile} onRun={confirm.request} />
  );

  const warnings = restoreWarnings(preview, session.engine, database, target);
  const targetSection = (
    <ToolSection title={t("database.restore.target")}>
      <p data-restore-target className="px-3 py-2.5 text-sm wrap-break-word text-(--t-text-primary)">
        {database === null ? t("database.restore.intoHost", { host }) : t("database.restore.into", { database, host })}
      </p>
      {warnings.map((w) => <ToolNote key={w.key} warn data-restore-warning={w.key.split(".").pop()}>{t(w.key, w.values)}</ToolNote>)}
    </ToolSection>
  );

  const fileSection = (
    <ToolSection title={t("database.restore.file")}>
      <ToolFileRow
        state={state}
        details={preview && t("database.restore.fileDetails", { count: statements, n, size: formatSize(preview.size), encoding: preview.encoding })}
        busy={busy}
        onChoose={() => void pick(sessionId, tab.id)}
      />
    </ToolSection>
  );

  const optionsSection = (
    <ToolSection title={t("database.restore.options")}>
      <RestoreOptions tabId={tab.id} engine={session.engine} state={state} options={options} busy={busy} />
    </ToolSection>
  );

  const failureNote = !options.transaction ? "database.restore.kept"
    : SERVER_LEVEL.has(session.engine) ? "database.restore.keptBeforeStructure"
    : "database.restore.rolledBack";

  let footer: ReactNode;
  if (running) {
    const done = (progress?.done ?? 0) + (progress?.errors ?? 0);
    const values = { done: formatNumber(done), total: formatNumber(progress?.total ?? statements) };
    footer = (
      <ToolProgress
        percent={progress ? percentOf(progress.bytes, progress.size) : 0}
        label={progress?.errors
          ? t("database.restore.progressErrors", { ...values, count: progress.errors, n: formatNumber(progress.errors) })
          : t("database.restore.progress", values)}
        onCancel={() => void cancel(tab.id)}
      />
    );
  } else if (phase === "done" && summary) {
    const values = { done: formatNumber(summary.done), seconds: elapsedSeconds(summary.elapsedMs) };
    footer = (
      <ToolDone>
        {summary.failed
          ? t("database.restore.doneErrors", { ...values, count: summary.failed, n: formatNumber(summary.failed) })
          : t("database.restore.done", { ...values, count: summary.done, n: values.done })}
      </ToolDone>
    );
  } else if (phase === "failed" && error) {
    const before = error instanceof BackendError ? error.params.statement : undefined;
    footer = (
      <ToolFailed
        error={error}
        cancelled={before ? t("database.restore.cancelledBefore", { n: formatNumber(Number(before)) }) : t("database.restore.cancelled")}
        note={t(failureNote)}
        retry={runButton(t("database.tools.tryAgain"), "lucide:rotate-ccw")}
      />
    );
  } else {
    const label = preview ? t("database.restore.run", { count: statements, n, database: target }) : t("database.restore.button");
    footer = <ToolIdleFooter blocked={blocked} mobile={mobile}>{runButton(label, "lucide:play")}</ToolIdleFooter>;
  }

  return (
    <ToolLayout
      data-db-restore
      label={t("database.tools.restore.title")}
      mobile={mobile}
      side={<>{targetSection}{fileSection}{optionsSection}</>}
      main={{ title: t("database.restore.statementsTitle"), body: <RestoreStatements preview={preview} summary={phase === "done" ? summary : null} /> }}
      footer={footer}
      dialog={confirm.dialog}
    />
  );
}
