import { memo, useCallback, useMemo, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import type { DbDumpRequest } from "@/services/database";
import { schemaOf, tableTarget } from "@/stores/databaseStore";
import { busyElsewhere } from "@/stores/databaseToolRun";
import { useDatabaseDumpStore, useDumpState } from "@/stores/databaseDumpStore";
import { chosenKeys, dumpBlocker, dumpEntries, dumpFileName, presetChoice, withKeys } from "@/lib/database/dumpModel";
import { formatSize } from "@/components/filetransfer/SFTPTypes";
import { formatNumber } from "@/utils/localeFormat";
import { useLoadSchemas } from "../../shared/useLoadSchemas";
import { ToolIdleFooter, ToolLayout, ToolNote, ToolOption, ToolRunButton, ToolSection } from "../shared/ToolFrame";
import { ToolDone, ToolFailed, ToolProgress, elapsedSeconds, percentOf } from "../shared/ToolOutcome";
import { needsDatabase, toolDatabaseName } from "../shared/toolDatabase";
import type { ToolViewProps } from "../ToolTabView";
import { DumpObjects } from "./DumpObjects";

const DIVIDED = "border-t border-t-(--t-border)";

const Objects = memo(DumpObjects);

export function DumpTool({ sessionId, session, tab, connection, connected, layout }: ToolViewProps) {
  const { t } = useTranslation();
  const state = useDumpState(tab.id);
  const choose = useDatabaseDumpStore((s) => s.choose);
  const setOptions = useDatabaseDumpStore((s) => s.setOptions);
  const save = useDatabaseDumpStore((s) => s.save);
  const cancel = useDatabaseDumpStore((s) => s.cancel);
  useLoadSchemas(sessionId, connected, [tab.database]);

  const schema = schemaOf(session, tab.database);
  const entries = useMemo(() => dumpEntries(schema.tree), [schema.tree]);
  const preset = tab.tool?.table ?? null;
  const choice = useMemo(() => state.choice ?? presetChoice(preset), [state.choice, preset]);
  const chosen = useMemo(() => chosenKeys(choice, entries), [choice, entries]);
  const onSet = useCallback(
    (keys: readonly string[], on: boolean) => choose(tab.id, withKeys(choice, entries, keys, on)),
    [choose, tab.id, choice, entries],
  );
  const { phase, structure, data, dropExisting, progress, summary, error } = state;
  const running = phase === "running";
  const busy = running ? t("database.dump.blocked.running") : undefined;
  const mobile = layout === "mobile";
  const blockedKey = dumpBlocker({
    connected,
    noDatabase: needsDatabase(session, tab),
    busy: busyElsewhere(session, phase),
    loading: schema.loading && !entries.length,
    objects: chosen.size,
    structure,
    data,
  });
  const blocked = blockedKey && t(blockedKey);

  const request = (): DbDumpRequest => ({
    objects: entries.filter((e) => chosen.has(e.key)).map((e) => ({ table: tableTarget(session.engine, { schema: e.schema, table: e.name }), view: e.view })),
    structure,
    data,
    dropExisting: structure && dropExisting,
  });
  const fileName = () => dumpFileName(toolDatabaseName(session, tab, connection), new Date());
  const saveButton = (label: string, icon: string) => (
    <ToolRunButton
      data-dump-save
      label={label}
      icon={icon}
      blocked={blocked}
      mobile={mobile}
      onRun={() => void save(sessionId, tab.id, tab.database, request(), fileName())}
    />
  );
  const rowsLabel = (rows: number) => t("database.dump.rows", { count: rows, n: formatNumber(rows) });

  const contents = (
    <ToolSection title={t("database.dump.contents")}>
      <ToolOption
        data-dump-option="structure"
        checked={structure}
        label={t("database.dump.structure")}
        hint={t("database.dump.structureHint")}
        reason={busy}
        onChange={(on) => setOptions(tab.id, { structure: on })}
      />
      <ToolOption
        data-dump-option="data"
        className={DIVIDED}
        checked={data}
        label={t("database.dump.data")}
        hint={t("database.dump.dataHint")}
        reason={busy}
        onChange={(on) => setOptions(tab.id, { data: on })}
      />
      <ToolOption
        data-dump-option="drop"
        className={DIVIDED}
        checked={structure && dropExisting}
        label={t("database.dump.drop")}
        hint={t("database.dump.dropHint")}
        reason={busy ?? (structure ? undefined : t("database.dump.dropNeedsStructure"))}
        danger
        onChange={(on) => setOptions(tab.id, { dropExisting: on })}
      />
      {session.engine !== "sqlite" && <ToolNote data-dump-note="not-included">{t(`database.dump.notIncluded.${session.engine}`)}</ToolNote>}
    </ToolSection>
  );

  let footer: ReactNode;
  if (running) {
    const rows = progress?.rows ?? 0;
    footer = (
      <ToolProgress
        percent={progress ? percentOf(progress.objectsDone, progress.objects) : 0}
        detail={progress?.current}
        label={t("database.dump.progress", {
          done: formatNumber(progress?.objectsDone ?? 0),
          total: formatNumber(progress?.objects ?? chosen.size),
          rows: rowsLabel(rows),
        })}
        onCancel={() => void cancel(tab.id)}
      />
    );
  } else if (phase === "done" && summary) {
    footer = (
      <ToolDone action={saveButton(t("database.dump.saveAgain"), "lucide:download")}>
        {t("database.dump.done", {
          count: summary.objects,
          n: formatNumber(summary.objects),
          rows: rowsLabel(summary.rows),
          size: formatSize(summary.bytes),
          seconds: elapsedSeconds(summary.elapsedMs),
        })}
      </ToolDone>
    );
  } else if (phase === "failed" && error) {
    footer = (
      <ToolFailed
        error={error}
        cancelled={t("database.dump.cancelled")}
        note={t("database.dump.noFile")}
        retry={saveButton(t("database.tools.tryAgain"), "lucide:rotate-ccw")}
      />
    );
  } else {
    footer = <ToolIdleFooter blocked={blocked} mobile={mobile}>{saveButton(t("database.dump.save"), "lucide:download")}</ToolIdleFooter>;
  }

  return (
    <ToolLayout
      data-db-dump
      label={t("database.tools.dump.title")}
      mobile={mobile}
      side={contents}
      main={{
        title: t("database.dump.objects"),
        body: (
          <Objects entries={entries} chosen={chosen} loading={schema.loading} busy={busy} onSet={onSet} />
        ),
      }}
      footer={footer}
    />
  );
}
