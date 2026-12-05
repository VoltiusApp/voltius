import type { DbToolKind, DbToolTab } from "@/lib/database/tools";

type ToolDisposer = (tabId: string) => Promise<void>;

const disposers = new Map<DbToolKind, ToolDisposer>();

/** Each tool's store registers itself, so the database store never imports a tool's store. */
export function registerToolDisposer(kind: DbToolKind, dispose: ToolDisposer) {
  disposers.set(kind, dispose);
}

export async function disposeTool(tab: { id: string; tool: DbToolTab | null }) {
  if (tab.tool) await disposers.get(tab.tool.kind)?.(tab.id);
}
