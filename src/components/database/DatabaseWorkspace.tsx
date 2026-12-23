import { useEffect, useRef, useState, type KeyboardEvent, type MutableRefObject, type RefObject } from "react";
import { useTranslation } from "react-i18next";
import type { EditorView } from "@codemirror/view";
import type { Connection } from "@/types";
import {
  ROW_LIMITS, activeTab, isBusy, isRunning, useDatabaseStore, useWorkspaceSession, type DbSessionState,
} from "@/stores/databaseStore";
import { DATABASE_LAYOUT_DEFAULT, useUIStore } from "@/stores/uiStore";
import { matchShortcut, useShortcutHint } from "@/stores/shortcutStore";
import { describeError } from "@/services/backendErrors";
import { usePointerDrag } from "@/hooks/usePointerDrag";
import { useCopiedFlash } from "@/hooks/useCopiedFlash";
import { DragHandle } from "@/components/shared/DragHandle";
import { FormSelect } from "@/components/shared/FormSelect";
import { ToolbarButton } from "@/components/shared/ToolbarButton";
import { ContextMenu, useContextMenu, type ContextMenuItem } from "@/components/shared/ContextMenu";
import { FilterInput } from "@/components/shared/ToolbarViewControls";
import { CARD_PANE } from "@/components/shared/paneFrame";
import { SlideOver, SlideOverHeader } from "@/components/shared/slideOver";
import { Pills } from "@/components/shared/Pills";
import { PanelHeaderIconButton } from "@/components/shared/Panel";
import { toTsv } from "@/lib/database/results";
import { resultIndex, type GridRow, type RowKey } from "@/lib/database/editing";
import { MAX_PASTE_CELLS, holdsWholeResult, planPaste } from "@/lib/database/paste";
import { cellText } from "@/lib/database/values";
import { readClipboard, writeClipboard } from "@/utils/clipboard";
import { formatNumber } from "@/utils/localeFormat";
import { toLayoutPx } from "@/utils/layoutPx";
import { primaryModifierLabel } from "@/utils/primaryModifier";
import { SchemaExplorer } from "./SchemaExplorer";
import { DatabaseStatusStrip } from "./DatabaseStatusStrip";
import { SqlEditor, formatBlock, runEditorSelection } from "./shared/SqlEditor";
import { ResultsGrid, type GridCell, type GridEditor } from "./shared/ResultsGrid";
import {
  ChangesPreview, EditButton, GuardedButton, HeldRunPrompt, HintPill, deleteToggle, useResultEditing, useTransientHint, type ResultEditing,
} from "./shared/useResultEditing";
import { RowsSummary, searchPlaceholderKey, useTableScroll, useWholeRow } from "./shared/tableScroll";
import { ResultsOutput, rowLimitLabel } from "./shared/ResultStates";
import { RowInspector } from "./shared/RowInspector";
import { useResultsView } from "./shared/useResultsView";
import { menuItems, resultsExportHeader, useResultsExportChoices } from "./shared/ExportControls";
import { QueryHistoryList, SavedQueryList, useSaveAction, useTabClose, type QueryFormTarget } from "./shared/QueryLibrary";
import { SavedQueryForm, savedQueryFormTitle } from "./shared/SavedQueryForm";
import { QueryTabStrip } from "./QueryTabStrip";
import { TableDetailsView } from "./shared/TableDetailsView";
import { CopyButton } from "./shared/CopyButton";
import { useTableViewOptions } from "./shared/tableViews";
import { FilterBar, SearchAllOffer } from "./shared/FilterBar";
import { useTabDatabase } from "./shared/useTabDatabase";
import { TabDatabaseError } from "./shared/SchemaLoadState";
import { ToolTabView } from "./tools/ToolTabView";
import { reasonTitle } from "@/components/shared/greyed";

const EXPLORER_WIDTH = { min: 220, max: 520, step: 16 };
const LIBRARY_WIDTH = 320;
type Library = "history" | "saved";
const EDITOR_RATIO = { min: 0.15, max: 0.85, step: 0.05 };
type Range = { min: number; max: number; step: number };
const clamp = (v: number, { min, max }: Range) => Math.min(max, Math.max(min, v));

