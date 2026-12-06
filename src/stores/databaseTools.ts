import type { DbToolKind, DbToolTab } from "@/lib/database/tools";

type ToolDisposer = (tabId: string) => Promise<void>;

const disposers = new Map<DbToolKind, ToolDisposer>();
const tabDisposers = new Set<ToolDisposer>();
const closeGuards = new Set<(tabId: string) => boolean>();

/** Each tool's store registers itself, so the database store never imports a tool's store. */
export function registerToolDisposer(kind: DbToolKind, dispose: ToolDisposer) {
  disposers.set(kind, dispose);
}

/** For state any tab may hold, whatever it shows. */
export function registerTabDisposer(dispose: ToolDisposer) {
  tabDisposers.add(dispose);
}

export function registerCloseGuard(check: (tabId: string) => boolean) {
  closeGuards.add(check);
}

export const closeGuarded = (tabId: string) => [...closeGuards].some((check) => check(tabId));

export async function disposeTool(tab: { id: string; tool: DbToolTab | null }) {
  await Promise.all([
    ...(tab.tool ? [disposers.get(tab.tool.kind)?.(tab.id)] : []),
    ...[...tabDisposers].map((dispose) => dispose(tab.id)),
  ]);
}
