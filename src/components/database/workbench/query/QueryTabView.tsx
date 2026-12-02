// Query tab: toolbar, SQL editor and result panel in a resizable split, plus
// history / saved-query side panels and the run prompts.
import { useMemo, useRef, useState, type KeyboardEvent } from "react";
import { useTranslation } from "react-i18next";
import { Icon } from "@iconify/react";
import type { EditorView } from "@codemirror/view";
import { DEFAULT_MAX_ROWS, MAX_ROWS_LIMIT } from "@/lib/database/client";
import { ConfirmModal } from "@/components/shared/ConfirmModal";
import { useDatabaseWorkbench, type QueryTab, type WorkbenchSession } from "@/stores/databaseWorkbenchStore";
import { ResultPanel } from "../results/ResultPanel";
import { notify } from "../results/notify";
import { rowsOfResult, type ExecutedResult } from "../results/executedResult";
import { DangerConfirm } from "./DangerConfirm";
import { EditorResultSplit } from "./EditorResultSplit";
import { HistoryPanel } from "./HistoryPanel";
import { ParametersModal } from "./ParametersModal";
import { QueryToolbar, type SidePanel } from "./QueryToolbar";
import { SaveQueryModal, type SaveQueryInput } from "./SaveQueryModal";
import { SavedQueriesPanel } from "./SavedQueriesPanel";
import { SqlEditor } from "./SqlEditor";
import { clearError, insertText, markError, revealStatement } from "./editorCommands";
import { addHistory, historyList, newHistoryId } from "./queryHistory";
import { queryActionFor, shortcutLabel } from "./queryShortcuts";
import type { SavedQuery } from "./savedQueries";
import { useQueryActions } from "./useQueryActions";
import { useQueryDocument } from "./useQueryDocument";
import { useQueryRunner, type Notice } from "./useQueryRunner";

const NOTICE_TONE: Record<Notice["tone"], { color: string; icon: string }> = {
  error: { color: "var(--t-status-error)", icon: "lucide:circle-alert" },
  warning: { color: "var(--t-status-warning)", icon: "lucide:triangle-alert" },
  info: { color: "var(--t-accent)", icon: "lucide:info" },
};

function NoticeBar({ notice, onDismiss }: { notice: Notice; onDismiss: () => void }) {
  const { t } = useTranslation();
  const tone = NOTICE_TONE[notice.tone];
  return (
    <div
      role={notice.tone === "error" ? "alert" : "status"}
      className="flex items-center gap-2 px-3 py-1.5 shrink-0 text-xs border-b border-(--t-border)"
      style={{ color: tone.color, background: `color-mix(in srgb, ${tone.color} 9%, transparent)` }}
    >
      <Icon icon={tone.icon} width={13} className="shrink-0" />
      <span className="flex-1 min-w-0 break-words">{notice.text}</span>
      <button type="button" className="shrink-0 underline opacity-75 hover:opacity-100" onClick={onDismiss}>
        {t("shared.errorBanner.dismiss")}
      </button>
    </div>
  );
}

function historyEntries(session: WorkbenchSession, results: ExecutedResult[]) {
  return results
    .filter((r) => r.statement.trim())
    .map((r) => ({
      id: newHistoryId(),
      sql: r.statement.trim(),
      at: r.at,
      profileId: session.saved?.id,
      database: session.database,
      elapsedMs: r.elapsedMs,
      rows: rowsOfResult(r),
      error: r.error,
    }));
}

