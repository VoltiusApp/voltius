// What a run will do before it starts: which statements, which named
// parameters, whether it writes, what needs confirmation. Pure.
import { analyzeSql, bindParameters, parameterNames, splitStatements, statementAt } from "@/lib/database/sqlText";
import type { Cell, DangerReason, DatabaseEngine, Environment } from "@/lib/database/types";
import type { PreparedStatement } from "./queryExecution";

export interface EditorRange {
  text: string;
  /** Offset inside the editor document; absent for text from history. */
  from?: number;
}

export interface RunPlan {
  ranges: EditorRange[];
  parameters: string[];
  readOnly: boolean[];
  writes: boolean;
  dangerous: DangerReason[];
  /** DDL ran: the catalog cache must be refreshed afterwards. */
  ddl: boolean;
}

export type ParameterType = "auto" | "text" | "number" | "null";
export interface ParameterValue {
  value: string;
  type: ParameterType;
}

const DDL_KINDS = new Set(["CREATE", "ALTER", "DROP", "RENAME", "TRUNCATE", "COMMENT"]);

function offsetRanges(engine: DatabaseEngine, text: string, base: number): EditorRange[] {
  return splitStatements(engine, text)
    .filter((r) => r.text.trim() !== "")
    .map((r) => ({ text: r.text, from: base + r.from }));
}

/**
 * Statements to run. "statement": the selection (split when it holds
 * several) or the statement at the cursor. "script": the selection or the
 * whole document, split into statements.
 */
export function rangesForRun(
  engine: DatabaseEngine,
  doc: string,
  selection: { from: number; to: number },
  mode: "statement" | "script",
): EditorRange[] {
  if (selection.to > selection.from)
    return offsetRanges(engine, doc.slice(selection.from, selection.to), selection.from);
  if (mode === "script") return offsetRanges(engine, doc, 0);
  const range = statementAt(engine, doc, selection.from);
  return range && range.text.trim() ? [{ text: range.text, from: range.from }] : [];
}

export function planRun(engine: DatabaseEngine, ranges: EditorRange[]): RunPlan {
  const analyses = ranges.map((r) => analyzeSql(engine, r.text));
  const parameters = [...new Set(ranges.flatMap((r) => parameterNames(r.text)))];
  const kinds = analyses.flatMap((a) => a.kinds.map((k) => k.toUpperCase()));
  return {
    ranges,
    parameters,
    readOnly: analyses.map((a) => a.readOnly),
    writes: analyses.some((a) => !a.readOnly),
    dangerous: [...new Set(analyses.flatMap((a) => a.dangerous))],
    ddl: kinds.some((k) => DDL_KINDS.has(k)),
  };
}

/** Production connections confirm every write; elsewhere only dangerous statements. */
export function needsConfirmation(plan: RunPlan, environment: Environment): boolean {
  return plan.dangerous.length > 0 || (environment === "production" && plan.writes);
}

export function coerceParameter(input: ParameterValue): Cell {
  const text = input.value;
  if (input.type === "null") return null;
  if (input.type === "text") return text;
  const integer = /^\s*-?\d+\s*$/.test(text);
  const decimal = /^\s*-?(\d+\.\d*|\.\d+|\d+)(e[+-]?\d+)?\s*$/i.test(text);
  if (input.type === "number") {
    if (integer) return BigInt(text.trim());
    if (decimal) return Number(text);
    throw Error("Not a number: " + text);
  }
  if (integer && text.trim().length < 19) return BigInt(text.trim());
  if (decimal && !integer) return Number(text);
  return text;
}

/** Binds named parameters and attaches the read-only classification. */
export function prepareStatements(
  plan: RunPlan,
  values: Record<string, ParameterValue>,
): PreparedStatement[] {
  const cells = Object.fromEntries(
    Object.entries(values).map(([name, value]) => [name, coerceParameter(value)]),
  );
  return plan.ranges.map((range, i) => ({
    text: range.text,
    from: range.from,
    statement: parameterNames(range.text).length
      ? bindParameters(range.text, cells)
      : { sql: range.text, parameters: [] },
    readOnly: plan.readOnly[i],
  }));
}
