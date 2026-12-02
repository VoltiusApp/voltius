// Import wizard: (table) → file → mapping → options → preview → batched run
// with progress and cancel → summary.
import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { tableInfoFromDetails } from "@/lib/database/catalog";
import { tableActionStatements } from "@/lib/database/metadata";
import { guessMapping, importEdits, parseImportFile, type ColumnMapping, type ParsedImport } from "@/lib/database/transfer";
import type { Cell, DatabaseEngine, ObjectRef } from "@/lib/database/types";
import { invalidateCatalog, useTableDetails } from "@/stores/databaseCatalogStore";
import { ConfirmSqlModal } from "../../ConfirmSqlModal";
import { InlineNotice } from "../controls";
import { handleKeys } from "../keys";
import { SchemaSelect, TableSelect } from "../SessionPicker";
import { ToolFrame } from "../ToolFrame";
import { TypedConfirm } from "../ToolDialog";
import { errorMessage, notify } from "../toolActions";
import { paramObject, type ToolProps } from "../toolParams";
import { useToolTask } from "../useToolTask";
import { FileStep, MappingStep, OptionsStep, PreviewStep, type PickedFile } from "./ImportSteps";
import { ImportFooter, ImportResult, Stepper } from "./ImportChrome";
import {
  canAdvance, DEFAULT_IMPORT_OPTIONS, fileProblem, nullToken, previewData, wizardSteps, type ImportOptions, type ImportStep,
} from "./importModel";
import { runImport, type ImportSummary } from "./runImport";