export function QueryTabView({ session, tab }: { session: WorkbenchSession; tab: QueryTab }) {
  const { t } = useTranslation();
  const view = useRef<EditorView | null>(null);
  const doc = useQueryDocument(session, tab);
  const [maxRows, setMaxRows] = useState(DEFAULT_MAX_ROWS);
  const [continueOnError, setContinueOnError] = useState(false);
  const [panel, setPanel] = useState<SidePanel>(null);
  const [saveDialog, setSaveDialog] = useState<SaveQueryInput | null>(null);

  function onExecuted(results: ExecutedResult[]) {
    const editor = view.current;
    if (editor) {
      clearError(editor);
      const failed = results.find((r) => r.error && r.from !== undefined);
      if (failed) markError(editor, session.engine, failed);
    }
    const entries = historyEntries(session, results);
    if (entries.length)
      historyList.update(doc.scope, (list) => addHistory(list, entries)).catch((error: unknown) =>
        notify(t("database.query.history.saveFailed", { error: String(error) }), "error"),
      );
  }

  const runner = useQueryRunner({ session, tabId: tab.id, maxRows, continueOnError, onExecuted });
  const actions = useQueryActions({
    session,
    view,
    doc,
    runner,
    setPanel,
    openSaveDialog: () =>
      setSaveDialog({
        name: doc.savedQuery?.name ?? doc.title,
        folder: doc.savedQuery?.folder ?? "",
        thisConnectionOnly: !!doc.savedQuery?.profileId,
      }),
  });

  function onKeyDown(e: KeyboardEvent<HTMLDivElement>) {
    if (e.defaultPrevented || !e.currentTarget.contains(e.target as Node)) return;
    const action = e.key === "Escape" && runner.running ? "cancel" : queryActionFor(e.nativeEvent);
    if (!action) return;
    e.preventDefault();
    e.stopPropagation();
    actions.dispatch(action);
  }

  function openSaved(query: SavedQuery) {
    if (!doc.sql.trim() || query.id === tab.savedQueryId) {
      useDatabaseWorkbench.getState().updateTab(session.id, tab.id, { savedQueryId: query.id, sql: query.sql });
      return;
    }
    useDatabaseWorkbench
      .getState()
      .openTab(session.id, { kind: "query", title: query.name, sql: query.sql, savedQueryId: query.id, dirty: false });
  }

  async function saveQuery(input: SaveQueryInput) {
    setSaveDialog(null);
    try {
      const saved = await doc.saveAsQuery(input);
      notify(t("database.query.saveQuery.saved", { name: saved.name }));
    } catch (error) {
      runner.setNotice({ tone: "error", text: t("database.query.saved.saveFailed", { error: String(error) }) });
    }
  }

  // Typing re-renders the tab on every key; the result grids only when results change.
  // `rerun` reads the latest session through a ref, so the memoized callbacks stay valid.
  const { results, running, startedAt, rerun } = runner;
  const emptyHint = t("database.results.emptyHint", { shortcut: shortcutLabel("run") });
  const resultPanel = useMemo(
    () => (
      <ResultPanel
        session={session}
        tabId={tab.id}
        results={results}
        running={running}
        startedAt={startedAt}
        onLoadAll={(result) => void rerun(result, MAX_ROWS_LIMIT)}
        onReload={(result) => void rerun(result)}
        onJumpTo={(result) => view.current && revealStatement(view.current, result)}
        emptyHint={emptyHint}
      />
    ),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [session, tab.id, results, running, startedAt, emptyHint],
  );

  const prompt = runner.prompt;
  return (
    <div className="flex flex-col h-full min-h-0 bg-(--t-bg-base)" onKeyDown={onKeyDown}>
      <QueryToolbar
        session={session}
        running={runner.running}
        maxRows={maxRows}
        onMaxRows={setMaxRows}
        continueOnError={continueOnError}
        onContinueOnError={setContinueOnError}
        panel={panel}
        onAction={actions.dispatch}
        onAutoCommit={actions.autoCommit}
      />
      {runner.notice && <NoticeBar notice={runner.notice} onDismiss={() => runner.setNotice(null)} />}
      <div className="flex flex-1 min-h-0">
        <EditorResultSplit
          editor={
            <SqlEditor
              session={session}
              value={doc.sql}
              onChange={doc.setSql}
              onAction={actions.dispatch}
              isRunning={runner.isRunning}
              onView={(v) => {
                view.current = v;
              }}
            />
          }
          results={resultPanel}
        />
        {panel === "history" && (
          <HistoryPanel
            scope={doc.scope}
            onInsert={(sql) => view.current && insertText(view.current, sql)}
            onRun={(sql) => void runner.execute([{ text: sql }])}
            onClose={() => setPanel(null)}
          />
        )}
        {panel === "saved" && (
          <SavedQueriesPanel
            scope={doc.scope}
            profileId={session.saved?.id}
            activeId={tab.savedQueryId}
            onOpen={openSaved}
            onClose={() => setPanel(null)}
          />
        )}
      </div>
      {prompt?.kind === "parameters" && (
        <ParametersModal
          names={prompt.names}
          initial={prompt.initial}
          onSubmit={prompt.resolve}
          onCancel={() => prompt.resolve(null)}
        />
      )}
      {prompt?.kind === "confirm" && (
        <DangerConfirm
          reasons={prompt.reasons}
          production={prompt.production}
          analyze={prompt.analyze}
          statements={prompt.statements}
          onConfirm={() => prompt.resolve(true)}
          onCancel={() => prompt.resolve(false)}
        />
      )}
      {prompt?.kind === "discard" && (
        <ConfirmModal
          tone="warning"
          icon="lucide:undo-2"
          title={t("database.table.data.discardTitle")}
          message={t("database.results.grid.discardOnRun")}
          confirmLabel={t("database.results.grid.discardAndRun")}
          onConfirm={() => prompt.resolve(true)}
          onCancel={() => prompt.resolve(false)}
        />
      )}
      {saveDialog && (

        <SaveQueryModal
          initial={saveDialog}
          persistent={doc.scope !== null}
          canBind={!!session.saved}
          onSave={(input) => void saveQuery(input)}
          onCancel={() => setSaveDialog(null)}
        />
      )}
    </div>
  );
}
