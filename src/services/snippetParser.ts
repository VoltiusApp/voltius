import { isoDate, isoTime } from "@/utils/isoDate";
import { builtInScope, isRequiredBuiltIn } from "@/services/snippetVariables";

// ─── Types ───────────────────────────────────────────────────────────────────

export type VarType = "text" | "number" | "password" | "boolean" | "choice";

export interface ParsedVariable {
  name: string;
  type: VarType;
  default?: string;
  label?: string;
  choices?: string[];
  dynamic: boolean;
}

export interface DynamicContext {
  connectionHost: string;
  connectionUsername: string;
  connectionName: string;
  connectionPort?: number;
  connectionOs?: string;
  terminalCwd?: string;
  clipboard?: string;
  selection?: string;
}

// ─── Constants ────────────────────────────────────────────────────────────────

const isDynamic = (name: string) => builtInScope(name) !== undefined;

const VALID_TYPES = new Set<VarType>(["text", "number", "password", "boolean", "choice"]);

// ─── Parse ───────────────────────────────────────────────────────────────────

/**
 * Parse all {{variable}} occurrences from a template.
 * Syntax: {{name}} or {{name:type}} or {{name:type:default}} or {{name:type:default|label}}
 * Dynamic variables (connection.host, date, etc.) are flagged but not prompted.
 * Duplicates are deduplicated by name.
 */
export function parseVariables(template: string): ParsedVariable[] {
  const regex = /\{\{([^}]+)\}\}/g;
  const seen = new Set<string>();
  const vars: ParsedVariable[] = [];

  for (const match of template.matchAll(regex)) {
    // Split label from the rest via |
    const [core, label] = match[1].split("|", 2);
    // Split core into at most 3 parts: name, type, default
    const parts = core.split(":", 3);
    const name = parts[0].trim();

    if (!name || seen.has(name)) continue;
    seen.add(name);

    if (isDynamic(name)) {
      vars.push({ name, type: "text", dynamic: true });
      continue;
    }

    const rawType = parts[1]?.trim() ?? "";
    const type: VarType = VALID_TYPES.has(rawType as VarType) ? (rawType as VarType) : "text";
    const rawDefault = parts[2]?.trim();
    const labelStr = label?.trim() || undefined;

    // For choice: rawDefault holds the comma-separated options list
    const choices =
      type === "choice"
        ? rawDefault?.split(",").map((c) => c.trim()).filter(Boolean)
        : undefined;

    // Default value: for choice = first choice, for others = rawDefault
    const defaultVal = type === "choice" ? choices?.[0] : rawDefault;

    vars.push({
      name,
      type,
      default: defaultVal,
      label: labelStr,
      choices,
      dynamic: false,
    });
  }

  return vars;
}

/** Built-in variables the template uses that have no value here (no reported directory, no selection, ...). */
export function unknownValues(template: string, values: Record<string, string>): string[] {
  return parseVariables(template).filter((v) => isRequiredBuiltIn(v.name) && !values[v.name]).map((v) => v.name);
}

export type VariableDraft = Pick<ParsedVariable, "name" | "type" | "default" | "label" | "choices">;

const clean = (v: string, banned: RegExp) => v.replace(banned, "").trim();

/** The inverse of `parseVariables` for one prompt variable. Separators the parser splits on are dropped. */
export function formatVariable(v: VariableDraft): string {
  const name = clean(v.name, /[{}:|\s]/g);
  const label = v.label ? clean(v.label, /[{}|]/g) : "";
  const value = v.type === "choice"
    ? (v.choices ?? []).map((c) => clean(c, /[{}:|,]/g)).filter(Boolean).join(",")
    : clean(v.default ?? "", /[{}:|]/g);
  const core = v.type === "text" && !value ? name : `${name}:${v.type}${value ? `:${value}` : ""}`;
  return `{{${core}${label ? `|${label}` : ""}}}`;
}

