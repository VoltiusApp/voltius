// Sources of the command palette: open tabs, recent objects, catalog search
// (debounced, server side), saved queries of the vault scope and actions.
import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import { searchCatalog } from "@/lib/database/metadata";
import { contextFor } from "@/lib/database/sessionQueue";
import type { CatalogHit } from "@/lib/database/types";
import { invalidateCatalog } from "@/stores/databaseCatalogStore";
import { useDatabaseWorkbench, type WorkbenchSession } from "@/stores/databaseWorkbenchStore";
import { notifyError } from "@/utils/notifyError";
import { loadSavedQueries, type SavedQuery } from "./query/savedQueries";
import { requestCloseSession } from "./closeGuard";
import { refFromKey } from "./explorer/treeModel";
import { OBJECT_KIND_ICON, QUERY_ICON, TOOL_ICON, tabIcon } from "./icons";
import type { PaletteItem } from "./paletteModel";
import { commitTransaction, rollbackTransaction } from "./sessionActions";
import type { SessionHost } from "./sessionHost";
import { shortcutLabel } from "./shortcuts";
import {
  closeActiveTab,
  openObjectTab,
  openQueryTab,
  openSavedQueryTab,
  openToolTab,
  toggleExplorer,
} from "./tabActions";

export const SEARCH_DEBOUNCE_MS = 200;
const SEARCH_MIN_CHARS = 2;
const SEARCH_LIMIT = 50;

const NO_HITS: CatalogHit[] = [];

interface Search {
  term: string;
  hits: CatalogHit[];
  loading: boolean;
  error?: string;
}

function useCatalogSearch(session: WorkbenchSession, query: string): Search {
  const term = query.trim();
  const [search, setSearch] = useState<Search>({ term: "", hits: NO_HITS, loading: false });
  const { id, engine, database } = session;
  useEffect(() => {
    if (term.length < SEARCH_MIN_CHARS) return;
    let stale = false;
    const timer = setTimeout(() => {
      setSearch((prev) => ({ ...prev, term, loading: true, error: undefined }));
      searchCatalog(contextFor({ id, engine, database }), term, SEARCH_LIMIT).then(
        (hits) => {
          if (!stale) setSearch({ term, hits, loading: false });
        },
        (error: unknown) => {
          if (!stale) setSearch({ term, hits: NO_HITS, loading: false, error: String(error) });
        },
      );
    }, SEARCH_DEBOUNCE_MS);
    return () => {
      stale = true;
      clearTimeout(timer);
    };
  }, [term, id, engine, database]);
  if (term.length < SEARCH_MIN_CHARS) return { term, hits: NO_HITS, loading: false };
  // Until the debounced search for this term answers, show no stale hits.
  return search.term === term ? search : { term, hits: NO_HITS, loading: true };
}

function useSavedQueries(session: WorkbenchSession): SavedQuery[] {
  const scope = session.saved?.scope;
  const [list, setList] = useState<SavedQuery[]>([]);
  useEffect(() => {
    if (!scope) return;
    let stale = false;
    loadSavedQueries(scope).then(
      (queries) => {
        if (!stale) setList(queries);
      },
      (error: unknown) => {
        if (!stale) notifyError(error);
      },
    );
    return () => {
      stale = true;
    };
  }, [scope]);
  return scope ? list : [];
}

function objectItems(session: WorkbenchSession, hits: CatalogHit[], t: TFunction): PaletteItem[] {
  return hits.map(({ object, column }) => ({
    id: "object:" + JSON.stringify([object.schema, object.name, object.kind, column ?? ""]),
    group: "objects",
    label: column ? object.name + "." + column : object.name,
    detail: object.schema + " · " + t("database.shared.objectKind." + object.kind),
    icon: column ? "lucide:rectangle-horizontal" : OBJECT_KIND_ICON[object.kind],
    prefiltered: true,
    run: () => openObjectTab(session.id, object, { view: column ? "structure" : undefined }),
  }));
}