function GapHandle({ axis, label, drag, value, range, defaultValue, onResize }: {
  axis: "x" | "y";
  label: string;
  drag: ReturnType<typeof usePointerDrag>;
  value: number;
  range: Range;
  defaultValue: number;
  onResize: (value: number) => void;
}) {
  const [less, more] = axis === "x" ? ["ArrowLeft", "ArrowRight"] : ["ArrowUp", "ArrowDown"];
  return (
    <DragHandle
      axis={axis}
      dragging={drag.dragging}
      aria-label={label}
      className={axis === "x" ? "relative z-10 w-3 -mx-3 shrink-0 self-stretch" : "relative z-10 h-3 -my-3 shrink-0"}
      onDoubleClick={() => onResize(defaultValue)}
      onKeyDown={(e) => {
        const dir = e.key === more ? 1 : e.key === less ? -1 : 0;
        if (dir) onResize(clamp(value + dir * range.step, range));
      }}
      {...drag.handlers}
    />
  );
}

export function DatabaseWorkspace({ sessionId, connection, statusBarVisible }: {
  sessionId: string; connection: Connection; statusBarVisible: boolean;
}) {
  const engine = connection.database?.engine ?? "postgres";
  const { session, status, connected } = useWorkspaceSession(sessionId, engine);
  const layout = useUIStore((s) => s.databaseLayout);
  const setLayout = useUIStore((s) => s.setDatabaseLayout);
  const columnRef = useRef<HTMLDivElement>(null);
  const viewRef = useRef<EditorView | null>(null);
  const pickerRef = useRef<HTMLDivElement>(null);
  const [library, setLibrary] = useState<Library | null>(null);
  const [queryForm, setQueryForm] = useState<QueryFormTarget | null>(null);
  const showLibrary = (next: Library | null) => { setLibrary(next); setQueryForm(null); };
  const openForm = (target: QueryFormTarget) => { setLibrary("saved"); setQueryForm(target); };
  const addTab = useDatabaseStore((s) => s.addTab);
  const tabClose = useTabClose(sessionId);
  const { t } = useTranslation();

  const explorerDrag = usePointerDrag({
    cursor: "col-resize",
    begin: (e) => ({ x: e.clientX, width: layout.explorerWidth }),
    move: (e, start) => setLayout({ explorerWidth: clamp(start.width + toLayoutPx(e.clientX - start.x), EXPLORER_WIDTH) }),
  });
  const editorDrag = usePointerDrag({
    cursor: "row-resize",
    begin: () => columnRef.current?.getBoundingClientRect() ?? null,
    move: (e, rect) => {
      if (rect) setLayout({ editorRatio: clamp((e.clientY - rect.top) / rect.height, EDITOR_RATIO) });
    },
  });

  if (!session) return null;
  const tab = activeTab(session);
  const editor = !tab.table && !tab.tool;

  const tabKeys = (e: KeyboardEvent<HTMLDivElement>) => {
    const add = matchShortcut("new-tab", e.nativeEvent);
    if (!add && !matchShortcut("close-tab", e.nativeEvent)) return;
    e.preventDefault();
    e.stopPropagation();
    if (add) addTab(sessionId);
    else tabClose.request(activeTab(session));
  };

  return (
    <div className="absolute inset-0 flex flex-col bg-(--t-bg-base)" onKeyDown={tabKeys}>
      <div className="flex flex-1 min-h-0 gap-3 p-3">
        <SchemaExplorer sessionId={sessionId} connection={connection} connected={connected} style={{ width: layout.explorerWidth }} />
        <GapHandle
          axis="x"
          label={t("database.workspace.resizeExplorer")}
          drag={explorerDrag}
          value={layout.explorerWidth}
          range={EXPLORER_WIDTH}
          defaultValue={DATABASE_LAYOUT_DEFAULT.explorerWidth}
          onResize={(explorerWidth) => setLayout({ explorerWidth })}
        />
        <div ref={columnRef} className="flex flex-col flex-1 min-w-0 gap-3">
          <div className={`relative flex flex-col shrink-0 min-h-0 ${CARD_PANE}`} style={editor ? { height: `${layout.editorRatio * 100}%` } : undefined}>
            <QueryTabStrip sessionId={sessionId} session={session} onClose={tabClose.request} />
            {tab.table && <TableToolbar sessionId={sessionId} session={session} connected={connected} />}
            {editor && (
              <QueryToolbar
                sessionId={sessionId}
                session={session}
                connection={connection}
                connected={connected}
                viewRef={viewRef}
                pickerRef={pickerRef}
                library={library}
                onLibrary={showLibrary}
                onForm={openForm}
              />
            )}
            <TabDatabaseError
              sessionId={sessionId}
              session={session}
              className="px-3 py-2 text-xs border-b border-b-(--t-border)"
              onPick={editor ? () => pickerRef.current?.querySelector<HTMLButtonElement>("[data-form-select]")?.click() : undefined}
            />
            {editor && (
              <SqlEditor sessionId={sessionId} viewRef={viewRef}>
                <RunHint />
              </SqlEditor>
            )}
          </div>
          {editor && (
            <GapHandle
              axis="y"
              label={t("database.workspace.resizeEditor")}
              drag={editorDrag}
              value={layout.editorRatio}
              range={EDITOR_RATIO}
              defaultValue={DATABASE_LAYOUT_DEFAULT.editorRatio}
              onResize={(editorRatio) => setLayout({ editorRatio })}
            />
          )}
          {tab.tool ? (
            <ToolTabView sessionId={sessionId} session={session} connection={connection} connected={connected} />
          ) : tab.table && tab.view !== "data" ? (
            <div className={`relative flex flex-col flex-1 min-h-0 ${CARD_PANE}`}>
              <TableDetailsView sessionId={sessionId} session={session} layout="table" connection={connection} />
            </div>
          ) : (
            <ResultsPane sessionId={sessionId} session={session} connection={connection} />
          )}
        </div>
        {library && (
          <LibraryPanel
            library={library}
            onLibrary={showLibrary}
            form={queryForm}
            onForm={openForm}
            sessionId={sessionId}
            session={session}
            connection={connection}
          />
        )}
      </div>
      <HeldRunPrompt sessionId={sessionId} session={session} connection={connection} />
      {tabClose.confirm}
      <DatabaseStatusStrip sessionId={sessionId} session={session} connection={connection} status={status} visible={statusBarVisible} />
    </div>
  );
}

