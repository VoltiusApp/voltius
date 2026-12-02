// Opening, cycling and closing workbench tabs. Shared by the tab strip,
// explorer, command palette and keyboard shortcuts so every entry point names
// and dedupes tabs the same way.
import i18n from "@/i18n";
import type { ObjectKind, ObjectRef } from "@/lib/database/types";
import {
  findSession,
  nextQueryTitle,
  useDatabaseWorkbench,
  type TableView,
  type ToolKind,
  type WorkbenchSession,
} from "@/stores/databaseWorkbenchStore";
import { requestCloseTabs } from "./closeGuard";
import { cycleTabId, objectTitle } from "./tabModel";

const DATA_KINDS: ReadonlySet<ObjectKind> = new Set(["table", "view", "materialized-view"]);

/** Objects with rows open on their data; routines, triggers and sequences on their DDL. */
export function defaultView(kind: ObjectKind): TableView {
  return DATA_KINDS.has(kind) ? "data" : "ddl";
}

export function hasData(kind: ObjectKind): boolean {
  return DATA_KINDS.has(kind);
}

export function openObjectTab(
  sessionId: string,
  ref: ObjectRef,
  options: { view?: TableView; defaultSchema?: string; background?: boolean } = {},
): string {
  return useDatabaseWorkbench.getState().openTab(
    sessionId,
    {
      kind: "table",
      title: objectTitle(ref, options.defaultSchema),
      object: { schema: ref.schema, name: ref.name, kind: ref.kind },
      view: options.view ?? defaultView(ref.kind),
    },
    { background: options.background },
  );
}

/** Table designer for a new table in `schema` (TableTabView treats an empty name as new). */
export function openNewTableTab(sessionId: string, schema: string): string {
  return useDatabaseWorkbench.getState().openTab(sessionId, {
    kind: "table",
    title: i18n.t("database.workbench.tabs.newTable"),
    object: { schema, name: "", kind: "table" },
    view: "design",
  });
}

export function openQueryTab(sessionId: string, sql = "", title?: string): string {
  const session = findSession(sessionId);
  if (!session) return "";
  return useDatabaseWorkbench.getState().openTab(sessionId, {
    kind: "query",
    title: title ?? nextQueryTitle(session),
    sql,
    dirty: false,
  });
}

/** Opens a saved query, focusing the tab that already edits it. */
export function openSavedQueryTab(
  sessionId: string,
  saved: { id: string; name: string; sql: string },
): string {
  const session = findSession(sessionId);
  if (!session) return "";
  const store = useDatabaseWorkbench.getState();
  const existing = session.tabs.find((t) => t.kind === "query" && t.savedQueryId === saved.id);
  if (existing) {
    store.setActiveTab(sessionId, existing.id);
    return existing.id;
  }
  return store.openTab(sessionId, {
    kind: "query",
    title: saved.name,
    sql: saved.sql,
    savedQueryId: saved.id,
    dirty: false,
  });
}

export function toolTitle(tool: ToolKind, detail?: string): string {
  const name = i18n.t("database.workbench.tools." + tool);
  return detail ? i18n.t("database.workbench.tools.titleWith", { tool: name, detail }) : name;
}

/** Opens a tool tab; an open tab of the same tool with the same parameters is focused instead. */
export function openToolTab(
  sessionId: string,
  tool: ToolKind,
  params?: Record<string, unknown>,
  detail?: string,
): string {
  const session = findSession(sessionId);
  if (!session) return "";
  const store = useDatabaseWorkbench.getState();
  const wanted = JSON.stringify(params ?? null);
  const existing = session.tabs.find(
    (t) => t.kind === "tool" && t.tool === tool && JSON.stringify(t.params ?? null) === wanted,
  );
  if (existing) {
    store.setActiveTab(sessionId, existing.id);
    return existing.id;
  }
  return store.openTab(sessionId, { kind: "tool", tool, params, title: toolTitle(tool, detail) });
}

export function duplicateQueryTab(sessionId: string, tabId: string): string {
  const tab = findSession(sessionId)?.tabs.find((t) => t.id === tabId);
  if (!tab || tab.kind !== "query") return "";
  return openQueryTab(sessionId, tab.sql);
}

export function cycleTab(sessionId: string, delta: number): void {
  const session = findSession(sessionId);
  if (!session) return;
  const next = cycleTabId(session.tabs, session.activeTabId, delta);
  if (next) useDatabaseWorkbench.getState().setActiveTab(sessionId, next);
}

export function closeActiveTab(sessionId: string): void {
  const session = findSession(sessionId);
  if (session?.activeTabId) requestCloseTabs(sessionId, [session.activeTabId]);
}

/** Merges `patch` into the session's explorer state (width, collapsed, selected schema). */
export function setExplorer(
  sessionId: string,
  patch: Partial<WorkbenchSession["explorer"]>,
): void {
  const session = findSession(sessionId);
  if (!session) return;
  useDatabaseWorkbench
    .getState()
    .patchSession(sessionId, { explorer: { ...session.explorer, ...patch } });
}

export function toggleExplorer(sessionId: string): void {
  const session = findSession(sessionId);
  if (session) setExplorer(sessionId, { collapsed: !session.explorer.collapsed });
}
