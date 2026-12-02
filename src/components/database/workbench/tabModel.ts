// Pure tab bookkeeping for the workbench shell: keep-alive of visited tab
// views, tab cycling, drag-reorder targets and the close guards.
import type { ObjectRef } from "@/lib/database/types";
import type {
  WorkbenchSession,
  WorkbenchTab,
} from "@/stores/databaseWorkbenchStore";

/** Tab views kept mounted (hidden) per session so editor and result state survive switching. */
export const KEEP_ALIVE_LIMIT = 8;

/**
 * Most-recently-visited tab ids with `activeId` first, restricted to open tabs
 * and capped at `limit`. Returns `list` itself when nothing changed so callers
 * can compare by identity.
 */
export function touchKeepAlive(
  list: readonly string[],
  activeId: string,
  tabIds: readonly string[],
  limit = KEEP_ALIVE_LIMIT,
): readonly string[] {
  const open = new Set(tabIds);
  const head = open.has(activeId) ? [activeId] : [];
  const next = [...head, ...list.filter((id) => id !== activeId && open.has(id))].slice(
    0,
    limit,
  );
  const same = next.length === list.length && next.every((id, i) => id === list[i]);
  return same ? list : next;
}

/** Id of the tab `delta` steps from the active one, wrapping around. */
export function cycleTabId(
  tabs: readonly Pick<WorkbenchTab, "id">[],
  activeId: string,
  delta: number,
): string | null {
  if (tabs.length < 2) return null;
  const index = Math.max(
    0,
    tabs.findIndex((t) => t.id === activeId),
  );
  return tabs[(index + delta + tabs.length) % tabs.length].id;
}

export type CloseMode = "one" | "others" | "right";

/** Tab ids a close command removes. */
export function tabsToClose(
  tabs: readonly Pick<WorkbenchTab, "id">[],
  tabId: string,
  mode: CloseMode,
): string[] {
  const index = tabs.findIndex((t) => t.id === tabId);
  if (index < 0) return [];
  if (mode === "one") return [tabId];
  if (mode === "others") return tabs.filter((t) => t.id !== tabId).map((t) => t.id);
  return tabs.slice(index + 1).map((t) => t.id);
}

/**
 * Insertion point (0..n) for a dragged tab released at `x`, given the tabs'
 * horizontal boxes in strip order.
 */
export function insertionIndex(
  boxes: readonly { left: number; width: number }[],
  x: number,
): number {
  return boxes.filter((box) => box.left + box.width / 2 < x).length;
}

/** Converts an insertion point into the `to` index of `moveTab(from, to)`. */
export function moveTarget(from: number, insertAt: number): number {
  return insertAt > from ? insertAt - 1 : insertAt;
}

export type UnsavedCheck = (tabId: string) => boolean;

/** Closing this tab would lose work: unsaved grid/designer edits or a dirty, non-empty query. */
export function tabNeedsConfirm(tab: WorkbenchTab, hasUnsaved: UnsavedCheck): boolean {
  if (hasUnsaved(tab.id)) return true;
  return tab.kind === "query" && tab.dirty && tab.sql.trim() !== "";
}

export interface SessionCloseRisk {
  /** Statements in the open transaction, or null when none is open. */
  transaction: number | null;
  /** Tabs that would lose work. */
  unsavedTabs: number;
}

export function sessionCloseRisk(
  session: Pick<WorkbenchSession, "transaction" | "tabs">,
  hasUnsaved: UnsavedCheck,
): SessionCloseRisk | null {
  const transaction = session.transaction.open ? session.transaction.statements : null;
  const unsavedTabs = session.tabs.filter((t) => tabNeedsConfirm(t, hasUnsaved)).length;
  return transaction === null && unsavedTabs === 0 ? null : { transaction, unsavedTabs };
}

/** Title of a table tab: the bare name in the default schema, "schema.name" elsewhere. */
export function objectTitle(ref: Pick<ObjectRef, "schema" | "name">, defaultSchema?: string): string {
  if (!ref.name) return ref.schema;
  return !ref.schema || ref.schema === defaultSchema ? ref.name : ref.schema + "." + ref.name;
}