function LibraryPanel({ library, onLibrary, form, onForm, sessionId, session, connection }: {
  library: Library;
  onLibrary: (next: Library | null) => void;
  form: QueryFormTarget | null;
  onForm: (target: QueryFormTarget) => void;
  sessionId: string;
  session: DbSessionState;
  connection: Connection;
}) {
  const { t } = useTranslation();
  const list = { sessionId, session, connection };
  const closeForm = () => onLibrary("saved");
  return (
    <div data-db-library={library} className={`relative flex flex-col shrink-0 min-h-0 ${CARD_PANE}`} style={{ width: LIBRARY_WIDTH }}>
      <div className="flex flex-col gap-2 px-2 pt-2 pb-2 shrink-0 border-b border-b-(--t-border)">
        <div className="flex items-center gap-2 pl-1">
          <h2 className="flex-1 min-w-0 truncate text-sm font-semibold text-(--t-text-primary)">{t(`database.${library}.toggle`)}</h2>
          <PanelHeaderIconButton icon="lucide:x" title={t("common.action.close")} onClick={() => onLibrary(null)} />
        </div>
        <Pills<Library>
          labelled
          value={library}
          onChange={onLibrary}
          options={[
            { value: "history", label: t("database.history.title"), icon: "lucide:history" },
            { value: "saved", label: t("database.saved.title"), icon: "lucide:bookmark" },
          ]}
        />
      </div>
      {library === "history" ? <QueryHistoryList {...list} /> : <SavedQueryList {...list} onForm={onForm} />}
      <SlideOver open={!!form} className="flex flex-col bg-(--t-bg-card)">
        {form && (
          <>
            <SlideOverHeader icon="lucide:bookmark-plus" title={savedQueryFormTitle(t, form)} onBack={closeForm} />
            <SavedQueryForm {...list} key={form.snippet?.id ?? "new"} target={form} onDone={closeForm} />
          </>
        )}
      </SlideOver>
    </div>
  );
}

