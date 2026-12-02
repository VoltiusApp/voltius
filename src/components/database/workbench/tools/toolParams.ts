// Parsing of ToolTab.params. Params come from explorer menus, the command
// palette and the MCP surface, so every field is validated before use.
import { objectKinds, type ObjectKind, type ObjectRef } from "@/lib/database/types";
import type { ToolTab, WorkbenchSession } from "@/stores/databaseWorkbenchStore";

/** Props every tool component receives from ToolTabView. */
export interface ToolProps {
  session: WorkbenchSession;
  tab: ToolTab;
  /** The tool's tab is the visible one (pause polling otherwise). */
  active: boolean;
}

function isKind(value: unknown): value is ObjectKind {
  return typeof value === "string" && (objectKinds as readonly string[]).includes(value);
}

export function toObjectRef(value: unknown): ObjectRef | null {
  if (!value || typeof value !== "object") return null;
  const { schema, name, kind } = value as Record<string, unknown>;
  if (typeof schema !== "string" || typeof name !== "string" || !name) return null;
  return { schema, name, kind: isKind(kind) ? kind : "table" };
}

/** `params.object` as an ObjectRef, or null when missing or malformed. */
export function paramObject(params: ToolTab["params"]): ObjectRef | null {
  return toObjectRef(params?.object);
}

/** `params.objects` (plus `params.object`) as a de-duplicated list. */
export function paramObjects(params: ToolTab["params"]): ObjectRef[] {
  const list = Array.isArray(params?.objects) ? params.objects : [];
  const single = paramObject(params);
  const refs = [...list.map(toObjectRef), single].filter((r): r is ObjectRef => r !== null);
  const seen = new Set<string>();
  return refs.filter((ref) => {
    const key = JSON.stringify([ref.schema, ref.name, ref.kind]);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/** `params.schema`, falling back to the schema of `params.object`. */
export function paramSchema(params: ToolTab["params"]): string | null {
  if (typeof params?.schema === "string") return params.schema;
  return paramObject(params)?.schema ?? null;
}