export function ImportWizard({ session, tab }: ToolProps) {
  const { t } = useTranslation();
  const preset = paramObject(tab.params);
  const hasPreset = !!preset;
  const steps = useMemo(() => wizardSteps(hasPreset), [hasPreset]);
  const [step, setStep] = useState<ImportStep>(steps[0]);
  const [schema, setSchema] = useState(preset?.schema ?? session.explorer.schema ?? "");
  const [tableName, setTableName] = useState(preset?.name ?? "");
  const [file, setFile] = useState<PickedFile | null>(null);
  const [data, setData] = useState<ParsedImport | null>(null);
  const [mapping, setMapping] = useState<ColumnMapping[]>([]);
  const [options, setOptions] = useState<ImportOptions>(DEFAULT_IMPORT_OPTIONS);
  const [fileError, setFileError] = useState<string | null>(null);
  const [reading, setReading] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const ref = schema && tableName ? { schema, name: tableName, kind: "table" as const } : null;
  const details = useTableDetails(session, ref);
  const table = useMemo(() => (details.data ? tableInfoFromDetails(details.data, true) : null), [details.data]);
  const task = useToolTask<ImportSummary>([]);

  // A new table or file invalidates the mapping.
  useEffect(() => {
    if (!data || !table) return;
    try {
      setMapping(guessMapping(data.header, table));
    } catch {
      setMapping([]);
    }
  }, [data, table]);

  const preview = useMemo(() => {
    if (!data || !table) return { columns: [] as string[], rows: [] as Cell[][], error: null as string | null };
    const targets = [...new Set(mapping.map((m) => m.target))].sort((a, b) => a - b);
    try {
      const edits = importEdits(previewData(data), table, mapping, nullToken(options));
      const rows = edits.map((edit) => targets.map((i) => (edit.kind === "insert" ? (edit.values.get(i) ?? null) : null)));
      return { columns: targets.map((i) => table.columns[i]?.name ?? ""), rows, error: null };
    } catch (e) {
      return { columns: [], rows: [], error: errorMessage(e) };
    }
  }, [data, table, mapping, options]);

  const readFile = async (picked: File) => {
    const problem = fileProblem(picked.name, picked.size);
    if (problem) {
      setFileError(t(`database.tools.import.${problem}`, { name: picked.name }));
      return;
    }
    setReading(true);
    setFileError(null);
    try {
      const parsed = parseImportFile(picked.name, await picked.text());
      if (!parsed.rows.length) throw new Error(t("database.tools.import.noRows"));
      setFile({ name: picked.name, size: picked.size });
      setData(parsed);
    } catch (e) {
      setFileError(errorMessage(e));
    } finally {
      setReading(false);
    }
  };

  const start = () => {
    if (!data || !table || !ref) return;
    setConfirming(false);
    setStep("run");
    void task.run((ctx) => runImport(session, ref, table, data, mapping, options, ctx)).then((summary) => {
      if (summary?.truncated || summary?.inserted) invalidateCatalog(session.id, ref.schema);
      if (summary && !summary.cancelled) void notify(t("database.tools.import.done", { count: summary.inserted }));
    });
  };

  const index = steps.indexOf(step);
  const state = { tableReady: !!table, data, mapping, options, previewError: preview.error };
  const go = (delta: number) => setStep(steps[Math.max(0, Math.min(steps.length - 1, index + delta))]);
  const next = () => {
    if (!canAdvance(step, state)) return;
    if (step === "preview") {
      if (options.truncate || session.environment === "production") setConfirming(true);
      else start();
    } else go(1);
  };

  const onKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) =>
    handleKeys(e, [
      { spec: { key: "Enter", mod: true }, when: step !== "run", run: next },
      { spec: { key: "Backspace", alt: true }, when: index > 0 && step !== "run", run: () => go(-1) },
      { spec: { key: "Escape" }, when: task.running, run: task.cancel },
    ]);

  const subtitle = ref ? `${session.name} · ${ref.schema}.${ref.name}` : session.name;
  return (
    <ToolFrame
      icon="lucide:file-input"
      title={t("database.tools.import.title")}
      subtitle={subtitle}
      error={fileError ?? details.error ?? null}
      onDismissError={() => setFileError(null)}
      onKeyDown={onKeyDown}
      scroll={false}
      toolbar={<Stepper steps={steps} current={step} onPick={(s) => step !== "run" && steps.indexOf(s) < index && setStep(s)} />}
    >
      <div className="flex-1 min-h-0 overflow-auto p-4">
        {!session.writable && <div className="mb-3"><InlineNotice tone="warning">{t("database.tools.common.readOnlySession")}</InlineNotice></div>}
        {step === "table" && (
          <div className="grid grid-cols-2 gap-3 max-w-xl">
            <SchemaSelect session={session} value={schema} onChange={(v) => { setSchema(v); setTableName(""); }} ariaLabel={t("database.tools.common.schema")} />
            <TableSelect session={session} schema={schema || null} value={tableName} onChange={setTableName} ariaLabel={t("database.tools.common.table")} />
          </div>
        )}
        {step === "file" && <FileStep file={file} data={data} onFile={(f) => void readFile(f)} busy={reading} />}
        {step === "mapping" && data && table && (
          <MappingStep data={data} table={table} mapping={mapping} onChange={setMapping} onAuto={() => setMapping(guessMapping(data.header, table))} />
        )}
        {step === "mapping" && !table && <p className="text-xs text-(--t-text-dim)">{t("database.shared.loading")}</p>}
        {step === "options" && <OptionsStep options={options} onChange={setOptions} tableName={tableName} writable={session.writable} />}
        {step === "preview" && <PreviewStep columns={preview.columns} rows={preview.rows} total={data?.rows.length ?? 0} error={preview.error} />}
        {step === "run" && <ImportResult task={task} onRestart={() => { task.reset(); setStep(steps[0]); }} />}
      </div>
      {step !== "run" && (
        <ImportFooter
          canBack={index > 0}
          canNext={canAdvance(step, state) && (step !== "preview" || session.writable)}
          isLast={step === "preview"}
          rows={data?.rows.length ?? 0}
          onBack={() => go(-1)}
          onNext={next}
        />
      )}
      {confirming && ref && options.truncate && (
        <ConfirmSqlModal
          tone="danger"
          title={t("database.tools.import.confirmTitle", { table: ref.name })}
          message={t("database.tools.import.confirmTruncate", { table: ref.name, count: data?.rows.length ?? 0 })}
          statements={truncateSql(session.engine, ref)}
          typeToConfirm={session.environment === "production" ? ref.name : undefined}
          confirmLabel={t("database.tools.import.start")}
          onConfirm={start}
          onCancel={() => setConfirming(false)}
        />
      )}
      {confirming && ref && !options.truncate && (
        <TypedConfirm
          title={t("database.tools.import.confirmTitle", { table: ref.name })}
          message={t("database.tools.import.confirmInsert", { table: ref.name, count: data?.rows.length ?? 0 })}
          expected={session.environment === "production" ? ref.name : null}
          tone="warning"
          confirmLabel={t("database.tools.import.start")}
          onConfirm={start}
          onCancel={() => setConfirming(false)}
        />
      )}
    </ToolFrame>
  );
}

/** TRUNCATE statements shown before an import that empties the table first. */
function truncateSql(engine: DatabaseEngine, ref: ObjectRef): string[] {
  try {
    return tableActionStatements(engine, ref, { kind: "truncate" });
  } catch {
    return [];
  }
}