/** Rewrites every occurrence of the variable `name`, whatever type or default each one spelled out. */
export function replaceVariable(template: string, name: string, token: string): string {
  return template.replace(/\{\{([^}]+)\}\}/g, (m, inner: string) => (inner.split("|")[0].split(":")[0].trim() === name ? token : m));
}

/**
 * Returns true if the variable requires explicit user input: no resolvable
 * default, a password (never auto-injected), or a choice — whose first option
 * is a pre-selection to confirm, not an answer (#195).
 */
export function needsUserInput(v: ParsedVariable): boolean {
  if (v.dynamic) return false;
  if (v.type === "password" || v.type === "choice") return true;
  return v.default === undefined;
}

// ─── Resolve dynamic ─────────────────────────────────────────────────────────

export type TargetContext = Omit<DynamicContext, "clipboard" | "selection">;

/** The dynamic variables that differ from one target to the next. */
export function targetValues(ctx: TargetContext): Record<string, string> {
  return {
    "connection.host": ctx.connectionHost,
    "connection.username": ctx.connectionUsername,
    "connection.name": ctx.connectionName,
    "connection.port": ctx.connectionPort === undefined ? "" : String(ctx.connectionPort),
    "connection.os": ctx.connectionOs ?? "",
    "terminal.cwd": ctx.terminalCwd ?? "",
  };
}

export type SharedInputs = Pick<DynamicContext, "clipboard" | "selection">;

function sharedDynamicVar(name: string, inputs: SharedInputs): string {
  switch (name) {
    case "date": return isoDate(new Date());
    case "datetime": {
      const d = new Date();
      return `${isoDate(d)} ${isoTime(d)}`;
    }
    case "time": return isoTime(new Date());
    case "timestamp": return String(Math.floor(Date.now() / 1000));
    case "uuid": return crypto.randomUUID();
    case "clipboard": return inputs.clipboard ?? "";
    case "terminal.selection": return inputs.selection ?? "";
    default: return `{{${name}}}`;
  }
}

// ─── Resolve template ─────────────────────────────────────────────────────────

/**
 * Replace all {{variable}} occurrences in a template with resolved values.
 * `values` maps variable name → resolved string.
 * Unresolved variables are left as-is.
 */
export function resolveTemplate(
  template: string,
  values: Record<string, string>,
): string {
  return template.replace(/\{\{([^}]+)\}\}/g, (match, raw) => {
    const name = raw.split("|")[0].split(":")[0].trim();
    return name in values ? values[name] : match;
  });
}

/**
 * Build a values map for dynamic variables using the active session context.
 */
export function buildDynamicValues(
  vars: ParsedVariable[],
  ctx: DynamicContext,
): Record<string, string> {
  return { ...buildSharedValues(vars, ctx), ...pick(targetValues(ctx), vars) };
}

/** Dynamic values that are the same for every target: time, clipboard, selection.
 *  Per-target variables stay in the template for the send-time pass. */
export function buildSharedValues(vars: ParsedVariable[], inputs: SharedInputs = {}): Record<string, string> {
  const values: Record<string, string> = {};
  for (const v of vars) {
    if (builtInScope(v.name) === "shared") values[v.name] = sharedDynamicVar(v.name, inputs);
  }
  return values;
}

function pick(values: Record<string, string>, vars: ParsedVariable[]): Record<string, string> {
  return Object.fromEntries(vars.filter((v) => v.name in values).map((v) => [v.name, values[v.name]]));
}

/**
 * Build initial values for user variables using their defaults.
 * Variables with no default are excluded (modal will prompt for them).
 */
export function buildDefaultValues(vars: ParsedVariable[]): Record<string, string> {
  const values: Record<string, string> = {};
  for (const v of vars) {
    if (!v.dynamic && v.default !== undefined && v.type !== "password") {
      values[v.name] = v.default;
    }
  }
  return values;
}
