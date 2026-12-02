import { Fragment, useEffect, useRef, useState, type MutableRefObject, type ReactNode } from "react";
import { Icon } from "@iconify/react";
import { useTranslation } from "react-i18next";
import type { EditorView } from "@codemirror/view";
import { useVirtualizer } from "@tanstack/react-virtual";
import type { Connection } from "@/types";
import type { DbColumn, DbTableNode, DbValue } from "@/services/database";
import { describeError } from "@/services/backendErrors";
import { ROW_LIMITS, useDatabaseStore, useWorkspaceSession, type DbSessionState } from "@/stores/databaseStore";
import { useSessionStore } from "@/stores/sessionStore";
import { useMobileNavStore } from "@/stores/mobileNavStore";
import { useVisualViewport } from "@/hooks/useVisualViewport";
import { defaultSchemaOf } from "@/lib/database/sql";
import { CARD_TITLE_COLUMNS, cardTitle } from "@/lib/database/results";
import type { ColumnKind } from "@/lib/database/values";
import { DATABASE_ENGINE_LABELS } from "@/utils/connectionType";
import { connectionDisplayName } from "@/utils/connectionDisplayName";
import { formatNumber } from "@/utils/localeFormat";
import { SessionConnectionOverlay } from "@/components/terminal/SessionView";
import { AvatarTile } from "@/components/shared/AvatarTile";
import { ErrorBanner } from "@/components/shared/ErrorBanner";
import { EnvironmentPill } from "@/components/shared/HostPill";
import { Pills } from "@/components/shared/Pills";
import { PANE_FRAME } from "@/components/shared/paneFrame";
import { selectableChipStyle } from "@/components/shared/selectableChip";
import { MobileScreenHeader } from "@/components/mobile/MobileScreenHeader";
import { MobileSegmentedButtons } from "@/components/mobile/MobileSegmentedButtons";
import MobileFilterBar from "@/components/mobile/MobileFilterBar";
import MobileListRow from "@/components/mobile/MobileListRow";
import MobileSectionHeading from "@/components/mobile/MobileSectionHeading";
import BottomSheet from "@/components/mobile/sheets/BottomSheet";
import { SheetActionRow } from "@/components/mobile/sheets/SheetActionRow";
import { SqlEditor, runEditorSelection } from "../shared/SqlEditor";
import { ResultsGrid } from "../shared/ResultsGrid";
import { Highlight, ResultCell } from "../shared/ResultCell";
import { ResultsSummary } from "../shared/ResultsSummary";
import { RunningIndicator, TruncatedNote } from "../shared/ResultStates";
import { SchemaLoadState } from "../shared/SchemaLoadState";
import { TABLE_KINDS, tableIcon } from "../shared/SchemaTreeRow";
import { useResultsView } from "../shared/useResultsView";

type View = "tables" | "query" | "results";
type ResultsLayout = "cards" | "table";

const MOBILE_PANE = `bg-(--t-bg-card) ${PANE_FRAME}`;
const CARD_GAP_PX = 12;

export function MobileDatabaseScreen({ sessionId, connection }: { sessionId: string; connection: Connection }) {
  const { t } = useTranslation();
  const settings = connection.database;
  const engine = settings?.engine ?? "postgres";
  const tab = useSessionStore((s) => s.sessions.find((x) => x.id === sessionId));
  const connected = tab?.status === "connected";
  const session = useWorkspaceSession(sessionId, engine, connected);
  const pop = useMobileNavStore((s) => s.pop);
  const { keyboardVisible, bottomInset } = useVisualViewport();
  const viewRef = useRef<EditorView | null>(null);
  const [view, setView] = useState<View>("tables");

  useEffect(() => {
    if (tab) return;
    const { stack } = useMobileNavStore.getState();
    const top = stack[stack.length - 1];
    if (top?.kind === "database" && top.sessionId === sessionId) pop();
  }, [tab, sessionId, pop]);

  const subtitle = [DATABASE_ENGINE_LABELS[engine], settings?.read_only && t("database.form.readOnly")].filter(Boolean).join(" · ");

  return (
    <div
      data-mobile-database={sessionId}
      className="absolute inset-0 z-30 flex flex-col bg-(--t-bg-base)"
      style={{ paddingBottom: keyboardVisible ? bottomInset : "var(--vt-safe-bottom)" }}
    >
      <MobileScreenHeader title={connectionDisplayName(connection)} subtitle={subtitle} onBack={pop}>
        <span className="flex mr-2"><EnvironmentPill environment={settings?.environment} /></span>
      </MobileScreenHeader>
      <div className="relative flex-1 min-h-0 flex flex-col">
        {tab && <SessionConnectionOverlay session={tab} banner />}
        {session && (
          <>
            <div className="shrink-0 px-4 pt-3 pb-2">
              <MobileSegmentedButtons<View>
                label={t("database.mobile.viewLabel")}
                attr="mobile-db-view"
                value={view}
                onChange={setView}
                options={[
                  { value: "tables", label: t("database.workspace.explorer.tables") },
                  { value: "query", label: t("database.mobile.query") },
                  { value: "results", label: t("database.workspace.results.label") },
                ]}
              />
            </div>
            {view === "tables" && <TablesView sessionId={sessionId} session={session} onOpened={() => setView("results")} />}
            {view === "query" && <QueryView sessionId={sessionId} session={session} viewRef={viewRef} connected={connected} />}
            {view === "results" && <ResultsView sessionId={sessionId} session={session} />}
          </>
        )}
      </div>
    </div>
  );
}

