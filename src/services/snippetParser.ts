import { isoDate, isoTime } from "@/utils/isoDate";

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
  clipboard?: string;
}

// ─── Constants ────────────────────────────────────────────────────────────────

const DYNAMIC_VARS = new Set([
  "connection.host",
  "connection.username",
  "connection.name",
  "connection.sudo_password",
  "date",
  "datetime",
  "timestamp",
  "clipboard",
]);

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

    if (DYNAMIC_VARS.has(name)) {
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

export type TargetContext = Omit<DynamicContext, "clipboard">;

/** The dynamic variables that differ from one target to the next. */
export function targetValues(ctx: TargetContext): Record<string, string> {
  return {
    "connection.host": ctx.connectionHost,
    "connection.username": ctx.connectionUsername,
    "connection.name": ctx.connectionName,
  };
}

function sharedDynamicVar(name: string, clipboard: string): string {
  switch (name) {
    case "date": return isoDate(new Date());
    case "datetime": {
      const d = new Date();
      return `${isoDate(d)} ${isoTime(d)}`;
    }
    case "timestamp": return String(Math.floor(Date.now() / 1000));
    case "clipboard": return clipboard;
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
  return { ...buildSharedValues(vars, ctx.clipboard), ...pick(targetValues(ctx), vars) };
}

/** Dynamic values that are the same for every target: date, time and clipboard.
 *  `{{connection.*}}` stays in the template for the per-target pass. */
export function buildSharedValues(vars: ParsedVariable[], clipboard = ""): Record<string, string> {
  const values: Record<string, string> = {};
  for (const v of vars) {
    if (v.dynamic && !v.name.startsWith("connection.")) values[v.name] = sharedDynamicVar(v.name, clipboard);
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