function actionItems(session: WorkbenchSession, host: SessionHost, extra: { showShortcuts: () => void }, t: TFunction): PaletteItem[] {
  const action = (id: string, icon: string, run: () => void, shortcut?: string, keywords?: string[]): PaletteItem => ({
    id: "action:" + id, group: "actions", label: t("database.workbench.palette.actions." + id), icon, run, shortcut, keywords,
  });
  const tool = (kind: "server-monitor" | "users" | "schema-diff" | "data-diff" | "restore") =>
    action(kind, TOOL_ICON[kind], () => openToolTab(session.id, kind), undefined, ["tool"]);
  const schema = session.explorer.schema;
  const items = [
    action("newQuery", QUERY_ICON, () => openQueryTab(session.id), shortcutLabel("new-query"), ["sql", "editor"]),
    action("closeTab", "lucide:x", () => closeActiveTab(session.id), shortcutLabel("close-tab")),
    action("toggleExplorer", "lucide:panel-left", () => toggleExplorer(session.id), shortcutLabel("toggle-explorer")),
    action("shortcuts", "lucide:keyboard", extra.showShortcuts, shortcutLabel("shortcuts"), ["keys", "help"]),
    action("refresh", "lucide:refresh-cw", () => invalidateCatalog(session.id), undefined, ["reload", "catalog"]),
  ];
  if (session.engine !== "sqlite") items.push(tool("server-monitor"), tool("users"));
  if (schema)
    items.push(action("erDiagram", TOOL_ICON["er-diagram"], () => openToolTab(session.id, "er-diagram", { schema }, schema)));
  items.push(tool("schema-diff"), tool("data-diff"));
  if (session.writable) items.push(tool("restore"));
  if (session.transaction.open)
    items.push(
      action("commit", "lucide:check", () => void commitTransaction(session).catch(notifyError)),
      action("rollback", "lucide:undo-2", () => void rollbackTransaction(session).catch(notifyError)),
    );
  items.push(
    action("library", "lucide:library", () => useDatabaseWorkbench.getState().setActiveSession(""), undefined, ["connections", "open"]),
    action("disconnect", "lucide:unplug", () => requestCloseSession(session.id, host), undefined, ["close"]),
  );
  return items;
}

export function usePaletteItems(
  session: WorkbenchSession,
  query: string,
  host: SessionHost,
  extra: { showShortcuts: () => void },
): { items: PaletteItem[]; searching: boolean; searchError?: string } {
  const { t } = useTranslation();
  const search = useCatalogSearch(session, query);
  const saved = useSavedQueries(session);
  const items = useMemo(() => {
    const tabs: PaletteItem[] = session.tabs.map((tab) => ({
      id: "tab:" + tab.id, group: "tabs", label: tab.title, icon: tabIcon(tab),
      detail: tab.kind === "table" ? tab.object.schema : undefined,
      run: () => useDatabaseWorkbench.getState().setActiveTab(session.id, tab.id),
    }));
    const recent: PaletteItem[] = query.trim().length < SEARCH_MIN_CHARS
      ? session.recent.flatMap((key) => {
          const ref = refFromKey(key);
          return ref ? [{
            id: "recent:" + key, group: "recent" as const, label: ref.name, icon: OBJECT_KIND_ICON[ref.kind],
            detail: ref.schema, run: () => openObjectTab(session.id, ref),
          }] : [];
        })
      : [];
    const savedItems: PaletteItem[] = saved.map((q) => ({
      id: "saved:" + q.id, group: "saved", label: q.name, icon: "lucide:bookmark",
      detail: q.folder, keywords: [q.sql.slice(0, 200)],
      run: () => openSavedQueryTab(session.id, q),
    }));
    return [...tabs, ...recent, ...objectItems(session, search.hits, t), ...savedItems, ...actionItems(session, host, extra, t)];
  }, [session, query, search.hits, saved, host, extra, t]);
  return { items, searching: search.loading, searchError: search.error };
}