function ChipButton({ icon, label, ariaLabel, className, onClick }: {
  icon?: string; label: string; ariaLabel: string; className: string; onClick: () => void;
}) {
  return (
    <button type="button" aria-haspopup="listbox" aria-label={ariaLabel} className={`shrink-0 flex items-center gap-1.5 text-sm ${className}`} style={selectableChipStyle(false)} onClick={onClick}>
      {icon && <Icon icon={icon} width={16} />}
      <span className="truncate">{label}</span>
      <Icon icon="lucide:chevron-down" width={16} className="shrink-0" />
    </button>
  );
}

function ChoiceSheet<T extends string | number>({ title, attr, options, value, onPick, onClose }: {
  title: string;
  attr: string;
  options: { value: T; label: string }[];
  value: T;
  onPick: (v: T) => void;
  onClose: () => void;
}) {
  return (
    <BottomSheet title={title} onClose={onClose}>
      {options.map((o) => (
        <SheetActionRow
          key={o.value}
          attr={attr}
          it={{
            icon: o.value === value ? "lucide:circle-check" : "lucide:circle",
            label: o.label,
            slug: String(o.value),
            onTap: () => { onPick(o.value); onClose(); },
          }}
        />
      ))}
    </BottomSheet>
  );
}

function TablesView({ sessionId, session, onOpened }: { sessionId: string; session: DbSessionState; onOpened: () => void }) {
  const { t } = useTranslation();
  const openTable = useDatabaseStore((s) => s.openTable);
  const [picked, setPicked] = useState<string | null>(null);
  const [picking, setPicking] = useState(false);
  const schemas = session.schema?.schemas ?? [];
  const schemaName = picked && schemas.some((s) => s.name === picked) ? picked : defaultSchemaOf(session.engine, session.schema);
  const schema = schemas.find((s) => s.name === schemaName);
  const groups = TABLE_KINDS.map((k) => ({ ...k, tables: schema?.tables.filter((tb) => tb.kind === k.kind) ?? [] }));
  const [tables, views] = groups.map((g) => g.tables.length);

  const open = (table: DbTableNode) => {
    void openTable(sessionId, { schema: schema?.name ?? "", table: table.name });
    onOpened();
  };

  return (
    <>
      {schema && (
        <div className="shrink-0 flex items-center gap-2 px-4 py-2 min-h-12">
          {schemas.length > 1 && (
            <ChipButton
              icon="lucide:layers"
              label={schema.name}
              ariaLabel={t("database.workspace.explorer.label")}
              className="h-8 px-3 rounded-lg max-w-[60%]"
              onClick={() => setPicking(true)}
            />
          )}
          <span className="ml-auto text-xs text-(--t-text-dim) tabular-nums">
            {[
              t("database.mobile.tableCount", { count: tables, n: formatNumber(tables) }),
              views > 0 && t("database.mobile.viewCount", { count: views, n: formatNumber(views) }),
            ].filter(Boolean).join(" · ")}
          </span>
        </div>
      )}
      <div data-mobile-db-tables className="flex-1 min-h-0 overflow-y-auto overflow-x-hidden pb-4" style={{ overscrollBehavior: "contain" }}>
        <SchemaLoadState sessionId={sessionId} session={session} className="px-4 py-3 text-sm" />
        {schema && tables + views === 0 && (
          <div className="px-6 py-10 text-sm text-center text-(--t-text-dim)">{t("database.mobile.noTables")}</div>
        )}
        {groups.filter((g) => g.tables.length > 0).map((g) => (
          <Fragment key={g.kind}>
            <MobileSectionHeading label={t(g.labelKey)} />
            <div className={`mx-4 ${MOBILE_PANE}`}>
              {g.tables.map((tb, i) => (
                <Fragment key={tb.name}>
                  {i > 0 && <div className="h-px mx-4 bg-(--t-border)" />}
                  <MobileListRow
                    attr="mobile-db-table"
                    id={`${schema?.name}.${tb.name}`}
                    leading={<AvatarTile icon={tableIcon(tb)} iconSize={20} className="w-10 h-10 rounded-lg" />}
                    title={tb.name}
                    subtitle={t("database.mobile.columns", { count: tb.columns.length, n: formatNumber(tb.columns.length) })}
                    onTap={() => open(tb)}
                  />
                </Fragment>
              ))}
            </div>
          </Fragment>
        ))}
      </div>
      {picking && (
        <ChoiceSheet
          title={t("database.workspace.explorer.label")}
          attr="mobile-db-schema"
          options={schemas.map((s) => ({ value: s.name, label: s.name }))}
          value={schema?.name ?? ""}
          onPick={setPicked}
          onClose={() => setPicking(false)}
        />
      )}
    </>
  );
}

