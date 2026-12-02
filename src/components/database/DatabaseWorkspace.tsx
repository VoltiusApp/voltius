import { useRef, type KeyboardEvent, type MutableRefObject } from "react";
import { useTranslation } from "react-i18next";
import type { EditorView } from "@codemirror/view";
import type { Connection } from "@/types";
import { ROW_LIMITS, isBusy, isRunning, useDatabaseStore, useWorkspaceSession, type DbSessionState } from "@/stores/databaseStore";
import { DATABASE_LAYOUT_DEFAULT, useUIStore } from "@/stores/uiStore";
import { matchShortcut, useShortcutHint } from "@/stores/shortcutStore";
import { usePointerDrag } from "@/hooks/usePointerDrag";
import { useCopiedFlash } from "@/hooks/useCopiedFlash";
import { DragHandle } from "@/components/shared/DragHandle";
import { FormSelect } from "@/components/shared/FormSelect";
import { ToolbarButton } from "@/components/shared/ToolbarButton";
import { ContextMenu, useContextMenu } from "@/components/shared/ContextMenu";
import { FilterInput } from "@/components/shared/ToolbarViewControls";
import { CARD_PANE } from "@/components/shared/paneFrame";
import { toTsv } from "@/lib/database/results";
import { writeClipboard } from "@/utils/clipboard";
import { primaryModifierLabel } from "@/utils/primaryModifier";
import { SchemaExplorer } from "./SchemaExplorer";
import { DatabaseStatusStrip } from "./DatabaseStatusStrip";
import { SqlEditor, runEditorSelection } from "./shared/SqlEditor";
import { ResultsGrid } from "./shared/ResultsGrid";
import { ResultsSummary } from "./shared/ResultsSummary";
import { ResultsOutput, rowLimitLabel } from "./shared/ResultStates";
import { useResultsView } from "./shared/useResultsView";
import { menuItems, resultsExportHeader, useResultsExportChoices } from "./shared/ExportControls";

const EXPLORER_WIDTH = { min: 220, max: 520, step: 16 };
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
  const { t } = useTranslation();

  const explorerDrag = usePointerDrag({
    cursor: "col-resize",
    begin: (e) => ({ x: e.clientX, width: layout.explorerWidth }),
    move: (e, start) => setLayout({ explorerWidth: clamp(start.width + e.clientX - start.x, EXPLORER_WIDTH) }),
  });
  const editorDrag = usePointerDrag({
    cursor: "row-resize",
    begin: () => columnRef.current?.getBoundingClientRect() ?? null,
    move: (e, rect) => {
      if (rect) setLayout({ editorRatio: clamp((e.clientY - rect.top) / rect.height, EDITOR_RATIO) });
    },
  });

  if (!session) return null;

  return (
    <div className="absolute inset-0 flex flex-col bg-(--t-bg-base)">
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
          <div className={`relative flex flex-col shrink-0 min-h-0 ${CARD_PANE}`} style={{ height: `${layout.editorRatio * 100}%` }}>
            <QueryToolbar sessionId={sessionId} session={session} connected={connected} viewRef={viewRef} />
            <SqlEditor sessionId={sessionId} viewRef={viewRef}>
              <RunHint />
            </SqlEditor>
          </div>
          <GapHandle
            axis="y"
            label={t("database.workspace.resizeEditor")}
            drag={editorDrag}
            value={layout.editorRatio}
            range={EDITOR_RATIO}
            defaultValue={DATABASE_LAYOUT_DEFAULT.editorRatio}
            onResize={(editorRatio) => setLayout({ editorRatio })}
          />
          <ResultsPane sessionId={sessionId} session={session} />
        </div>
      </div>
      <DatabaseStatusStrip connection={connection} status={status} running={isRunning(session)} visible={statusBarVisible} />
    </div>
  );
}