function QueryToolbar({ sessionId, session, connection, connected, viewRef, pickerRef, library, onLibrary, onForm }: {
  sessionId: string;
  session: DbSessionState;
  connection: Connection;
  connected: boolean;
  viewRef: MutableRefObject<EditorView | null>;
  pickerRef: RefObject<HTMLDivElement | null>;
  library: Library | null;
  onLibrary: (next: Library | null) => void;
  onForm: (target: QueryFormTarget) => void;
}) {
  const { t } = useTranslation();
  const runAll = useDatabaseStore((s) => s.runAll);
  const formatQuery = useDatabaseStore((s) => s.formatQuery);
  const save = useSaveAction(sessionId, session, connection, () => onForm({}));
  const tab = activeTab(session);
  const running = isRunning(tab);
  const toggle = (next: Library) => onLibrary(library === next ? null : next);
  const idle = connected && !isBusy(session);
  const mod = primaryModifierLabel("Enter");
  return (
    <div className="flex items-center gap-2 px-2 py-2 shrink-0 border-b border-b-(--t-border) bg-(--t-bg-card)">
      <ToolbarButton
        variant="accent"
        icon="lucide:play"
        label={t("database.workspace.toolbar.run")}
        title={t("database.workspace.toolbar.runTip", { keys: `${mod}+Enter` })}
        disabled={!idle}
        onClick={() => runEditorSelection(sessionId, viewRef.current)}
      />
      <ToolbarButton
        icon="lucide:list-video"
        label={t("database.workspace.toolbar.runAll")}
        title={t("database.workspace.toolbar.runAllTip", { keys: `${mod}+Shift+Enter` })}
        disabled={!idle}
        onClick={() => void runAll(sessionId)}
      />
      <ToolbarButton
        icon="lucide:list-tree"
        label={t("database.workspace.toolbar.explain")}
        title={t("database.workspace.toolbar.explainTip")}
        disabled={!idle}
        onClick={() => runEditorSelection(sessionId, viewRef.current, "explain")}
      />
      <CancelButton sessionId={sessionId} running={running} />
      <div className="ml-auto flex items-center gap-2">
        <GuardedButton
          compact
          icon="lucide:wand-sparkles"
          iconSize={18}
          label={t("database.workspace.toolbar.format")}
          title={t("database.workspace.toolbar.formatTip")}
          block={formatBlock(t, tab)}
          onClick={() => void formatQuery(sessionId)}
        />
        <ToolbarButton
          compact
          icon="lucide:bookmark-plus"
          iconSize={18}
          label={save.label}
          {...reasonTitle(save.title)}
          disabled={save.disabled}
          onClick={save.run}
        />
        <ToolbarButton compact pressed={library === "history"} icon="lucide:history" iconSize={18} label={t("database.history.toggle")} onClick={() => toggle("history")} />
        <ToolbarButton compact pressed={library === "saved"} icon="lucide:bookmark" iconSize={18} label={t("database.saved.toggle")} onClick={() => toggle("saved")} />
      </div>
      <DatabaseSelect sessionId={sessionId} session={session} pickerRef={pickerRef} />
      <RowLimitSelect sessionId={sessionId} rowLimit={tab.rowLimit} />
    </div>
  );
}

