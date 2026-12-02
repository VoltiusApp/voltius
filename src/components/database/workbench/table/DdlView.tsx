// DDL sub-tab: the object's CREATE statement(s) in a read-only SQL editor with
// the app theme, copy and "open in query tab".
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import CodeMirror from "@uiw/react-codemirror";
import { EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { MSSQL, MySQL, PostgreSQL, SQLite, sql } from "@codemirror/lang-sql";
import { useTranslation } from "react-i18next";
import { useCmTheme } from "@/components/filetransfer/editor/useCmTheme";
import { objectDdl } from "@/lib/database/metadata";
import { contextFor } from "@/lib/database/sessionQueue";
import type { DatabaseEngine, ObjectRef } from "@/lib/database/types";
import { nextQueryTitle, useDatabaseWorkbench, type WorkbenchSession } from "@/stores/databaseWorkbenchStore";
import { ToolButton } from "../results/ToolButton";
import { Notice, ViewToolbar } from "./TableUi";
import { copyText, errorText } from "./tableSupport";

const DIALECT: Record<DatabaseEngine, typeof PostgreSQL> = {
  postgresql: PostgreSQL,
  sqlserver: MSSQL,
  mysql: MySQL,
  mariadb: MySQL,
  sqlite: SQLite,
};

interface Props {
  session: WorkbenchSession;
  object: ObjectRef;
  /** Bumped when the structure changed (designer apply, refresh). */
  reloadToken: number;
}

type Load = { status: "loading" } | { status: "ready"; ddl: string } | { status: "error"; error: string };

export function DdlView({ session, object, reloadToken }: Props) {
  const { t } = useTranslation();
  const theme = useCmTheme();
  const [state, setState] = useState<Load>({ status: "loading" });
  const generation = useRef(0);
  const { id, engine, database } = session;

  const load = useCallback(() => {
    generation.current += 1;
    const gen = generation.current;
    setState({ status: "loading" });
    objectDdl(contextFor({ id, engine, database }), object).then(
      (ddl) => gen === generation.current && setState({ status: "ready", ddl }),
      (error: unknown) => gen === generation.current && setState({ status: "error", error: errorText(error) }),
    );
  }, [id, engine, database, object]);

  useEffect(() => {
    load();
  }, [load, reloadToken]);

  const extensions = useMemo(
    () => [...theme, sql({ dialect: DIALECT[engine] }), EditorState.readOnly.of(true), EditorView.editable.of(false), EditorView.lineWrapping],
    [theme, engine],
  );
  const ddl = state.status === "ready" ? state.ddl : "";

  const openInQuery = () => {
    const store = useDatabaseWorkbench.getState();
    const current = store.sessions.find((s) => s.id === id);
    store.openTab(id, { kind: "query", title: current ? nextQueryTitle(current) : object.name, sql: ddl, dirty: true });
  };

  return (
    <div className="flex flex-col h-full min-h-0">
      <ViewToolbar label={t("database.table.ddl.toolbar")}>
        <ToolButton icon="lucide:refresh-cw" label={t("database.shared.refresh")} disabled={state.status === "loading"} onClick={load} />
        <ToolButton icon="lucide:copy" label={t("database.table.ddl.copy")} text={t("database.shared.copy")} disabled={!ddl} onClick={() => void copyText(ddl)} />
        <ToolButton icon="lucide:square-code" label={t("database.table.ddl.openInQuery")} text={t("database.table.ddl.openInQueryShort")} disabled={!ddl} onClick={openInQuery} />
        <span className="flex-1" />
        {state.status === "loading" && <span className="text-xs text-(--t-text-dim)">{t("database.shared.loading")}</span>}
      </ViewToolbar>
      {state.status === "error" && <Notice tone="error">{state.error}</Notice>}
      <div className="relative flex-1 min-h-0 bg-(--t-bg-base)">
        {state.status === "ready" && (
          <CodeMirror
            className="absolute inset-0"
            value={ddl}
            editable={false}
            readOnly
            extensions={extensions}
            basicSetup={{ lineNumbers: true, foldGutter: true, highlightActiveLine: false, autocompletion: false }}
            theme="none"
            height="100%"
            aria-label={t("database.table.ddl.editorLabel")}
          />
        )}
      </div>
    </div>
  );
}
