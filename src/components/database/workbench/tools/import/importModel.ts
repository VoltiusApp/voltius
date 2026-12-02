// Pure state helpers for the import wizard: file checks, option handling,
// mapping edits, step gating and batching.
import type { ColumnMapping, ParsedImport } from "@/lib/database/transfer";

export const IMPORT_MAX_BYTES = 50 * 1024 * 1024;
export const IMPORT_EXTENSIONS = [".csv", ".tsv", ".txt", ".ndjson", ".jsonl"] as const;
export const BATCH_SIZES = [100, 500, 1000, 5000] as const;
export const PREVIEW_ROWS = 50;

export type NullMode = "none" | "empty" | "backslash-n" | "null-word" | "custom";
export const NULL_MODES: readonly NullMode[] = ["empty", "backslash-n", "null-word", "custom", "none"];

export interface ImportOptions {
  nullMode: NullMode;
  /** Token for nullMode "custom". */
  customNull: string;
  /** Delete all rows of the target table before importing. */
  truncate: boolean;
  batchSize: number;
}

export const DEFAULT_IMPORT_OPTIONS: ImportOptions = {
  nullMode: "empty",
  customNull: "",
  truncate: false,
  batchSize: 500,
};

/** Text that becomes NULL, or null when every value is kept as text. */
export function nullToken(options: Pick<ImportOptions, "nullMode" | "customNull">): string | null {
  switch (options.nullMode) {
    case "none":
      return null;
    case "empty":
      return "";
    case "backslash-n":
      return "\\N";
    case "null-word":
      return "NULL";
    case "custom":
      return options.customNull;
  }
}

/** Null when acceptable, else an i18n key below database.tools.import. */
export function optionsProblem(options: ImportOptions): string | null {
  if (options.nullMode === "custom" && !options.customNull) return "customNullRequired";
  if (!Number.isInteger(options.batchSize) || options.batchSize < 1 || options.batchSize > 10_000)
    return "batchSizeInvalid";
  return null;
}

export function fileProblem(name: string, size: number): string | null {
  const lower = name.toLowerCase();
  if (!IMPORT_EXTENSIONS.some((ext) => lower.endsWith(ext))) return "unsupportedFile";
  if (size > IMPORT_MAX_BYTES) return "fileTooLarge";
  if (size === 0) return "fileEmpty";
  return null;
}

/** Target column for a source column, or -1 when skipped. */
export function targetOf(mapping: readonly ColumnMapping[], source: number): number {
  return mapping.find((m) => m.source === source)?.target ?? -1;
}

/**
 * Maps `source` to `target` (-1 skips it). A target column takes at most one
 * source, so an earlier source mapped to the same target is unmapped.
 */
export function setTarget(mapping: readonly ColumnMapping[], source: number, target: number): ColumnMapping[] {
  const rest = mapping.filter((m) => m.source !== source && (target < 0 || m.target !== target));
  const next = target < 0 ? rest : [...rest, { source, target }];
  return next.sort((a, b) => a.source - b.source);
}

export function mappingProblem(mapping: readonly ColumnMapping[]): string | null {
  return mapping.length ? null : "noColumnsMapped";
}

export interface BatchRange {
  start: number;
  end: number;
}

export function batchRanges(total: number, size: number): BatchRange[] {
  const step = Math.max(1, Math.floor(size));
  const ranges: BatchRange[] = [];
  for (let start = 0; start < total; start += step)
    ranges.push({ start, end: Math.min(total, start + step) });
  return ranges;
}

/** First rows only, for the preview step. */
export function previewData(data: ParsedImport, rows = PREVIEW_ROWS): ParsedImport {
  return { header: data.header, rows: data.rows.slice(0, rows) };
}

export type ImportStep = "table" | "file" | "mapping" | "options" | "preview" | "run";

export function wizardSteps(hasPresetTable: boolean): ImportStep[] {
  const steps: ImportStep[] = ["file", "mapping", "options", "preview", "run"];
  return hasPresetTable ? steps : ["table", ...steps];
}

export interface StepState {
  tableReady: boolean;
  data: ParsedImport | null;
  mapping: readonly ColumnMapping[];
  options: ImportOptions;
  previewError: string | null;
}

/** Whether "Next" is allowed on `step`. */
export function canAdvance(step: ImportStep, state: StepState): boolean {
  switch (step) {
    case "table":
      return state.tableReady;
    case "file":
      return !!state.data && state.data.rows.length > 0;
    case "mapping":
      return mappingProblem(state.mapping) === null;
    case "options":
      return optionsProblem(state.options) === null;
    case "preview":
      return state.previewError === null;
    case "run":
      return false;
  }
}
