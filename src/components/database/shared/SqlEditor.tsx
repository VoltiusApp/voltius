import { useMemo, type MutableRefObject, type ReactNode } from "react";
import CodeMirror from "@uiw/react-codemirror";
import { Prec } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { MariaSQL, MSSQL, MySQL, PostgreSQL, SQLite, sql, type SQLDialect } from "@codemirror/lang-sql";
import { useCmTheme } from "@/components/filetransfer/editor/useCmTheme";
import { useDatabaseStore, useDbSession } from "@/stores/databaseStore";
import { defaultSchemaOf, sqlNamespace } from "@/lib/database/sql";
import { primaryOnly } from "@/utils/primaryModifier";
import type { DatabaseEngine } from "@/types";

const DIALECTS: Record<DatabaseEngine, SQLDialect> = {
  postgres: PostgreSQL,
  mysql: MySQL,
  mariadb: MariaSQL,
  mssql: MSSQL,
  sqlite: SQLite,
};

/** Runs the selection as a script, else the statement under the cursor. */
export function runEditorSelection(sessionId: string, view: EditorView | null) {
  const store = useDatabaseStore.getState();
  const range = view?.state.selection.main;
  const end = store.sessions[sessionId]?.text.length ?? 0;
  void store.runAtCursor(sessionId, range?.from ?? end, range?.to ?? end);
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
  const setText = useDatabaseStore((s) => s.setText);
  const themeExt = useCmTheme();
  const engine = session?.engine ?? "postgres";
  const schema = session?.schema ?? null;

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
      ...(fontSize ? [EditorView.theme({ "&": { fontSize } })] : []),
      ...(wrap ? [EditorView.lineWrapping] : []),
    ],
    [themeExt, language, runKeys, fontSize, wrap],
  );

  return (
    <div className={className}>
      <CodeMirror
        className="absolute inset-0"
        value={session?.text ?? ""}
        extensions={extensions}
        onChange={(text) => setText(sessionId, text)}
        onCreateEditor={(view) => { if (viewRef) viewRef.current = view; }}
        height="100%"
        theme="none"
      />
      {children}
    </div>
  );
}
