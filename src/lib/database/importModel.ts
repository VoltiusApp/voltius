import type { DbColumnNode, DbImportColumn } from "@/services/database";
import type { DatabaseEngine } from "@/types";
import { typeCategory, valueProblem } from "./filters";

const sameName = (name: string) => name.trim().toLowerCase();

export const importTargets = (columns: readonly DbColumnNode[]) => columns.filter((c) => !c.generated);

export function autoMap(columns: string[], targets: DbColumnNode[], header: boolean): DbImportColumn[] {
  const writable = importTargets(targets);
  if (!header) return columns.length === writable.length ? writable.map((c, source) => ({ source, target: c.name })) : [];
  const byName = new Map(writable.map((c) => [sameName(c.name), c.name]));
  const taken = new Set<string>();
  return columns.flatMap((name, source) => {
    const target = byName.get(sameName(name));
    if (!target || taken.has(target)) return [];
    taken.add(target);
    return [{ source, target }];
  });
}

export function setTarget(mapping: DbImportColumn[], source: number, target: string | null): DbImportColumn[] {
  const rest = mapping.filter((m) => m.source !== source && m.target !== target);
  return target === null ? rest : [...rest, { source, target }].sort((a, b) => a.source - b.source);
}

const BOOLEANS = new Set(["true", "false", "t", "f", "1", "0", "yes", "no"]);
const UUID = /^\{?[0-9a-f]{8}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{12}\}?$/i;

const isJson = (text: string) => {
  try {
    JSON.parse(text);
    return true;
  } catch {
    return false;
  }
};

export function importValueProblem(engine: DatabaseEngine, type: string, value: string | null): string | null {
  if (value === null) return null;
  const text = value.trim();
  if (text === "") return null;
  switch (typeCategory(engine, type)) {
    case "boolean":
      return BOOLEANS.has(text.toLowerCase()) ? null : "database.import.problem.boolean";
    case "uuid":
      return UUID.test(text) ? null : "database.import.problem.uuid";
    case "json":
      return /xml/i.test(type) || isJson(text) ? null : "database.import.problem.json";
    default:
      return valueProblem(engine, type, text);
  }
}

export function unmappedRequired(mapping: DbImportColumn[], targets: DbColumnNode[]): string[] {
  const mapped = new Set(mapping.map((m) => m.target));
  return targets.filter((c) => !c.nullable && !c.generated && !mapped.has(c.name)).map((c) => c.name);
}

export interface ImportReadiness {
  table: boolean;
  file: boolean;
  mapped: number;
  readOnly: boolean;
  connected: boolean;
  busy: boolean;
  inspecting: boolean;
}

export function importBlocker(state: ImportReadiness): string | null {
  const reason = state.readOnly ? "readOnly"
    : !state.connected ? "disconnected"
    : state.busy ? "busy"
    : !state.table ? "noTable"
    : state.inspecting ? "inspecting"
    : !state.file ? "noFile"
    : state.mapped === 0 ? "noColumns"
    : null;
  return reason && `database.import.blocked.${reason}`;
}