function QueryView({ sessionId, session, viewRef, connected }: {
  sessionId: string; session: DbSessionState; viewRef: MutableRefObject<EditorView | null>; connected: boolean;
}) {
  const { t } = useTranslation();
  const setRowLimit = useDatabaseStore((s) => s.setRowLimit);
  const [picking, setPicking] = useState(false);
  const limitLabel = (n: number) => t("database.workspace.toolbar.limit", { n: formatNumber(n) });

  return (
    <>
      <div className={`flex flex-col flex-1 min-h-0 mx-4 mt-1 mb-4 ${MOBILE_PANE}`}>
        <SqlEditor sessionId={sessionId} viewRef={viewRef} fontSize="16px" wrap />
      </div>
      <div className="shrink-0 flex items-center gap-3 px-4 py-3 border-t" style={{ background: "var(--t-bg-chrome)", borderColor: "var(--t-border)" }}>
        <ChipButton
          label={limitLabel(session.rowLimit)}
          ariaLabel={t("database.workspace.toolbar.rowLimit")}
          className="h-12 px-4 rounded-full"
          onClick={() => setPicking(true)}
        />
        <RunButton sessionId={sessionId} session={session} disabled={!connected} onRun={() => runEditorSelection(sessionId, viewRef.current)} />
      </div>
      {picking && (
        <ChoiceSheet
          title={t("database.workspace.toolbar.rowLimit")}
          attr="mobile-db-limit"
          options={ROW_LIMITS.map((n) => ({ value: n as number, label: limitLabel(n) }))}
          value={session.rowLimit}
          onPick={(n) => setRowLimit(sessionId, n)}
          onClose={() => setPicking(false)}
        />
      )}
    </>
  );
}

function RunButton({ sessionId, session, disabled = false, onRun, className = "flex-1 h-12 rounded-full text-base" }: {
  sessionId: string; session: DbSessionState; disabled?: boolean; onRun?: () => void; className?: string;
}) {
  const { t } = useTranslation();
  const cancel = useDatabaseStore((s) => s.cancel);
  const running = session.status === "running";
  const action = running
    ? { variant: "btn-warning", icon: "lucide:square", label: t("database.workspace.toolbar.cancel"), onClick: () => void cancel(sessionId) }
    : { variant: "btn-primary", icon: "lucide:play", label: t("database.workspace.toolbar.run"), onClick: onRun };
  return (
    <button
      type="button"
      data-mobile-db-run={running ? "cancel" : "run"}
      disabled={!action.onClick || (!running && (disabled || session.status !== "ready"))}
      className={`btn ${action.variant} flex items-center justify-center gap-2 font-medium ${className}`}
      onClick={action.onClick}
    >
      <Icon icon={action.icon} width={20} />
      {action.label}
    </button>
  );
}

