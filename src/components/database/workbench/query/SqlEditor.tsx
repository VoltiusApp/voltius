// CodeMirror SQL editor of the query tab: app theme, engine dialect, catalog
// completion with alias resolution, current-statement highlight, error marker
// and the query keymap.
import { useEffect, useMemo, useRef } from "react";
import { useTranslation } from "react-i18next";
import CodeMirror from "@uiw/react-codemirror";
import { Prec, type Extension } from "@codemirror/state";
import { EditorView, keymap, placeholder } from "@codemirror/view";
import { autocompletion, type Completion, type CompletionSource } from "@codemirror/autocomplete";
import {
  keywordCompletionSource,
  MariaSQL,
  MSSQL,
  MySQL,
  PostgreSQL,
  sql,
  SQLite,
  type SQLDialect,
} from "@codemirror/lang-sql";
import { useCmTheme } from "@/components/filetransfer/editor/useCmTheme";
import { cmPopupChrome } from "@/components/filetransfer/editor/cmTheme";
import { statementAt } from "@/lib/database/sqlText";
import type { DatabaseEngine } from "@/lib/database/types";
import { useAllColumns, useSchemas } from "@/stores/databaseCatalogStore";
import type { WorkbenchSession } from "@/stores/databaseWorkbenchStore";
import { buildCatalog, completeSql, type Catalog, type CompletionKind } from "./sqlCompletion";
import { currentStatementHighlight, sqlErrorMarker } from "./cmSqlExtensions";
import { sqlFunctions } from "./sqlFunctions";
import { QUERY_BINDINGS, shortcutLabel, type QueryAction } from "./queryShortcuts";

const DIALECTS: Record<DatabaseEngine, SQLDialect> = {
  postgresql: PostgreSQL,
  mysql: MySQL,
  mariadb: MariaSQL,
  sqlserver: MSSQL,
  sqlite: SQLite,
};

const CM_TYPE: Record<CompletionKind, string> = {
  column: "property",
  table: "class",
  schema: "namespace",
  alias: "variable",
  function: "function",
};

const CHROME = EditorView.theme({
  "&": { height: "100%", fontSize: "13px" },
  ".cm-scroller": { overflow: "auto" },
  ".cm-completionDetail": { marginLeft: "auto", paddingLeft: "1rem", fontStyle: "normal", color: "var(--t-text-dim)" },
});

/** Completion over the catalog for the statement under the cursor. */
function catalogSource(engine: DatabaseEngine, catalog: { current: Catalog }): CompletionSource {
  const functions = sqlFunctions(engine);
  return (context) => {
    const doc = context.state.doc.toString();
    let start = 0;
    let statement = doc;
    try {
      const range = statementAt(engine, doc, context.pos);
      if (range) {
        start = range.from;
        statement = doc.slice(range.from, Math.max(range.to, context.pos));
      }
    } catch {
      // Unbalanced text while typing: complete against the whole document.
    }
    const result = completeSql({
      engine,
      statement,
      offset: context.pos - start,
      catalog: catalog.current,
      functions,
      explicit: context.explicit,
    });
    if (!result) return null;
    const options: Completion[] = result.options.map((o) => ({
      label: o.label,
      type: CM_TYPE[o.kind],
      detail: o.detail,
      apply: o.apply,
      boost: o.boost,
    }));
    return { from: start + result.from, options, validFor: /^[\w$]*$/ };
  };
}

export interface SqlEditorProps {
  session: WorkbenchSession;
  value: string;
  onChange: (value: string) => void;
  onAction: (action: QueryAction) => void;
  isRunning: () => boolean;
  onView: (view: EditorView | null) => void;
}

export function SqlEditor({ session, value, onChange, onAction, isRunning, onView }: SqlEditorProps) {
  const { t } = useTranslation();
  const themeExt = useCmTheme();
  const columns = useAllColumns(session);
  const schemas = useSchemas(session);
  const catalog = useRef<Catalog>(buildCatalog({}));
  const handlers = useRef({ onAction, isRunning, onView });
  handlers.current = { onAction, isRunning, onView };
  useEffect(() => () => handlers.current.onView(null), []);

  useEffect(() => {
    const defaultSchema = schemas.data?.find((s) => s.isDefault)?.name ?? null;
    catalog.current = buildCatalog(
      columns.data ?? {},
      schemas.data?.map((s) => s.name) ?? [],
      defaultSchema,
    );
  }, [columns.data, schemas.data]);

  const engine = session.engine;
  const placeholderText = t("database.query.editor.placeholder", { shortcut: shortcutLabel("run") });
  const label = t("database.query.editor.label");

  const extensions = useMemo<Extension[]>(() => {
    const dialect = DIALECTS[engine];
    const actionKeys = QUERY_BINDINGS.filter((b) => b.action !== "comment").map((b) => ({
      key: b.cm,
      preventDefault: true,
      run: () => {
        handlers.current.onAction(b.action);
        return true;
      },
    }));
    const cancelKey = {
      key: "Escape",
      run: () => {
        if (!handlers.current.isRunning()) return false;
        handlers.current.onAction("cancel");
        return true;
      },
    };
    return [
      ...themeExt,
      cmPopupChrome,
      CHROME,
      sql({ dialect, upperCaseKeywords: true }),
      autocompletion({
        override: [keywordCompletionSource(dialect, true), catalogSource(engine, catalog)],
        activateOnTyping: true,
      }),
      currentStatementHighlight(engine),
      sqlErrorMarker,
      Prec.highest(keymap.of([...actionKeys, cancelKey])),
      placeholder(placeholderText),
      EditorView.contentAttributes.of({ "aria-label": label }),
    ];
  }, [engine, themeExt, placeholderText, label]);

  return (
    <CodeMirror
      className="h-full"
      height="100%"
      value={value}
      onChange={onChange}
      extensions={extensions}
      theme="none"
      indentWithTab
      basicSetup={{ autocompletion: false, highlightActiveLine: true, foldGutter: true }}
      onCreateEditor={(view) => onView(view)}
    />
  );
}
