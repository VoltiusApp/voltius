// Maps toolbar buttons and shortcuts to editor, runner, file and transaction
// operations. Failures surface as the tab notice, successes as toasts.
import type { MutableRefObject } from "react";
import { useTranslation } from "react-i18next";
import { toggleComment } from "@codemirror/commands";
import type { EditorView } from "@codemirror/view";
import type { WorkbenchSession } from "@/stores/databaseWorkbenchStore";
import { commitTransaction, rollbackTransaction, setAutoCommit } from "../sessionActions";
import { notify } from "../results/notify";
import { formatEditor, snapshot } from "./editorCommands";
import { SqlFileTooLargeError } from "./queryFiles";
import { rangesForRun } from "./runPlan";
import type { SidePanel, ToolbarAction } from "./QueryToolbar";
import type { QueryDocument } from "./useQueryDocument";
import type { QueryRunner, RunMode } from "./useQueryRunner";

interface Deps {
  session: WorkbenchSession;
  view: MutableRefObject<EditorView | null>;
  doc: QueryDocument;
  runner: QueryRunner;
  setPanel: (update: (panel: SidePanel) => SidePanel) => void;
  openSaveDialog: () => void;
}

export function useQueryActions({ session, view, doc, runner, setPanel, openSaveDialog }: Deps) {
  const { t } = useTranslation();
  const fail = (error: unknown) =>
    runner.setNotice({
      tone: "error",
      text: error instanceof SqlFileTooLargeError ? t("database.query.file.tooLarge") : error instanceof Error ? error.message : String(error),
    });

  function run(scope: "statement" | "script", mode: RunMode) {
    try {
      const { doc: text, selection } = snapshot(view.current, doc.sql);
      void runner.execute(rangesForRun(session.engine, text, selection, scope), mode);
    } catch (error) {
      fail(error);
    }
  }

  async function save() {
    const outcome = await doc.save();
    if (outcome?.kind === "file") notify(t("database.query.file.saved", { name: outcome.name }));
    if (outcome?.kind === "query") notify(t("database.query.saveQuery.saved", { name: outcome.name }));
  }

  function editor(action: (v: EditorView) => void) {
    const current = view.current;
    if (!current) return;
    try {
      action(current);
    } catch (error) {
      fail(error);
    }
  }

  const handlers: Record<ToolbarAction, () => void | Promise<void>> = {
    run: () => run("statement", { kind: "statements" }),
    runScript: () => run("script", { kind: "statements" }),
    explain: () => run("statement", { kind: "explain", analyze: false }),
    explainAnalyze: () => run("statement", { kind: "explain", analyze: true }),
    cancel: () => runner.cancel(),
    format: () => editor((v) => formatEditor(v, session.engine)),
    comment: () => editor((v) => {
      toggleComment(v);
      v.focus();
    }),
    open: async () => {
      if ((await doc.open()) !== null) view.current?.focus();
    },
    save,
    saveQuery: () => openSaveDialog(),
    history: () => setPanel((p) => (p === "history" ? null : "history")),
    saved: () => setPanel((p) => (p === "saved" ? null : "saved")),
    commit: () => commitTransaction(session),
    rollback: () => rollbackTransaction(session),
  };

  function dispatch(action: ToolbarAction) {
    try {
      const pending = handlers[action]();
      if (pending) pending.catch(fail);
    } catch (error) {
      fail(error);
    }
  }

  function autoCommit(auto: boolean) {
    try {
      setAutoCommit(session, auto);
    } catch (error) {
      fail(error);
    }
  }

  return { dispatch, autoCommit };
}
