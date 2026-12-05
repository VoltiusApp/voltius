import { useEffect, useMemo, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import type { Connection } from "@/types";
import type { DbColumnNode } from "@/services/database";
import { isBusy, schemaOf, useDatabaseStore, type DbQueryTab, type DbSessionState } from "@/stores/databaseStore";
import { readingFile, useDatabaseImportStore, useImportState } from "@/stores/databaseImportStore";
import { importBlocker } from "@/lib/database/importModel";
import { tableLabel as labelOf, type TableRef } from "@/lib/database/sql";
import { FormSelect } from "@/components/shared/FormSelect";
import { CheckboxBox } from "@/components/shared/Checkbox";
import { ToolbarButton } from "@/components/shared/ToolbarButton";
import { CARD_PANE } from "@/components/shared/paneFrame";
import { connectionDisplayName } from "@/utils/connectionDisplayName";
import { formatNumber } from "@/utils/localeFormat";
import { useLoadSchemas } from "../../shared/useLoadSchemas";
import { useProductionConfirm } from "../../shared/useProductionConfirm";
import { ImportFile } from "./ImportFile";
import { ImportMapping } from "./ImportMapping";
import { ImportOutcome, ImportProgress } from "./ImportOutcome";
import { ImportPreview } from "./ImportPreview";

const NO_COLUMNS: DbColumnNode[] = [];

const tableValue = (ref: TableRef) => JSON.stringify([ref.schema, ref.table]);

function Section({ title, className = "shrink-0", children }: { title: string; className?: string; children: ReactNode }) {
  return (
    <section className={`flex flex-col ${className}`}>
      <h3 className="px-1 pb-1.5 text-xs font-semibold text-(--t-text-secondary)">{title}</h3>
      <div className={`flex flex-col flex-1 min-h-0 ${CARD_PANE}`}>{children}</div>
    </section>
  );
}

function useTargetTables(session: DbSessionState, database: string | null) {
  const { tree } = schemaOf(session, database);
  return useMemo(
    () => tree?.schemas.flatMap((s) => s.tables.filter((x) => x.kind === "table").map((table) => ({ schema: s.name, table }))) ?? [],
    [tree],
  );
}

export function ImportTool({ sessionId, session, tab, connection, connected, layout }: {
  sessionId: string;
  session: DbSessionState;
  tab: DbQueryTab;
  connection: Connection;
  connected: boolean;
  layout: "desktop" | "mobile";
}) {
  const { t } = useTranslation();
  const state = useImportState(tab.id);
  const setTarget = useDatabaseImportStore((s) => s.setTarget);
  const setReplace = useDatabaseImportStore((s) => s.setReplace);
  const setTargets = useDatabaseImportStore((s) => s.setTargets);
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
    busy: isBusy(session) && !running,
    inspecting: readingFile(phase),
  });
  const blocked = blockedKey && t(blockedKey);

  const environment = settings?.environment;
  const message = [
    environment === "production" && t("database.import.productionMessage", {
      table: tableLabel,
      name: connectionDisplayName(connection),
      environment: t(`database.form.environment.${environment}`),
    }),
    state.replace && t("database.import.replaceMessage", { table: tableLabel }),
  ].filter(Boolean).join(" ");
  const confirm = useProductionConfirm(environment, () => { if (ref) void run(sessionId, tab.id, ref, tab.database); }, message, {
    confirmLabel: t("database.import.button"),
    productionTitle: t("database.import.productionTitle"),
    ask: state.replace ? t("database.import.replaceTitle", { table: tableLabel }) : undefined,
  });
  const request = () => { if (!blocked) confirm.request(); };

  const pickTable = (value: string) => {
    const [schema, table] = JSON.parse(value) as [string, string];
    setToolTable(sessionId, tab.id, { schema, table });
  };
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

  const previewSection = (
    <Section title={t("database.import.preview")} className={mobile ? "h-80 shrink-0" : "flex-1 min-w-0 min-h-0"}>
      <ImportPreview engine={session.engine} preview={preview} mapping={mapping} targets={targets} />
    </Section>
  );

  const replaceOption = (
    <button
      type="button"
      role="checkbox"
      aria-checked={state.replace}
      aria-disabled={!!busy || undefined}
      title={busy}
      onClick={() => setReplace(tab.id, !state.replace)}
      className={`flex items-start gap-2.5 shrink-0 px-3 py-2.5 text-left ${CARD_PANE} aria-disabled:opacity-50`}
    >
      <span className="mt-0.5"><CheckboxBox checked={state.replace} /></span>
      <span className="min-w-0">
        <span className="block text-sm font-medium text-(--t-status-error)">{t("database.import.replace")}</span>
        <span className="block text-xs text-(--t-text-dim)">{t("database.import.replaceHint")}</span>
      </span>
    </button>
  );

  const importButton = (label: string, icon: string) => (
    <ToolbarButton
      data-import-run
      variant="accent"
      icon={icon}
      iconSize={16}
      label={label}
      className={mobile ? "w-full justify-center" : ""}
      aria-disabled={!!blocked || undefined}
      title={blocked ?? undefined}
      onClick={request}
    />
  );

  let footer: ReactNode;
  if (running) {
    footer = <ImportProgress progress={state.progress} onCancel={() => void cancel(tab.id)} />;
  } else if (phase === "done" || phase === "failed") {
    footer = (
      <ImportOutcome
        state={state}
        onOpen={() => { if (ref) void openTable(sessionId, ref, "data", tab.database); }}
        retry={importButton(t("database.import.tryAgain"), "lucide:rotate-ccw")}
      />
    );
  } else {
    footer = (
      <div className={`flex gap-3 ${mobile ? "flex-col-reverse items-stretch" : "items-center justify-end"}`}>
        {blocked && <span className="min-w-0 text-xs text-(--t-text-dim)">{blocked}</span>}
        {importButton(runLabel, "lucide:file-up")}
      </div>
    );
  }

  return (
    <div data-db-import role="region" aria-label={t("database.tools.import.title")} className="flex flex-col flex-1 min-h-0">
      {mobile ? (
        <div className="flex flex-col flex-1 min-h-0 gap-4 p-4 overflow-y-auto">
          {targetSection}{fileSection}{columnsSection}{previewSection}{replaceOption}
        </div>
      ) : (
        <div className="flex flex-1 min-h-0 gap-3 p-3">
          <div className="flex flex-col gap-3 w-[420px] max-w-[45%] shrink-0 min-h-0 overflow-y-auto">
            {targetSection}{fileSection}{columnsSection}{replaceOption}
          </div>
          {previewSection}
        </div>
      )}
      <footer
        className={`shrink-0 border-t border-t-(--t-border) ${mobile ? "px-4 pt-3" : "px-3 py-2.5"}`}
        style={mobile ? { paddingBottom: "max(0.75rem, env(safe-area-inset-bottom))" } : undefined}
      >
        {footer}
      </footer>
      {confirm.dialog}
    </div>
  );
}
