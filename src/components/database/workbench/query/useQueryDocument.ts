// Text of a query tab and what it is saved as (file or saved query): keeps
// `tab.sql`, the title and the dirty flag in the workbench store (debounced),
// and implements open/save/save-as-saved-query.
import { useEffect, useRef, useState } from "react";
import { useDatabaseWorkbench, type QueryTab, type WorkbenchSession } from "@/stores/databaseWorkbenchStore";
import { newSavedQueryId, savedQueryList, upsertSavedQuery, type SavedQuery } from "./savedQueries";
import { openSqlFile, saveSqlFileAs, writeSqlFile, type SqlFile } from "./queryFiles";
import { titleFromSql } from "./queryTitle";

const SYNC_DELAY_MS = 400;

export interface SaveQueryFields {
  name: string;
  folder: string;
  thisConnectionOnly: boolean;
}

export function useQueryDocument(session: WorkbenchSession, tab: QueryTab) {
  const updateTab = useDatabaseWorkbench((s) => s.updateTab);
  const scope = session.saved?.scope ?? null;
  const [sql, setSql] = useState(tab.sql);
  const [file, setFile] = useState<(SqlFile & { baseline: string }) | null>(null);
  const saved = savedQueryList.useList(scope);
  const savedQuery = tab.savedQueryId ? saved.items.find((q) => q.id === tab.savedQueryId) : undefined;
  const fallbackTitle = useRef(tab.title);

  const baseline = file ? file.baseline : savedQuery ? savedQuery.sql : null;
  const dirty = baseline !== null && sql !== baseline;
  const title = file?.name ?? savedQuery?.name ?? titleFromSql(sql) ?? fallbackTitle.current;

  // Text written by someone else (e.g. "open in query tab") replaces ours.
  const written = useRef(tab.sql);
  useEffect(() => {
    if (tab.sql !== written.current) {
      written.current = tab.sql;
      setSql(tab.sql);
    }
  }, [tab.sql]);

  const sync = useRef(() => {});
  sync.current = () => {
    const current = useDatabaseWorkbench
      .getState()
      .sessions.find((s) => s.id === session.id)
      ?.tabs.find((t) => t.id === tab.id);
    if (!current || current.kind !== "query") return;
    if (current.sql === sql && current.title === title && current.dirty === dirty) return;
    written.current = sql;
    updateTab(session.id, tab.id, { sql, title, dirty });
  };
  useEffect(() => {
    const timer = setTimeout(() => sync.current(), SYNC_DELAY_MS);
    return () => clearTimeout(timer);
  }, [sql, title, dirty]);
  // Flush when the view unmounts (tab closed or evicted from the mounted set).
  useEffect(() => () => sync.current(), []);

  async function open(): Promise<string | null> {
    const opened = await openSqlFile();
    if (!opened) return null;
    setFile({ path: opened.path, name: opened.name, baseline: opened.content });
    setSql(opened.content);
    if (tab.savedQueryId) updateTab(session.id, tab.id, { savedQueryId: undefined });
    return opened.content;
  }

  /** Ctrl+S: the open file, else the saved query, else "save as" a new file. */
  async function save(): Promise<{ kind: "file" | "query"; name: string } | null> {
    if (file) {
      await writeSqlFile(file.path, sql);
      setFile({ ...file, baseline: sql });
      return { kind: "file", name: file.name };
    }
    if (savedQuery) {
      await savedQueryList.update(scope, (items) =>
        upsertSavedQuery(items, { ...savedQuery, sql, updatedAt: Date.now() }),
      );
      return { kind: "query", name: savedQuery.name };
    }
    const created = await saveSqlFileAs(sql, "query.sql");
    if (!created) return null;
    setFile({ ...created, baseline: sql });
    return { kind: "file", name: created.name };
  }

  /** Saves the text as a saved query (updates the one this tab edits). */
  async function saveAsQuery(fields: SaveQueryFields): Promise<SavedQuery> {
    const entry: SavedQuery = {
      id: savedQuery?.id ?? newSavedQueryId(),
      name: fields.name,
      sql,
      folder: fields.folder || undefined,
      profileId: fields.thisConnectionOnly ? session.saved?.id : undefined,
      updatedAt: Date.now(),
    };
    await savedQueryList.update(scope, (items) => upsertSavedQuery(items, entry));
    setFile(null);
    updateTab(session.id, tab.id, { savedQueryId: entry.id });
    return entry;
  }

  return { sql, setSql, title, dirty, file, savedQuery, scope, open, save, saveAsQuery };
}

export type QueryDocument = ReturnType<typeof useQueryDocument>;