function DatabaseSelect({ sessionId, session, pickerRef }: { sessionId: string; session: DbSessionState; pickerRef: RefObject<HTMLDivElement | null> }) {
  const { t } = useTranslation();
  const { options, value, locked, unavailable, pick } = useTabDatabase(sessionId, session);
  if (!options) return null;
  return (
    <div ref={pickerRef} className="shrink-0 w-44">
      <FormSelect
        ariaLabel={t("database.workspace.toolbar.database")}
        title={t("database.workspace.toolbar.database")}
        tooltip={locked ?? unavailable ?? undefined}
        warning={!!unavailable}
        disabled={!!locked}
        value={value}
        options={options}
        onChange={pick}
      />
    </div>
  );
}

function CancelButton({ sessionId, running }: { sessionId: string; running: boolean }) {
  const { t } = useTranslation();
  const cancel = useDatabaseStore((s) => s.cancel);
  return (
    <ToolbarButton
      variant={running ? "warning" : "neutral"}
      icon="lucide:square"
      iconSize={16}
      label={t("common.action.cancel")}
      disabled={!running}
      onClick={() => void cancel(sessionId)}
    />
  );
}

function RowLimitSelect({ sessionId, rowLimit }: { sessionId: string; rowLimit: number }) {
  const { t } = useTranslation();
  const setRowLimit = useDatabaseStore((s) => s.setRowLimit);
  return (
    <FormSelect
      className="shrink-0 w-36"
      ariaLabel={t("database.workspace.toolbar.rowLimit")}
      title={t("database.workspace.toolbar.rowLimit")}
      value={String(rowLimit)}
      options={ROW_LIMITS.map((n) => ({ value: String(n), label: rowLimitLabel(t, n) }))}
      onChange={(v) => setRowLimit(sessionId, Number(v))}
    />
  );
}

function TableToolbar({ sessionId, session, connected }: { sessionId: string; session: DbSessionState; connected: boolean }) {
  const { t } = useTranslation();
  const setTableView = useDatabaseStore((s) => s.setTableView);
  const loadTableView = useDatabaseStore((s) => s.loadTableView);
  const openTableAsQuery = useDatabaseStore((s) => s.openTableAsQuery);
  const tab = activeTab(session);
  const views = useTableViewOptions(session);
  const running = isRunning(tab);
  const loading = tab.view === "data" ? !tab.result && tab.browse?.loadingSince != null : tab.detailsLoading;
  return (
    <div className="flex items-center gap-2 px-2 py-2 shrink-0 bg-(--t-bg-card)" data-db-table-toolbar>
      <Pills labelled value={tab.view} onChange={(view) => void setTableView(sessionId, view)} options={views} />
      <ToolbarButton
        icon="lucide:refresh-cw"
        iconSize={16}
        label={t("database.table.refresh")}
        title={t("database.table.refreshTip")}
        disabled={!connected || loading}
        onClick={() => void loadTableView(sessionId, true)}
      />
      <CancelButton sessionId={sessionId} running={running} />
      <div className="ml-auto flex items-center gap-2">
        <ToolbarButton
          compact
          icon="lucide:file-code"
          iconSize={18}
          label={t("database.table.openAsQuery")}
          {...reasonTitle(!connected && t("database.table.needsConnection"), t("database.table.openAsQueryTip"))}
          disabled={!connected}
          onClick={() => void openTableAsQuery(sessionId)}
        />
      </div>
    </div>
  );
}

function RunHint() {
  const { t } = useTranslation();
  const mod = primaryModifierLabel("Enter");
  const key = (label: string) => (
    <kbd className="font-mono text-2xs px-1.5 py-0.5 rounded-md bg-(--t-bg-input) text-(--t-text-primary)" style={{ boxShadow: "var(--t-ring)" }}>{label}</kbd>
  );
  return (
    <div className="absolute right-3 bottom-2 z-10 flex items-center gap-3 text-xs pointer-events-none text-(--t-text-dim)" aria-hidden>
      <span className="flex items-center gap-1.5">{key(`${mod} ↵`)}{t("database.workspace.hint.run")}</span>
      <span className="flex items-center gap-1.5">{key(`${mod}+Shift ↵`)}{t("database.workspace.hint.runAll")}</span>
    </div>
  );
}