function QueryToolbar({ sessionId, session, connected, viewRef }: {
  sessionId: string; session: DbSessionState; connected: boolean; viewRef: MutableRefObject<EditorView | null>;
}) {
  const { t } = useTranslation();
  const runAll = useDatabaseStore((s) => s.runAll);
  const cancel = useDatabaseStore((s) => s.cancel);
  const setRowLimit = useDatabaseStore((s) => s.setRowLimit);
  const running = isRunning(session);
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
        variant={running ? "warning" : "neutral"}
        icon="lucide:square"
        iconSize={16}
        label={t("common.action.cancel")}
        disabled={!running}
        onClick={() => void cancel(sessionId)}
      />
      <FormSelect
        className="ml-auto shrink-0 w-36"
        ariaLabel={t("database.workspace.toolbar.rowLimit")}
        title={t("database.workspace.toolbar.rowLimit")}
        value={String(session.rowLimit)}
        options={ROW_LIMITS.map((n) => ({ value: String(n), label: rowLimitLabel(t, n) }))}
        onChange={(v) => setRowLimit(sessionId, Number(v))}
      />
    </div>
  );
}

function RunHint() {
  const { t } = useTranslation();
  const mod = primaryModifierLabel("Enter");
  const key = (label: string) => (
    <kbd className="font-mono text-[11px] px-1.5 py-0.5 rounded-md bg-(--t-bg-input) text-(--t-text-primary)" style={{ boxShadow: "var(--t-ring)" }}>{label}</kbd>
  );
  return (
    <div className="absolute right-3 bottom-2 z-10 flex items-center gap-3 text-xs pointer-events-none text-(--t-text-dim)" aria-hidden>
      <span className="flex items-center gap-1.5">{key(`${mod} ↵`)}{t("database.workspace.hint.run")}</span>
      <span className="flex items-center gap-1.5">{key(`${mod}+Shift ↵`)}{t("database.workspace.hint.runAll")}</span>
    </div>
  );
}

function ResultsPane({ sessionId, session }: { sessionId: string; session: DbSessionState }) {
  const { t } = useTranslation();
  const setResultsFilter = useDatabaseStore((s) => s.setResultsFilter);
  const searchRef = useRef<HTMLInputElement>(null);
  const filterHint = useShortcutHint("filter");
  const { copied, flash } = useCopiedFlash(1500);
  const exportMenu = useContextMenu();
  const exportChoices = useResultsExportChoices(sessionId);
  const { result, resultsFilter } = session;
  const { indices, kinds } = useResultsView(result, resultsFilter);

  const focusSearch = (e: KeyboardEvent<HTMLDivElement>) => {
    if (!matchShortcut("filter", e.nativeEvent)) return;
    e.preventDefault();
    searchRef.current?.focus();
    searchRef.current?.select();
  };
  const copy = () => {
    if (!result?.columns) return;
    void writeClipboard(toTsv(result.columns, indices.map((i) => result.rows[i]))).then(() => flash());
  };

  return (
    <div className={`flex flex-col flex-1 min-h-0 ${CARD_PANE}`} onKeyDown={focusSearch}>
      {result && (
        <div className="flex items-center gap-2 px-3 py-2 shrink-0 border-b border-b-(--t-border)">
          <ResultsSummary result={result} shown={indices.length} />
          {result.columns && (
            <>
              <div className="ml-auto">
                <FilterInput
                  value={resultsFilter}
                  onChange={(v) => setResultsFilter(sessionId, v)}
                  placeholder={t("database.workspace.results.search")}
                  width={240}
                  hint={filterHint}
                  inputRef={searchRef}
                />
              </div>
              <ToolbarButton
                icon={copied ? "lucide:check" : "lucide:copy"}
                iconSize={14}
                label={copied ? t("database.workspace.results.copied") : t("common.action.copy")}
                title={t("database.workspace.results.copyTip")}
                className="h-7! px-2.5! text-xs!"
                disabled={indices.length === 0}
                onClick={copy}
              />
              <ToolbarButton
                icon="lucide:download"
                iconSize={14}
                label={t("database.export.button")}
                aria-haspopup="menu"
                className="h-7! px-2.5! text-xs!"
                onClick={(e) => exportMenu.openAt(e.currentTarget.getBoundingClientRect())}
              />
              {exportMenu.pos && (
                <ContextMenu
                  pos={exportMenu.pos}
                  onClose={exportMenu.close}
                  header={resultsExportHeader(t, result)}
                  items={menuItems(exportChoices)}
                />
              )}
            </>
          )}
        </div>
      )}
      <ResultsOutput
        sessionId={sessionId}
        session={session}
        bannerClassName="mx-3 mt-3"
        renderRows={(columns, rows) => <ResultsGrid columns={columns} rows={rows} indices={indices} kinds={kinds} query={resultsFilter} />}
      />
    </div>
  );
}
