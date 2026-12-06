import { useEffect, useMemo, useState, type MutableRefObject, type ReactNode } from "react";
import CodeMirror from "@uiw/react-codemirror";
import { Prec } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { MariaSQL, MSSQL, MySQL, PostgreSQL, SQLite, sql, type SQLDialect } from "@codemirror/lang-sql";
import { useCmTheme } from "@/components/filetransfer/editor/useCmTheme";
import type { TFunction } from "i18next";
import { activeSchema, activeTab, useDatabaseStore, useDbSession, type DbQueryTab } from "@/stores/databaseStore";
import { defaultSchemaOf, sqlNamespace } from "@/lib/database/sql";
import { registerSqlEditor } from "@/lib/database/sqlEditors";
import { primaryOnly } from "@/utils/primaryModifier";
import type { DatabaseEngine } from "@/types";

const DIALECTS: Record<DatabaseEngine, SQLDialect> = {
  postgres: PostgreSQL,
  mysql: MySQL,
  mariadb: MariaSQL,
  mssql: MSSQL,
  sqlite: SQLite,
};

const sizeTheme = (fontSize?: string) => (fontSize ? [EditorView.theme({ "&": { fontSize } })] : []);

/** Why Format has nothing to work on, or null. */
export const formatBlock = (t: TFunction, tab: DbQueryTab): string | null =>
  tab.text.trim() ? null : t("database.workspace.toolbar.nothingToFormat");

/** Runs, or explains, the statement at the cursor or the selection. */
export function runEditorSelection(sessionId: string, view: EditorView | null, action: "run" | "explain" = "run") {
  const store = useDatabaseStore.getState();
  const range = view?.state.selection.main;
  const session = store.sessions[sessionId];
  const end = session ? activeTab(session).text.length : 0;
  const atCursor = action === "explain" ? store.explainAtCursor : store.runAtCursor;
  void atCursor(sessionId, range?.from ?? end, range?.to ?? end);
}

interface SqlEditorProps {
  sessionId: string;
  viewRef?: MutableRefObject<EditorView | null>;
  fontSize?: string;
  wrap?: boolean;
  className?: string;
  children?: ReactNode;
}

export function SqlEditor({ sessionId, viewRef, fontSize, wrap = false, className = "relative flex-1 min-h-0", children }: SqlEditorProps) {
  const session = useDbSession(sessionId);
  const tab = session && activeTab(session);
  const setText = useDatabaseStore((s) => s.setText);
  const placePendingDraft = useDatabaseStore((s) => s.placePendingDraft);
  const themeExt = useCmTheme();
  const engine = session?.engine ?? "postgres";
  const schema = (session && activeSchema(session).tree) ?? null;
  // The view carries the tab it was made for: on a tab switch the old view outlives one render.
  const [editor, setEditor] = useState<{ view: EditorView; tabId: string } | null>(null);
  useEffect(() => {
    if (!editor) return undefined;
    const unregister = registerSqlEditor(editor.tabId, editor.view);
    placePendingDraft(sessionId, editor.tabId);
    return unregister;
  }, [sessionId, editor, placePendingDraft]);

  const language = useMemo(
    () => sql({ dialect: DIALECTS[engine], schema: sqlNamespace(schema), defaultSchema: defaultSchemaOf(engine, schema), upperCaseKeywords: true }),
    [engine, schema],
  );
  const runKeys = useMemo(
    () => Prec.highest(EditorView.domEventHandlers({
      keydown(e, view) {
        if (e.key !== "Enter" || e.altKey || !primaryOnly(e)) return false;
        e.preventDefault();
        if (e.shiftKey) void useDatabaseStore.getState().runAll(sessionId);
        else runEditorSelection(sessionId, view);
        return true;
      },
    })),
    [sessionId],
  );
  const extensions = useMemo(
    () => [
      ...themeExt, language, runKeys,
      ...sizeTheme(fontSize),
      ...(wrap ? [EditorView.lineWrapping] : []),
    ],
    [themeExt, language, runKeys, fontSize, wrap],
  );

  return (
    <div className={className}>
      <CodeMirror
        key={tab?.id}
        className="absolute inset-0"
        value={tab?.text ?? ""}
        extensions={extensions}
        onChange={(text) => setText(sessionId, text, tab?.id)}
        onCreateEditor={(created) => {
          if (viewRef) viewRef.current = created;
          if (tab) setEditor({ view: created, tabId: tab.id });
        }}
        height="100%"
        theme="none"
      />
      {children}
    </div>
  );
}

export function SqlPreview({ engine, text, fontSize, maxHeight }: { engine: DatabaseEngine; text: string; fontSize?: string; maxHeight?: string }) {
  const themeExt = useCmTheme();
  const extensions = useMemo(
    () => [...themeExt, sql({ dialect: DIALECTS[engine], upperCaseKeywords: true }), EditorView.lineWrapping, ...sizeTheme(fontSize)],
    [themeExt, engine, fontSize],
  );
  const fit = maxHeight !== undefined;
  return (
    <div className={fit ? "relative" : "relative flex-1 min-h-0"}>
      <CodeMirror
        className={fit ? undefined : "absolute inset-0"}
        value={text}
        extensions={extensions}
        editable={false}
        readOnly
        height={fit ? undefined : "100%"}
        maxHeight={maxHeight}
        theme="none"
        basicSetup={{ highlightActiveLine: false, highlightActiveLineGutter: false }}
      />
    </div>
  );
}
