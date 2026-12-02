// The individual pages of the import wizard. Stateless: ImportWizard owns the
// state and passes values and setters down.
import { Icon } from "@iconify/react";
import { useTranslation } from "react-i18next";
import { FormSelect } from "@/components/shared/FormSelect";
import type { TableInfo } from "@/lib/database/catalog";
import { displayCell } from "@/lib/database/files";
import type { ColumnMapping, ParsedImport } from "@/lib/database/transfer";
import type { Cell } from "@/lib/database/types";
import { CheckOption, Field, InlineNotice, TextInput } from "../controls";
import { ToolButton } from "../../results/ToolButton";
import { FileDrop } from "../FileDrop";
import { ToolTable, type ToolColumn } from "../ToolTable";
import {
  BATCH_SIZES, IMPORT_EXTENSIONS, NULL_MODES, targetOf, setTarget, type ImportOptions,
} from "./importModel";

export interface PickedFile {
  name: string;
  size: number;
}

export function FileStep({
  file, data, onFile, busy,
}: {
  file: PickedFile | null;
  data: ParsedImport | null;
  onFile: (file: File) => void;
  busy: boolean;
}) {
  const { t } = useTranslation();
  return (
    <div className="flex flex-col gap-3">
      <FileDrop
        accept={IMPORT_EXTENSIONS}
        hint={t("database.tools.import.dropHint")}
        formats={t("database.tools.import.formats", { extensions: IMPORT_EXTENSIONS.join(", ") })}
        busy={busy}
        onFile={onFile}
        inputTestId="import-file-input"
      />
      {file && data && (
        <InlineNotice tone="info">
          {t("database.tools.import.parsed", {
            name: file.name,
            size: (file.size / 1024).toLocaleString(undefined, { maximumFractionDigits: 1 }),
            rows: data.rows.length.toLocaleString(),
            columns: data.header.length,
          })}
        </InlineNotice>
      )}
    </div>
  );
}

export function MappingStep({
  data, table, mapping, onChange, onAuto, sourceLabel, hint,
}: {
  /** Source column names, plus sample rows for the "first value" column. */
  data: ParsedImport;
  table: TableInfo;
  mapping: ColumnMapping[];
  onChange: (next: ColumnMapping[]) => void;
  onAuto: () => void;
  /** Header of the source column (copy-table: "Source column"). */
  sourceLabel?: string;
  hint?: string;
}) {
  const { t } = useTranslation();
  const targets = [
    { value: "-1", label: t("database.tools.import.skip") },
    ...table.columns.flatMap((c, i) => (c.writable ? [{ value: String(i), label: `${c.name} · ${c.type}` }] : [])),
  ];
  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-center gap-2">
        <p className="flex-1 text-xs text-(--t-text-dim)">{hint ?? t("database.tools.import.mappingHint", { table: table.name })}</p>
        <ToolButton icon="lucide:wand-sparkles" label={t("database.tools.import.autoMap")} text={t("database.tools.import.autoMap")} onClick={onAuto} />
        <ToolButton icon="lucide:eraser" label={t("database.tools.import.skipAll")} text={t("database.tools.import.skipAll")} onClick={() => onChange([])} />
      </div>
      <div role="table" aria-label={t("database.tools.import.mapping")} className="rounded-md border border-(--t-border) divide-y divide-(--t-border)">
        <div role="row" className="grid grid-cols-[1fr_1fr_auto_1.2fr] gap-3 px-3 h-[1.867rem] items-center text-xs font-semibold text-(--t-text-dim) bg-(--t-bg-toolbar)">
          <span role="columnheader">{sourceLabel ?? t("database.tools.import.sourceColumn")}</span>
          <span role="columnheader">{t("database.tools.import.sample")}</span>
          <span aria-hidden />
          <span role="columnheader">{t("database.tools.import.targetColumn")}</span>
        </div>
        {data.header.map((name, source) => {
          const target = targetOf(mapping, source);
          return (
            <div role="row" key={source} className="grid grid-cols-[1fr_1fr_auto_1.2fr] gap-3 px-3 py-1 items-center text-sm">
              <span role="cell" className="font-mono text-xs truncate" title={name}>{name || `#${source + 1}`}</span>
              <span role="cell" className="text-xs text-(--t-text-dim) truncate" title={data.rows[0]?.[source]}>{data.rows[0]?.[source] ?? ""}</span>
              <Icon icon="lucide:arrow-right" width={13} className={target < 0 ? "text-(--t-text-muted)" : "text-(--t-accent)"} />
              <span role="cell">
                <FormSelect
                  value={String(target)}
                  options={targets}
                  onChange={(v) => onChange(setTarget(mapping, source, Number(v)))}
                  ariaLabel={t("database.tools.import.targetFor", { column: name })}
                />
              </span>
            </div>
          );
        })}
      </div>
    </div>
  );
}

