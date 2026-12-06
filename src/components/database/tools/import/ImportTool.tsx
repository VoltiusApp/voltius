import { useEffect, useMemo, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import type { DbColumnNode } from "@/services/database";
import { schemaOf, useDatabaseStore, type DbSessionState } from "@/stores/databaseStore";
import { effectsKey, useDatabaseImportStore, useImportState } from "@/stores/databaseImportStore";
import { busyElsewhere, readingFile } from "@/stores/databaseToolRun";
import { importBlocker } from "@/lib/database/importModel";
import { NO_WRITE_EFFECTS, writeWarning } from "@/lib/database/writeEffects";
import { tableLabel as labelOf, type TableRef } from "@/lib/database/sql";
import { FormSelect } from "@/components/shared/FormSelect";
import { CARD_PANE } from "@/components/shared/paneFrame";
import { formatNumber } from "@/utils/localeFormat";
import { useLoadSchemas } from "../../shared/useLoadSchemas";
import { confirmMessage, useProductionConfirm } from "../../shared/useProductionConfirm";
import { ImportFile } from "./ImportFile";
import { ImportMapping } from "./ImportMapping";
import { ImportOutcome, ImportProgress } from "./ImportOutcome";
import { ImportPreview } from "./ImportPreview";
import { ToolIdleFooter, ToolLayout, ToolOption, ToolRunButton, ToolSection as Section } from "../shared/ToolFrame";
import type { ToolViewProps } from "../ToolTabView";

const NO_COLUMNS: DbColumnNode[] = [];

const tableValue = (ref: TableRef) => JSON.stringify([ref.schema, ref.table]);

const tableOf = (value: string): TableRef => {
  const [schema, table] = JSON.parse(value) as [string, string];
  return { schema, table };
};

function useTargetTables(session: DbSessionState, database: string | null) {
  const { tree } = schemaOf(session, database);
  return useMemo(
    () => tree?.schemas.flatMap((s) => s.tables.filter((x) => x.kind === "table").map((table) => ({ schema: s.name, table }))) ?? [],
    [tree],
  );
}

export function ImportTool({ sessionId, session, tab, connection, connected, layout }: ToolViewProps) {
  const { t } = useTranslation();
  const state = useImportState(tab.id);
  const setTarget = useDatabaseImportStore((s) => s.setTarget);
  const setReplace = useDatabaseImportStore((s) => s.setReplace);
  const setTargets = useDatabaseImportStore((s) => s.setTargets);
  const loadEffects = useDatabaseImportStore((s) => s.loadEffects);
  const run = useDatabaseImportStore((s) => s.run);
  const cancel = useDatabaseImportStore((s) => s.cancel);
  const setToolTable = useDatabaseStore((s) => s.setToolTable);
  const openTable = useDatabaseStore((s) => s.openTable);
  useLoadSchemas(sessionId, connected, [tab.database]);

  const tables = useTargetTables(session, tab.database);
  const ref = tab.tool?.table ?? null;
  const target = ref ? tables.find((x) => x.schema === ref.schema && x.table.name === ref.table) ?? null : null;
  const targets = target?.table.columns ?? NO_COLUMNS;
  const targetKey = ref && target ? tableValue(ref) : null;
  useEffect(() => setTargets(tab.id, targetKey, targets), [setTargets, tab.id, targetKey, targets]);
  useEffect(() => {
    if (connected && targetKey) void loadEffects(sessionId, tab.id, tab.database, tableOf(targetKey));
  }, [loadEffects, sessionId, tab.id, tab.database, connected, targetKey]);

  const nameOf = (schema: string, table: string) => labelOf(session.engine, { schema, table });
  const tableLabel = ref && nameOf(ref.schema, ref.table);
  const { file, preview, mapping, phase } = state;
  const running = phase === "running";
  const staging = phase === "staging";
  const busy = running ? t("database.import.blocked.busy") : staging ? t("database.import.blocked.inspecting") : undefined;
  const settings = connection.database;
  const blockedKey = importBlocker({
    table: !!target,
    file: !!file,
    mapped: mapping.length,
    readOnly: !!settings?.read_only,
    connected,
    busy: busyElsewhere(session, phase),
    inspecting: readingFile(phase),
  });
  const blocked = blockedKey && t(blockedKey);

  const environment = settings?.environment;
  const effects = ref && state.effects?.key === effectsKey(tab.database, ref) ? state.effects.effects : NO_WRITE_EFFECTS;
  const warning = writeWarning(t, effects, state.replace && tableLabel ? { message: t("database.import.replaceMessage", { table: tableLabel }), table: tableLabel } : null);
  const message = confirmMessage(t, connection, "database.import.productionMessage", { table: tableLabel }, warning);
  const confirm = useProductionConfirm(environment, () => { if (ref) void run(sessionId, tab.id, ref, tab.database); }, message, {
    confirmLabel: t("database.import.button"),
    productionTitle: t("database.import.productionTitle"),
    ask: state.replace ? t("database.import.replaceTitle", { table: tableLabel }) : undefined,
  });

  const pickTable = (value: string) => setToolTable(sessionId, tab.id, tableOf(value));
  const runLabel = tableLabel
    ? t("database.import.run", { count: mapping.length, n: formatNumber(mapping.length), table: tableLabel })
    : t("database.import.button");
  const mobile = layout === "mobile";

  const targetSection = (
    <Section title={t("database.import.target")}>
      <div className="p-2">
        <FormSelect
          value={targetKey ?? ""}
          title={t("database.import.target")}
          ariaLabel={t("database.import.target")}
          disabled={!!busy || tables.length === 0}
          tooltip={busy ?? (tables.length === 0 ? t("database.import.noTables") : undefined)}
          options={[
            { value: "", label: t(schemaOf(session, tab.database).loading ? "database.import.tablesLoading" : "database.import.chooseTable"), disabled: true },
            ...tables.map((x) => ({ value: tableValue({ schema: x.schema, table: x.table.name }), label: nameOf(x.schema, x.table.name) })),
          ]}
          onChange={pickTable}
        />
      </div>
    </Section>
  );

  const fileSection = (
    <Section title={t("database.import.file")}>
      <ImportFile tabId={tab.id} state={state} busy={busy} />
    </Section>
  );

  const columnsSection = (
    <Section title={t("database.import.columns")}>
      <ImportMapping preview={preview} mapping={mapping} targets={targets} busy={busy} onTarget={(source, to) => setTarget(tab.id, source, to)} />
    </Section>
  );

  const replaceOption = (
    <ToolOption
      checked={state.replace}
      label={t("database.import.replace")}
      hint={t("database.import.replaceHint")}
      reason={busy}
      danger
      className={CARD_PANE}
      onChange={(on) => setReplace(tab.id, on)}
    />
  );

  const importButton = (label: string, icon: string) => (
    <ToolRunButton data-import-run label={label} icon={icon} blocked={blocked} mobile={mobile} onRun={confirm.request} />
  );

  let footer: ReactNode;
  if (running) {
    footer = <ImportProgress progress={state.progress} onCancel={() => void cancel(tab.id)} />;
  } else if (phase === "done" || phase === "failed") {
    footer = (
      <ImportOutcome
        state={state}
        effects={effects}
        onOpen={() => { if (ref) void openTable(sessionId, ref, "data", tab.database); }}
        retry={importButton(t("database.tools.tryAgain"), "lucide:rotate-ccw")}
      />
    );
  } else {
    footer = <ToolIdleFooter blocked={blocked} mobile={mobile}>{importButton(runLabel, "lucide:file-up")}</ToolIdleFooter>;
  }

  return (
    <ToolLayout
      data-db-import
      label={t("database.tools.import.title")}
      mobile={mobile}
      side={<>{targetSection}{fileSection}{columnsSection}</>}
      main={{ title: t("database.import.preview"), body: <ImportPreview engine={session.engine} preview={preview} mapping={mapping} targets={targets} /> }}
      trailing={replaceOption}
      footer={footer}
      dialog={confirm.dialog}
    />
  );
}