function ResultsView({ sessionId, session }: { sessionId: string; session: DbSessionState }) {
  const { t } = useTranslation();
  const setResultsFilter = useDatabaseStore((s) => s.setResultsFilter);
  const dismissRunError = useDatabaseStore((s) => s.dismissRunError);
  const [layout, setLayout] = useState<ResultsLayout>("cards");
  const { result, runError, resultsFilter } = session;
  const { indices, kinds } = useResultsView(result, resultsFilter);
  const columns = result?.columns;

  let body: ReactNode = null;
  if (columns && result) {
    body = layout === "cards"
      ? <ResultCards columns={columns} rows={result.rows} indices={indices} kinds={kinds} query={resultsFilter} />
      : (
        <div className={`flex flex-col flex-1 min-h-0 mx-4 mb-4 ${MOBILE_PANE}`}>
          <ResultsGrid columns={columns} rows={result.rows} indices={indices} kinds={kinds} query={resultsFilter} />
        </div>
      );
  } else if (session.runStartedAt) {
    body = (
      <RunningIndicator startedAt={session.runStartedAt}>
        <RunButton sessionId={sessionId} session={session} className="h-12 px-6 rounded-full text-sm" />
      </RunningIndicator>
    );
  } else if (!result && !runError) {
    body = <div className="flex flex-1 items-center justify-center px-6 text-sm text-center text-(--t-text-dim)">{t("database.workspace.results.empty")}</div>;
  }

  return (
    <>
      {columns && (
        <MobileFilterBar
          attr="mobile-db-results-search"
          value={resultsFilter}
          onChange={(v) => setResultsFilter(sessionId, v)}
          placeholder={t("database.workspace.results.search")}
          inset="px-4 pt-1 pb-1"
        />
      )}
      {result && (
        <div className="shrink-0 flex items-center gap-3 px-4 py-2 min-h-12">
          <ResultsSummary result={result} shown={indices.length} className="text-sm text-(--t-text-secondary) tabular-nums" />
          {columns && (
            <div className="ml-auto">
              <Pills<ResultsLayout>
                value={layout}
                onChange={setLayout}
                options={[
                  { value: "cards", label: t("database.mobile.cards") },
                  { value: "table", label: t("database.mobile.table") },
                ]}
              />
            </div>
          )}
        </div>
      )}
      {runError && <ErrorBanner className="mx-4 mb-2" error={describeError(runError, t)} onDismiss={() => dismissRunError(sessionId)} />}
      {body}
      {result?.summary?.truncated && <TruncatedNote count={result.rows.length} />}
    </>
  );
}

function ResultCards({ columns, rows, indices, kinds, query }: {
  columns: DbColumn[]; rows: DbValue[][]; indices: number[]; kinds: ColumnKind[]; query: string;
}) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const bodyLines = Math.max(0, columns.length - CARD_TITLE_COLUMNS);
  const virtualizer = useVirtualizer({
    count: indices.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => 64 + bodyLines * 28 + CARD_GAP_PX,
    overscan: 4,
  });

  return (
    <div ref={scrollRef} data-mobile-db-cards className="flex-1 min-h-0 overflow-y-auto px-4 pt-1 pb-4" style={{ overscrollBehavior: "contain" }}>
      <div className="relative w-full" style={{ height: virtualizer.getTotalSize() }}>
        {virtualizer.getVirtualItems().map((item) => (
          <div
            key={item.key}
            data-index={item.index}
            ref={virtualizer.measureElement}
            className="absolute left-0 w-full"
            style={{ top: 0, transform: `translateY(${item.start}px)`, paddingBottom: CARD_GAP_PX }}
          >
            <ResultCard columns={columns} row={rows[indices[item.index]]} kinds={kinds} query={query} />
          </div>
        ))}
      </div>
    </div>
  );
}

function ResultCard({ columns, row, kinds, query }: { columns: DbColumn[]; row: DbValue[]; kinds: ColumnKind[]; query: string }) {
  const { t } = useTranslation();
  return (
    <div className="p-4 rounded-[var(--r-md)] bg-(--t-bg-card)" style={{ boxShadow: "var(--t-ring)" }}>
      <p className="text-base font-semibold truncate text-(--t-text-bright)">
        <Highlight text={cardTitle(row, t("database.workspace.results.null"))} query={query} />
      </p>
      {columns.length > CARD_TITLE_COLUMNS && (
        <dl className="mt-2 grid grid-cols-[minmax(0,auto)_minmax(0,1fr)] items-baseline gap-x-4 gap-y-1">
          {columns.slice(CARD_TITLE_COLUMNS).map((c, j) => {
            const i = j + CARD_TITLE_COLUMNS;
            return (
              <Fragment key={i}>
                <dt className="text-sm truncate max-w-[40vw] text-(--t-text-dim)">{c.name}</dt>
                <dd className="min-w-0 flex"><ResultCell value={row[i]} kind={kinds[i]} query={query} alignNumbers={false} /></dd>
              </Fragment>
            );
          })}
        </dl>
      )}
    </div>
  );
}