function rowsDeleteToggle(rows: readonly GridRow[], keys: readonly RowKey[]) {
  return deleteToggle(keys.length > 0 && keys.every((k) => rows.find((r) => r.key === k)?.state === "deleted"), keys.length !== 1);
}

function EditControls({ editing, selection, applying, onAdd, onReview }: {
  editing: ResultEditing; selection: ReadonlySet<RowKey>; applying: boolean; onAdd: () => void; onReview: () => void;
}) {
  const { t } = useTranslation();
  const { blocked, count, canUndo, dispatch, rows } = editing;
  const keys = [...selection];
  const toggle = rowsDeleteToggle(rows, keys);
  const busy = editing.locked;
  const nothing = busy ?? (count === 0 ? t("database.workspace.edit.noChanges") : null);
  return (
    <div className="flex items-center gap-1.5">
      <EditButton compact icon="lucide:plus" label={t("database.workspace.edit.addRow")} block={blocked} onClick={onAdd} />
      <EditButton
        compact
        icon={toggle.icon}
        label={t(toggle.label)}
        block={blocked ?? (keys.length ? null : t("database.workspace.edit.selectRows"))}
        onClick={() => dispatch({ type: "toggleDelete", rows: keys })}
      />
      {(count > 0 || canUndo) && (
        <>
          <span className="w-px h-4 mx-1 bg-(--t-border)" aria-hidden />
          <span className="text-xs font-semibold tabular-nums whitespace-nowrap text-(--t-status-warning)" role="status">
            {editing.countLabel}
          </span>
          <EditButton
            compact
            icon="lucide:undo-2"
            label={t("database.workspace.edit.undo")}
            title={t("database.workspace.edit.undoTip", { keys: `${primaryModifierLabel("z")}+Z` })}
            block={canUndo ? busy : nothing}
            onClick={() => dispatch({ type: "undo" })}
          />
          <EditButton icon="lucide:x" label={t("database.workspace.edit.discard")} block={nothing} onClick={() => dispatch({ type: "discard" })} />
          <EditButton icon="lucide:file-code" label={t("database.workspace.edit.review")} block={nothing} onClick={onReview} />
          <EditButton
            variant="accent"
            icon="lucide:check"
            label={t(applying ? "database.workspace.edit.applying" : "database.workspace.edit.apply")}
            block={nothing}
            onClick={editing.apply}
          />
        </>
      )}
    </div>
  );
}