export function OptionsStep({
  options, onChange, tableName, writable,
}: {
  options: ImportOptions;
  onChange: (next: ImportOptions) => void;
  tableName: string;
  writable: boolean;
}) {
  const { t } = useTranslation();
  const set = (patch: Partial<ImportOptions>) => onChange({ ...options, ...patch });
  return (
    <div className="grid grid-cols-2 gap-4 max-w-2xl">
      <Field label={t("database.tools.import.nullValue")} hint={t("database.tools.import.nullHint")}>
        <FormSelect
          value={options.nullMode}
          options={NULL_MODES.map((mode) => ({ value: mode, label: t(`database.tools.import.nullModes.${mode}`) }))}
          onChange={(v) => set({ nullMode: v as ImportOptions["nullMode"] })}
          ariaLabel={t("database.tools.import.nullValue")}
        />
      </Field>
      {options.nullMode === "custom" ? (
        <Field label={t("database.tools.import.customNull")}>
          <TextInput value={options.customNull} onChange={(e) => set({ customNull: e.target.value })} spellCheck={false} />
        </Field>
      ) : <span />}
      <Field label={t("database.tools.import.batchSize")} hint={t("database.tools.import.batchHint")}>
        <FormSelect
          value={String(options.batchSize)}
          options={BATCH_SIZES.map((size) => ({ value: String(size), label: size.toLocaleString() }))}
          onChange={(v) => set({ batchSize: Number(v) })}
          ariaLabel={t("database.tools.import.batchSize")}
        />
      </Field>
      <span />
      <div className="col-span-2 flex flex-col gap-1">
        <CheckOption
          checked={options.truncate}
          disabled={!writable}
          onChange={(truncate) => set({ truncate })}
          label={t("database.tools.import.truncate", { table: tableName })}
        />
        {options.truncate && <InlineNotice tone="warning">{t("database.tools.import.truncateWarning", { table: tableName })}</InlineNotice>}
      </div>
    </div>
  );
}

interface PreviewRow {
  index: number;
  values: Cell[];
}

export function PreviewStep({
  columns, rows, total, error,
}: {
  columns: string[];
  rows: Cell[][];
  total: number;
  error: string | null;
}) {
  const { t } = useTranslation();
  const tableColumns: ToolColumn<PreviewRow>[] = [
    { key: "n", label: "#", width: "3.5rem", align: "right", render: (r) => <span className="text-(--t-text-dim)">{r.index + 1}</span> },
    ...columns.map<ToolColumn<PreviewRow>>((name, i) => ({
      key: "c" + i,
      label: name,
      width: "10rem",
      title: (r) => (r.values[i] === null ? "NULL" : displayCell(r.values[i])),
      render: (r) => (r.values[i] === null ? <span className="text-(--t-text-muted) italic">NULL</span> : displayCell(r.values[i])),
    })),
  ];
  return (
    <div className="flex flex-col gap-2 min-h-0 h-full">
      <p className="text-xs text-(--t-text-dim)">{t("database.tools.import.previewHint", { shown: rows.length, total: total.toLocaleString() })}</p>
      {error && <InlineNotice tone="error">{error}</InlineNotice>}
      <div className="flex-1 min-h-48 flex flex-col rounded-md border border-(--t-border)">
        <ToolTable
          ariaLabel={t("database.tools.import.preview")}
          columns={tableColumns}
          rows={rows.map((values, index) => ({ index, values }))}
          rowKey={(r) => String(r.index)}
        />
      </div>
    </div>
  );
}
