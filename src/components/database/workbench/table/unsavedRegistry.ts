// Which tabs hold work that is not written to the database yet (pending
// grid edits of a table tab or of query result grids, designer drafts). The
// workbench shell asks before closing such a tab or its session. A tab can
// have several sources; it is unsaved while any source is.
import { useSyncExternalStore } from "react";

/** `result:<key>`: pending row edits in one result grid of a query tab. */
export type UnsavedSource = "data" | "design" | `result:${string}`;

const sources = new Map<string, ReadonlySet<UnsavedSource>>();
const listeners = new Set<() => void>();
let version = 0;

function emit() {
  version += 1;
  for (const listener of listeners) listener();
}

/** Whether the tab holds unsaved work, from `source` only when given. */
export function hasUnsavedChanges(tabId: string, source?: UnsavedSource): boolean {
  const current = sources.get(tabId);
  if (!current) return false;
  return source === undefined ? current.size > 0 : current.has(source);
}

/** Whether any result grid of the (query) tab holds pending row edits. */
export function hasUnsavedResults(tabId: string): boolean {
  return [...(sources.get(tabId) ?? [])].some((source) => source.startsWith("result:"));
}

/** Marks (or clears) unsaved work of one source in a tab. */
export function setUnsaved(tabId: string, unsaved: boolean, source: UnsavedSource = "data"): void {
  const current = sources.get(tabId) ?? new Set<UnsavedSource>();
  if (current.has(source) === unsaved) return;
  const next = new Set(current);
  if (unsaved) next.add(source);
  else next.delete(source);
  if (next.size) sources.set(tabId, next);
  else sources.delete(tabId);
  emit();
}

/** Forgets every source of a tab, e.g. after the user chose to discard on close. */
export function clearUnsaved(tabId: string): void {
  if (sources.delete(tabId)) emit();
}

export function anyUnsaved(tabIds: readonly string[]): boolean {
  return tabIds.some((tabId) => hasUnsavedChanges(tabId));
}

export function subscribeUnsaved(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Re-renders when any tab's unsaved state changes. */
export function useUnsaved(tabId: string, source?: UnsavedSource): boolean {
  useSyncExternalStore(subscribeUnsaved, () => version);
  return hasUnsavedChanges(tabId, source);
}