function ResultsPane({ sessionId, session, connection }: { sessionId: string; session: DbSessionState; connection: Connection }) {
  const { t } = useTranslation();
  const setResultsFilter = useDatabaseStore((s) => s.setResultsFilter);
  const searchRef = useRef<HTMLInputElement>(null);
  const filterHint = useShortcutHint("filter");
  const copyHint = useShortcutHint("copy");
  const pasteHint = useShortcutHint("paste");
  const { copied, flash } = useCopiedFlash(1500);
  const exportMenu = useContextMenu();
  const exportChoices = useResultsExportChoices(sessionId);
  const tab = activeTab(session);
  const { result, resultsFilter } = tab;
  const { indices, kinds } = useResultsView(result, resultsFilter);
  const editing = useResultEditing(sessionId, session, connection, indices);
  const scroll = useTableScroll(sessionId, tab);
  const completeRows = useDatabaseStore((s) => s.completeRows);
  const wholeRow = useWholeRow(sessionId, tab);
  const [selection, setSelection] = useState<ReadonlySet<RowKey>>(new Set());
  const [reviewing, setReviewing] = useState(false);
  const [inspecting, setInspecting] = useState(false);
  const [activeRow, setActiveRow] = useState<RowKey | null>(null);
  const [reveal, setReveal] = useState<RowKey | null>(null);
  const [hint, setHint] = useTransientHint();
  const columns = result?.columns;
  useEffect(() => setSelection(new Set()), [columns]);

  const focusSearch = (e: KeyboardEvent<HTMLDivElement>) => {
    if (!matchShortcut("filter", e.nativeEvent)) return;
    e.preventDefault();
    searchRef.current?.focus();
    searchRef.current?.select();
  };
  const wholeCells = async (rows: readonly GridRow[]) => {
    const shown = rows.map((r) => resultIndex(r.key));
    const { rows: whole } = await completeRows(sessionId, tab.id, shown.flatMap((i) => (i === null ? [] : [i]))).catch(() => ({ rows: [] }));
    return rows.map((r, n) => r.cells.map((v, c) => (v.t === "text_preview" ? whole[shown[n] ?? -1]?.[c] ?? v : v)));
  };
  const copyRows = async (rows: readonly GridRow[], header: boolean) => {
    if (!result?.columns) return;
    await writeClipboard(toTsv(header ? result.columns : null, await wholeCells(rows)));
    flash();
  };
  const copyKeys = (keys: readonly RowKey[]) => {
    const chosen = new Set(keys);
    void copyRows(editing.rows.filter((r) => chosen.has(r.key)), false);
  };
  const copyValue = async ({ row: key, col }: GridCell) => {
    const row = editing.rows.find((r) => r.key === key);
    if (!row) return;
    const [cells] = await wholeCells([row]);
    await writeClipboard(cellText(cells[col]));
    flash();
  };
  const paste = async (anchor: GridCell) => {
    const { plan, blocked } = editing;
    if (blocked || !plan || !columns) return setHint(blocked ?? "");
    let text: string;
    try {
      text = await readClipboard();
    } catch (e) {
      return setHint(describeError(e, t));
    }
    const complete = holdsWholeResult(tab, indices.length);
    const planned = planPaste(text, { columns, plan, rows: editing.rows, anchor, selected: selection, complete });
    if ("tooLarge" in planned) return setHint(t("database.workspace.paste.tooLarge", { max: formatNumber(MAX_PASTE_CELLS) }));
    const { action, pasted, skipped } = planned;
    if (action) editing.dispatch(action);
    setHint(t(skipped ? "database.workspace.paste.doneSkipped" : "database.workspace.paste.done", {
      count: pasted, pasted: formatNumber(pasted), skipped: formatNumber(skipped),
    }));
  };
  const inspect = () => setInspecting(true);
  const rowMenu = (keys: readonly RowKey[], cell: GridCell): ContextMenuItem[] => {
    const toggle = rowsDeleteToggle(editing.rows, keys);
    const blocked = editing.blocked ?? undefined;
    return [
      { label: t("database.workspace.rowMenu.inspect"), icon: "lucide:panel-right", shortcut: "Space", onClick: inspect },
      { label: t("database.workspace.rowMenu.copyValue"), icon: "lucide:clipboard-copy", divider: true, onClick: () => void copyValue(cell) },
      {
        label: t(keys.length === 1 ? "database.workspace.rowMenu.copyRow" : "database.workspace.rowMenu.copy"),
        icon: "lucide:copy",
        shortcut: copyHint,
        onClick: () => copyKeys(keys),
      },
      {
        label: t("database.workspace.rowMenu.paste"),
        icon: "lucide:clipboard-paste",
        shortcut: pasteHint,
        disabledReason: blocked,
        onClick: () => void paste(cell),
      },
      { label: t(toggle.label), icon: toggle.icon, divider: true, disabledReason: blocked, onClick: () => editing.dispatch({ type: "toggleDelete", rows: keys }) },
    ];
  };
  const editor: GridEditor = {
    ...editing.cells,
    selected: selection,
    onSelect: setSelection,
    onSet: (row, col, value) => editing.setCells(row, { [col]: value }),
    wholeValue: (row) => wholeRow(row.key),
    onUndo: () => editing.dispatch({ type: "undo" }),
    onPaste: (anchor) => void paste(anchor),
    onCopy: copyKeys,
    onInspect: inspect,
    onActiveRow: setActiveRow,
    rowMenu,
    onHint: setHint,
    reveal,
    onRevealed: () => setReveal(null),
  };
  const review = reviewing && editing.count > 0 && editing.plan;

  return (
    <div data-db-results className={`relative flex flex-col flex-1 min-h-0 ${CARD_PANE}`} onKeyDown={focusSearch}>
      {result && (
        <div className="flex items-center gap-2 px-3 py-2 shrink-0 border-b border-b-(--t-border)">
          <RowsSummary sessionId={sessionId} tab={tab} shown={indices.length} className="shrink-0 whitespace-nowrap text-xs text-(--t-text-secondary) tabular-nums" />
          {result.columns && (
            <>
              <div className="ml-auto">
                <EditControls
                  editing={editing}
                  selection={selection}
                  applying={tab.applying}
                  onAdd={() => setReveal(editing.addRow())}
                  onReview={() => setReviewing(true)}
                />
              </div>
              <SearchAllOffer sessionId={sessionId} tab={tab}>
                <FilterInput
                  value={resultsFilter}
                  onChange={(v) => setResultsFilter(sessionId, v)}
                  placeholder={t(searchPlaceholderKey(tab))}
                  width={scroll ? 230 : 200}
                  hint={filterHint}
                  inputRef={searchRef}
                />
              </SearchAllOffer>
              <CopyButton copied={copied} title={t("database.workspace.results.copyTip")} disabled={indices.length === 0} onClick={() => void copyRows(editing.rows, true)} />
              <EditButton
                compact
                pressed={inspecting}
                icon="lucide:panel-right"
                label={t("database.workspace.inspector.toggle")}
                onClick={() => setInspecting(!inspecting)}
              />
              <EditButton
                icon="lucide:download"
                label={t("database.export.button")}
                aria-haspopup="menu"
                onClick={(e) => exportMenu.openAt(e.currentTarget.getBoundingClientRect())}
              />
              {exportMenu.pos && (
                <ContextMenu
                  pos={exportMenu.pos}
                  onClose={exportMenu.close}
                  header={resultsExportHeader(t, tab, result)}
                  items={menuItems(exportChoices)}
                />
              )}
            </>
          )}
        </div>
      )}
      {scroll && tab.view === "data" && <FilterBar key={tab.id} sessionId={sessionId} tab={tab} />}
      <ResultsOutput
        sessionId={sessionId}
        session={session}
        bannerClassName="mx-3 mt-3"
        renderRows={(columns, rows) => (
          <div className="flex flex-1 min-h-0">
            <div className="flex flex-col flex-1 min-w-0 min-h-0">
              <ResultsGrid
                columns={columns}
                measured={scroll ? scroll.measured(rows) : rows}
                rows={editing.rows}
                kinds={kinds}
                query={resultsFilter}
                editor={editor}
                {...scroll?.grid}
              />
            </div>
            {inspecting && (
              <RowInspector
                key={tab.id}
                sessionId={sessionId}
                tab={tab}
                row={editing.rows.find((r) => r.key === activeRow) ?? null}
                columns={columns}
                editing={editing}
                marks={scroll?.grid.marks}
                onHint={setHint}
                onClose={() => setInspecting(false)}
              />
            )}
          </div>
        )}
      />
      <SlideOver open={!!review} className="flex flex-col bg-(--t-bg-card)">
        {review && (
          <>
            <SlideOverHeader
              icon="lucide:file-code"
              title={editing.reviewTitle}
              onBack={() => setReviewing(false)}
              actions={(
                <EditButton
                  variant="accent"
                  icon="lucide:check"
                  label={t("database.workspace.edit.apply")}
                  block={editing.locked}
                  onClick={() => { setReviewing(false); editing.apply(); }}
                />
              )}
            />
            <ChangesPreview sessionId={sessionId} session={session} plan={review} bannerClassName="mx-3 mt-3" />
          </>
        )}
      </SlideOver>
      <HintPill hint={hint} />
      {editing.confirm}
    </div>
  );
}
