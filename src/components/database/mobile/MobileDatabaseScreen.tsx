import { Fragment, useEffect, useMemo, useRef, useState, type MutableRefObject, type ReactNode } from "react";
import { Icon } from "@iconify/react";
import { useTranslation } from "react-i18next";
import type { EditorView } from "@codemirror/view";
import { useVirtualizer } from "@tanstack/react-virtual";
import type { Connection } from "@/types";
import type { TFunction } from "i18next";
import type { DbColumn, DbSort, DbTableNode } from "@/services/database";
import {
  ROW_LIMITS, activeDatabase, activeTab, dbKey, hasStagedEdits, isBusy, isRunning, schemaOf, useDatabaseStore, useWorkspaceSession, type DbQueryTab, type DbSessionState,
} from "@/stores/databaseStore";
import { useSessionStore } from "@/stores/sessionStore";
import { useMobileNavStore } from "@/stores/mobileNavStore";
import { useUIStore, type DbResultsLayout } from "@/stores/uiStore";
import { useVisualViewport } from "@/hooks/useVisualViewport";
import { defaultSchemaOf } from "@/lib/database/sql";
import { CARD_TITLE_COLUMNS, cardTitle } from "@/lib/database/results";
import type { ColumnKind } from "@/lib/database/values";
import type { GridRow, RowKey } from "@/lib/database/editing";
import { DATABASE_ENGINE } from "@/lib/database/engines";
import { connectionDisplayName } from "@/utils/connectionDisplayName";
import { formatNumber } from "@/utils/localeFormat";
import { SessionConnectionOverlay } from "@/components/terminal/SessionView";
import { AvatarTile } from "@/components/shared/AvatarTile";
import { EnvironmentPill } from "@/components/shared/HostPill";
import { Pills } from "@/components/shared/Pills";
import { CARD_PANE } from "@/components/shared/paneFrame";
import { tint as tintOf } from "@/components/shared/ListGrid";
import { selectableChipStyle } from "@/components/shared/selectableChip";
import { greyedTapProps } from "@/components/mobile/tapOrExplain";
import { MobileScreenHeader } from "@/components/mobile/MobileScreenHeader";
import { MobileSegmentedButtons } from "@/components/mobile/MobileSegmentedButtons";
import type { DbTableView } from "@/stores/databaseWorkbenchStore";
import { TableDetailsView, useViewActions } from "../shared/TableDetailsView";
import { useTableViewOptions } from "../shared/tableViews";
import MobileFilterBar from "@/components/mobile/MobileFilterBar";
import MobileListRow from "@/components/mobile/MobileListRow";
import MobileSectionHeading from "@/components/mobile/MobileSectionHeading";
import BottomSheet from "@/components/mobile/sheets/BottomSheet";
import { SqlEditor, formatBlock, runEditorSelection } from "../shared/SqlEditor";
import { IconOnlyButton } from "../shared/IconOnlyButton";
import { TabNameEditor } from "../shared/TabNameEditor";
import { ResultsGrid } from "../shared/ResultsGrid";
import { Highlight, StagedCell, stateColor } from "../shared/ResultCell";
import { RowFields } from "../shared/RowFields";
import { RowsSummary, searchPlaceholderKey, useNearEnd, useTableScroll, useWholeRow } from "../shared/tableScroll";
import { ResultsOutput, RunErrorBanner, rowLimitLabel } from "../shared/ResultStates";
import { DatabaseListError, SchemaLoadState, TabDatabaseError } from "../shared/SchemaLoadState";
import { DATABASE_ICON } from "../shared/SchemaTreeRow";
import { objectDetail, objectIcon, objectId, objectLabel, schemaFolders, tableIcon, tableObjectKey, type SchemaObject } from "@/lib/database/schemaObjects";
import { moreDatabases, moreDatabasesText, searchObjects, type MoreDatabases, type ObjectMatch } from "@/lib/database/objectSearch";
import { foundObject, savedObjectText, type SavedObject } from "@/lib/database/savedObjects";
import { estimatedRows } from "@/lib/database/formatRows";
import { useObjectChoices } from "../shared/useObjectChoices";
import { useSavedObjects } from "../shared/useSavedObjects";
import { databaseEntries } from "../shared/databaseEntries";
import { useLoadSchemas } from "../shared/useLoadSchemas";
import { useConnectionBlock, useTabDatabase } from "../shared/useTabDatabase";
import { useResultsView } from "../shared/useResultsView";
import { TableExportStrip, busyReason, resultsExportHeader, useResultsExportChoices, useTableExportChoices, type ActionChoice } from "../shared/ExportControls";
import { useToolChoices, type TableTarget } from "../tools/useToolChoices";
import { ActionSheet } from "./ActionSheet";
import { BAR_BUTTON, BottomBar, ChipButton, ChoiceSheet, explainOr } from "./MobileControls";
import { MobileToolScreen, useToolScreen } from "./MobileToolScreen";
import { TransactionBar, TransactionModeChip } from "./MobileTransaction";
import { MobileFilterChips } from "./MobileFilterChips";
import { QueryHistoryList, SavedQueryList, useTabClose, type QueryFormTarget } from "../shared/QueryLibrary";
import { SavedQueryForm, savedQueryFormTitle } from "../shared/SavedQueryForm";
import { queryTabIcon, queryTabIconClass } from "../shared/queryTabIcon";
import { ChangesPreview, HeldRunPrompt, HintPill, deleteToggle, useResultEditing, useTransientHint, type ResultEditing } from "../shared/useResultEditing";

type View = "tables" | "query" | "results";

const CARD_GAP_PX = 12;

export function MobileDatabaseScreen({ sessionId, connection }: { sessionId: string; connection: Connection }) {
  const { t } = useTranslation();
  const settings = connection.database;
  const engine = settings?.engine ?? "postgres";
  const tab = useSessionStore((s) => s.sessions.find((x) => x.id === sessionId));
  const { session, connected } = useWorkspaceSession(sessionId, engine);
  const pop = useMobileNavStore((s) => s.pop);
  const { keyboardVisible, bottomInset } = useVisualViewport();
  const viewRef = useRef<EditorView | null>(null);
  const [view, setView] = useState<View>("tables");
  const [toolsOpen, setToolsOpen] = useState(false);
  const [browsing, setBrowsing] = useState<string | null | undefined>(undefined);
  const toolChoices = useToolChoices(sessionId, session, !!settings?.read_only, connected, true);
  const { toolTab, leaveTool } = useToolScreen(sessionId, session, () => setView("results"));
  const drafted = !!session && activeTab(session).pendingDraft !== null;
  useEffect(() => {
    if (drafted) setView("query");
  }, [drafted]);

  useEffect(() => {
    if (tab) return;
    const { stack } = useMobileNavStore.getState();
    const top = stack[stack.length - 1];
    if (top?.kind === "database" && top.sessionId === sessionId) pop();
  }, [tab, sessionId, pop]);

  const subtitle = [DATABASE_ENGINE[engine].label, settings?.read_only && t("database.form.readOnly")].filter(Boolean).join(" · ");

  return (
    <div
      data-mobile-database={sessionId}
      className="absolute inset-0 z-30 flex flex-col bg-(--t-bg-base)"
      style={{ paddingBottom: keyboardVisible ? bottomInset : "var(--vt-safe-bottom)" }}
    >
      <MobileScreenHeader title={connectionDisplayName(connection)} subtitle={subtitle} onBack={pop}>
        <span className="flex"><EnvironmentPill environment={settings?.environment} /></span>
        <IconOnlyButton
          icon="lucide:wrench"
          size={20}
          label={t("database.tools.menu")}
          data-mobile-db-tools=""
          aria-haspopup="menu"
          disabled={!session}
          className="w-12 h-12 mr-1 rounded-full text-(--t-text-primary) disabled:opacity-50"
          onClick={() => setToolsOpen(true)}
        />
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
            {view === "tables" && (
              <TablesView
                sessionId={sessionId}
                session={session}
                browsing={browsing}
                onBrowse={setBrowsing}
                connected={connected}
                toolChoices={toolChoices}
                onOpened={setView}
              />
            )}
            {/* Query and Results act on query tabs only; a tool tab is covered by its own screen. */}
            {view === "query" && !toolTab && (
              <QueryView sessionId={sessionId} session={session} connection={connection} viewRef={viewRef} connected={connected} onShowTable={() => setView("results")} />
            )}
            {view === "results" && !toolTab && <ResultsView sessionId={sessionId} session={session} connection={connection} connected={connected} />}
            <HeldRunPrompt sessionId={sessionId} session={session} connection={connection} />
          </>
        )}
      </div>
      {session && toolTab && (
        <MobileToolScreen sessionId={sessionId} session={session} tab={toolTab} connection={connection} connected={connected} onBack={leaveTool} />
      )}
      {toolsOpen && (
        <ActionSheet
          title={t("database.tools.menu")}
          attr="mobile-db-tool-choice"
          choices={session ? toolChoices({ database: browsedDatabase(session, browsing).database }, "any") : []}
          onClose={() => setToolsOpen(false)}
        />
      )}
    </div>
  );
}

function RowSection({ label, rows }: { label: string; rows: [string, ReactNode][] }) {
  return (
    <>
      <MobileSectionHeading label={label} />
      <div className={`mx-4 ${CARD_PANE}`}>
        {rows.map(([key, row], i) => (
          <Fragment key={key}>
            {i > 0 && <div className="h-px mx-4 bg-(--t-border)" />}
            {row}
          </Fragment>
        ))}
      </div>
    </>
  );
}

const objectTile = (icon: string) => <AvatarTile icon={icon} iconSize={20} className="w-10 h-10 rounded-lg" />;

function SearchMoreRow({ more, disabledReason, onSearch }: { more: MoreDatabases; disabledReason?: string; onSearch: () => void }) {
  const { t } = useTranslation();
  const { label, failed } = moreDatabasesText(more, t);
  return (
    <div className={`mx-4 mt-3 ${CARD_PANE}`}>
      <MobileListRow
        attr="mobile-db-search-more"
        id="more"
        leading={objectTile("lucide:search")}
        title={label}
        subtitle={failed}
        disabled={!!disabledReason}
        disabledReason={disabledReason}
        onTap={onSearch}
      />
    </div>
  );
}

/** The database the Tables view browses: the one picked there, else the active tab's. */
function browsedDatabase(session: DbSessionState, browsing: string | null | undefined) {
  const entries = databaseEntries(session.engine, session.databases);
  const wanted = browsing === undefined ? activeDatabase(session) : browsing;
  const entry = entries?.find((e) => e.database === wanted) ?? entries?.[0];
  return { entries, entry, database: entry?.database ?? null };
}

export function TablesView({ sessionId, session, browsing, onBrowse, connected, toolChoices, onOpened }: {
  sessionId: string; session: DbSessionState; browsing: string | null | undefined; onBrowse: (database: string | null) => void;
  connected: boolean; toolChoices: (target?: TableTarget) => ActionChoice[]; onOpened: (view: "query" | "results") => void;
}) {
  const { t } = useTranslation();
  const openTable = useDatabaseStore((s) => s.openTable);
  const exportChoices = useTableExportChoices(sessionId, session, connected);
  const { openTableChoice, objectChoices, pinChoice, savedChoices, openChoice, searchMore } = useObjectChoices(sessionId, connected, onOpened);
  const saved = useSavedObjects(sessionId);
  const [query, setQuery] = useState("");
  const [picked, setPicked] = useState<string | null>(null);
  const [picking, setPicking] = useState<"database" | "schema" | null>(null);
  const [actionsFor, setActionsFor] = useState<DbTableNode | null>(null);
  const [objectActions, setObjectActions] = useState<SchemaObject | null>(null);
  const [savedActions, setSavedActions] = useState<SavedObject | null>(null);
  const { entries, entry, database } = browsedDatabase(session, browsing);
  useLoadSchemas(sessionId, connected, [database]);
  const { tree } = schemaOf(session, database);
  const schemas = tree?.schemas ?? [];
  const schemaName = picked && schemas.some((s) => s.name === picked) ? picked : defaultSchemaOf(session.engine, tree);
  const schema = schemas.find((s) => s.name === schemaName);
  const groups = schemaFolders(schema).filter((f) => f.items.length > 0);
  const tableCount = (kind: "table" | "view") => groups.find((g) => g.kind === kind)?.items.length ?? 0;
  const tables = tableCount("table");
  const views = tableCount("view");
  const searching = query.trim() !== "";
  const { matches, more } = useMemo(
    (): { matches: ObjectMatch[]; more: MoreDatabases | null } =>
      (searching ? { matches: searchObjects(session, query), more: moreDatabases(session) } : { matches: [], more: null }),
    [session.schemas, session.objectNames, session.nameSearch, session.databases, session.engine, session.hostId, searching, query],
  );
  const disconnected = connected ? undefined : t("database.workspace.status.disconnected");

  const refOf = (table: DbTableNode) => ({ schema: schema?.name ?? "", table: table.name });
  const open = (table: DbTableNode, view: DbTableView = "data") => {
    void openTable(sessionId, refOf(table), view, database);
    onOpened("results");
  };

  const objectRow = (o: SchemaObject) => (o.kind === "table" || o.kind === "view" ? (
    <MobileListRow
      attr="mobile-db-table"
      id={`${schema?.name}.${o.node.name}`}
      leading={objectTile(tableIcon(o.node))}
      title={o.node.name}
      subtitle={[
        t("database.mobile.columns", { count: o.node.columns.length, n: formatNumber(o.node.columns.length) }),
        o.node.rows !== null && estimatedRows(o.node.rows, t),
      ].filter(Boolean).join(" · ")}
      onTap={() => open(o.node)}
      onLong={() => setActionsFor(o.node)}
      actionsLabel={t("database.export.tableActions")}
      onActions={() => setActionsFor(o.node)}
    />
  ) : (
    <MobileListRow
      attr="mobile-db-object"
      id={objectId(o)}
      leading={objectTile(objectIcon(o))}
      title={objectLabel(o)}
      subtitle={objectDetail(o, true) ?? undefined}
      onTap={() => setObjectActions(o)}
      onLong={() => setObjectActions(o)}
      actionsLabel={t("database.export.objectActions")}
      onActions={() => setObjectActions(o)}
    />
  ));

  const savedRows = (section: string, items: SavedObject[]): [string, ReactNode][] => items.map((item) => {
    const id = [section, item.key.database, objectId(item.object)].filter((part) => part !== null).join(":");
    const { note, line } = savedObjectText(session, item, t);
    const label = objectLabel(item.object);
    const opening = openChoice(item);
    return [id, (
      <MobileListRow
        attr="mobile-db-saved"
        id={id}
        leading={objectTile(objectIcon(item.object))}
        title={<span className={`truncate ${note ? "italic text-(--t-text-dim)" : ""}`}>{label}</span>}
        name={label}
        subtitle={line}
        onTap={opening.disabledReason ? () => setSavedActions(item) : opening.run}
        onLong={() => setSavedActions(item)}
        actionsLabel={t("database.export.objectActions")}
        onActions={() => setSavedActions(item)}
      />
    )];
  });

  const savedSection = (kind: "pinned" | "recent") =>
    saved[kind].length > 0 && <RowSection label={t(`database.workspace.explorer.${kind}`)} rows={savedRows(kind, saved[kind])} />;

  return (
    <>
      {(entry || schema) && (
        <div className="shrink-0 flex items-center gap-2 px-4 py-2 min-h-12">
          {entry && (
            <ChipButton
              icon={DATABASE_ICON}
              label={entry.name}
              ariaLabel={t("database.workspace.toolbar.database")}
              className="h-8 px-3 rounded-lg max-w-[40%]"
              onClick={() => setPicking("database")}
            />
          )}
          {schema && schemas.length > 1 && (
            <ChipButton
              icon="lucide:layers"
              label={schema.name}
              ariaLabel={t("database.workspace.explorer.label")}
              className={`h-8 px-3 rounded-lg ${entry ? "max-w-[40%]" : "max-w-[60%]"}`}
              onClick={() => setPicking("schema")}
            />
          )}
          {schema && (
            <span className="ml-auto min-w-0 truncate text-xs text-(--t-text-dim) tabular-nums">
              {[
                t("database.mobile.tableCount", { count: tables, n: formatNumber(tables) }),
                views > 0 && t("database.mobile.viewCount", { count: views, n: formatNumber(views) }),
              ].filter(Boolean).join(" · ")}
            </span>
          )}
        </div>
      )}
      <MobileFilterBar
        attr="mobile-db-object-search"
        value={query}
        onChange={setQuery}
        placeholder={t("database.mobile.searchObjects")}
        inset="px-4 pb-2"
      />
      <div data-mobile-db-tables className="flex-1 min-h-0 overflow-y-auto overflow-x-hidden pb-4" style={{ overscrollBehavior: "contain" }}>
        {searching ? (
          <>
            {matches.length > 0
              ? <RowSection label={t("database.mobile.searchResults")} rows={savedRows("results", matches.map((m) => foundObject(m.key, m.object)))} />
              : <div className="px-6 py-10 text-sm text-center text-(--t-text-dim)">{t("database.mobile.noMatches")}</div>}
            {more && <SearchMoreRow more={more} disabledReason={disconnected} onSearch={() => searchMore(more)} />}
          </>
        ) : (
          <>
            {savedSection("pinned")}
            {savedSection("recent")}
            <DatabaseListError sessionId={sessionId} session={session} className="px-4 py-3 text-sm" />
            <SchemaLoadState sessionId={sessionId} session={session} database={database} className="px-4 py-3 text-sm" />
            {schema && groups.length === 0 && (
              <div className="px-6 py-10 text-sm text-center text-(--t-text-dim)">{t("database.mobile.noTables")}</div>
            )}
            {groups.map((g) => <RowSection key={g.kind} label={t(g.labelKey)} rows={g.items.map((o) => [objectId(o), objectRow(o)])} />)}
          </>
        )}
      </div>
      <TableExportStrip sessionId={sessionId} session={session} className="px-4 py-3 border-t border-t-(--t-border) bg-(--t-bg-chrome)" />
      {actionsFor && (
        <ActionSheet
          title={actionsFor.name}
          attr="mobile-db-table-action"
          choices={[
            openTableChoice(refOf(actionsFor), database, actionsFor.kind),
            pinChoice(tableObjectKey(refOf(actionsFor), actionsFor.kind, database)),
            { key: "structure", label: t("database.table.showStructure"), icon: "lucide:list-tree", run: () => open(actionsFor, "structure") },
            { key: "ddl", label: t("database.table.showDdl"), icon: "lucide:code", run: () => open(actionsFor, "ddl") },
            ...exportChoices(refOf(actionsFor), database),
            ...toolChoices({ table: refOf(actionsFor), database }),
          ]}
          onClose={() => setActionsFor(null)}
        />
      )}
      {objectActions && (
        <ActionSheet
          title={objectLabel(objectActions)}
          attr="mobile-db-object-action"
          choices={objectChoices(objectActions, database)}
          onClose={() => setObjectActions(null)}
        />
      )}
      {savedActions && (
        <ActionSheet
          title={objectLabel(savedActions.object)}
          note={savedObjectText(session, savedActions, t).line}
          attr="mobile-db-object-action"
          choices={savedChoices(savedActions)}
          onClose={() => setSavedActions(null)}
        />
      )}
      {picking === "schema" && (
        <ChoiceSheet
          title={t("database.workspace.explorer.label")}
          attr="mobile-db-schema"
          options={schemas.map((s) => ({ value: s.name, label: s.name }))}
          value={schema?.name ?? ""}
          onPick={setPicked}
          onClose={() => setPicking(null)}
        />
      )}
      {picking === "database" && entries && entry && (
        <ChoiceSheet
          title={t("database.workspace.toolbar.database")}
          attr="mobile-db-database"
          options={entries.map((e) => ({ value: dbKey(e.database), label: e.name, sublabel: e.isDefault ? t("database.workspace.explorer.default") : undefined }))}
          value={dbKey(entry.database)}
          onPick={(key) => { onBrowse(entries.find((e) => dbKey(e.database) === key)?.database ?? null); setPicked(null); }}
          onClose={() => setPicking(null)}
        />
      )}
    </>
  );
}

type QuerySheet = "tabs" | "history" | "saved" | "limit" | "database" | "form" | "actions";

function TableTabNote({ sessionId, table, onShow }: { sessionId: string; table: string; onShow: () => void }) {
  const { t } = useTranslation();
  const openTableAsQuery = useDatabaseStore((s) => s.openTableAsQuery);
  const blocked = useConnectionBlock(sessionId);
  return (
    <div data-mobile-db-table-note className={`flex flex-col items-center gap-4 mx-4 mb-4 px-6 py-8 text-center ${CARD_PANE}`}>
      <AvatarTile icon="lucide:table-2" iconSize={22} className="w-12 h-12 rounded-xl" />
      <p className="text-sm text-(--t-text-secondary)">{t("database.table.openAsTable", { table })}</p>
      <div className="flex flex-wrap justify-center gap-2">
        <button
          type="button"
          data-mobile-db-open-as-query
          {...greyedTapProps(blocked, () => void openTableAsQuery(sessionId))}
          className="btn btn-secondary h-11 px-4 rounded-full text-sm flex items-center gap-2 aria-disabled:opacity-50"
        >
          <Icon icon="lucide:file-code" width={18} />
          {t("database.table.openAsQuery")}
        </button>
        <button type="button" className="btn btn-primary h-11 px-4 rounded-full text-sm flex items-center gap-2" onClick={onShow}>
          <Icon icon="lucide:table-2" width={18} />
          {t("database.table.showTable")}
        </button>
      </div>
    </div>
  );
}

export function QueryView({ sessionId, session, connection, viewRef, connected, onShowTable }: {
  sessionId: string;
  session: DbSessionState;
  connection: Connection;
  viewRef: MutableRefObject<EditorView | null>;
  connected: boolean;
  onShowTable: () => void;
}) {
  const { t } = useTranslation();
  const setRowLimit = useDatabaseStore((s) => s.setRowLimit);
  const addTab = useDatabaseStore((s) => s.addTab);
  const formatQuery = useDatabaseStore((s) => s.formatQuery);
  const tabClose = useTabClose(sessionId);
  const [sheet, setSheet] = useState<QuerySheet | null>(null);
  const [form, setForm] = useState<QueryFormTarget>({});
  const [hint, showHint] = useTransientHint();
  const picker = useTabDatabase(sessionId, session);
  const openPicker = explainOr(picker.locked, showHint, () => setSheet("database"));
  const openForm = (target: QueryFormTarget) => { setForm(target); setSheet("form"); };
  const tab = activeTab(session);
  const close = () => setSheet(null);
  const list = { sessionId, session, connection, mobile: true, onOpened: close };

  return (
    <>
      <div className="shrink-0 flex items-center gap-2 px-4 pb-2">
        <ChipButton
          icon={queryTabIcon(tab)}
          iconClassName={queryTabIconClass(tab, "")}
          label={tab.name}
          ariaLabel={t("database.tabs.label")}
          className="h-10 px-3 rounded-full max-w-[55%]"
          shrinks
          onClick={() => setSheet("tabs")}
        />
        <IconOnlyButton {...HEADER_BUTTON} icon="lucide:plus" label={t("database.tabs.new")} data-mobile-db-new-tab="" onClick={() => addTab(sessionId)} />
        <span className="ml-auto" />
        <TransactionModeChip
          sessionId={sessionId}
          session={session}
          readOnly={connection.database?.read_only ?? false}
          connected={connected}
          onLocked={showHint}
        />
        <IconOnlyButton {...HEADER_BUTTON} icon="lucide:history" label={t("database.history.toggle")} data-mobile-db-history="" onClick={() => setSheet("history")} />
        <IconOnlyButton {...HEADER_BUTTON} icon="lucide:bookmark" label={t("database.saved.toggle")} data-mobile-db-saved="" onClick={() => setSheet("saved")} />
      </div>
      <TabDatabaseError sessionId={sessionId} session={session} className={MOBILE_BANNER} onPick={openPicker} />
      {tab.runError && !tab.result && <RunErrorBanner sessionId={sessionId} error={tab.runError} className={MOBILE_BANNER} />}
      {tab.table ? <TableTabNote sessionId={sessionId} table={tab.table.table} onShow={onShowTable} /> : (
        <div className={`flex flex-col flex-1 min-h-0 mx-4 mb-4 ${CARD_PANE}`}>
          <SqlEditor sessionId={sessionId} viewRef={viewRef} fontSize="16px" wrap />
        </div>
      )}
      <TransactionBar sessionId={sessionId} session={session} connected={connected} onLocked={showHint} />
      {!tab.table && (
        <BottomBar gap="gap-3">
          {picker.options && (
            <ChipButton
              icon={picker.unavailable ? "lucide:triangle-alert" : DATABASE_ICON}
              iconClassName={picker.unavailable ? "text-(--t-status-warning)" : undefined}
              label={picker.options.find((o) => o.value === picker.value)?.label ?? ""}
              ariaLabel={t("database.workspace.toolbar.database")}
              className="h-12 px-4 rounded-full max-w-[40%]"
              shrinks
              disabled={!!picker.locked}
              onClick={openPicker}
            />
          )}
          <ChipButton
            label={rowLimitLabel(t, tab.rowLimit)}
            narrowLabel={formatNumber(tab.rowLimit)}
            ariaLabel={t("database.workspace.toolbar.rowLimit")}
            className="h-12 px-4 rounded-full"
            onClick={() => setSheet("limit")}
          />
          <RunButton
            sessionId={sessionId}
            session={session}
            disabled={!connected || isBusy(session)}
            onRun={() => runEditorSelection(sessionId, viewRef.current)}
          />
          <IconOnlyButton
            size={20}
            className="w-12 h-12 rounded-full text-(--t-text-primary)"
            style={HEADER_BUTTON.style}
            icon="lucide:ellipsis-vertical"
            label={t("common.action.moreOptions")}
            aria-haspopup="menu"
            data-mobile-db-query-more=""
            onClick={() => setSheet("actions")}
          />
        </BottomBar>
      )}
      {sheet === "actions" && (
        <ActionSheet
          title={tab.name}
          attr="mobile-db-query-action"
          choices={[
            {
              key: "explain",
              label: t("database.workspace.toolbar.explain"),
              icon: "lucide:list-tree",
              disabledReason: busyReason(t, session, connected),
              run: () => runEditorSelection(sessionId, viewRef.current, "explain"),
            },
            {
              key: "format",
              label: t("database.workspace.toolbar.format"),
              icon: "lucide:wand-sparkles",
              disabledReason: formatBlock(t, tab) ?? undefined,
              run: () => void formatQuery(sessionId),
            },
          ]}
          onClose={close}
        />
      )}
      {sheet === "limit" && (
        <ChoiceSheet
          title={t("database.workspace.toolbar.rowLimit")}
          attr="mobile-db-limit"
          options={ROW_LIMITS.map((n) => ({ value: n as number, label: rowLimitLabel(t, n) }))}
          value={tab.rowLimit}
          onPick={(n) => setRowLimit(sessionId, n)}
          onClose={close}
        />
      )}
      {sheet === "database" && picker.options && (
        <ChoiceSheet
          title={t("database.workspace.toolbar.database")}
          attr="mobile-db-database"
          options={picker.options}
          value={picker.value}
          onPick={picker.pick}
          onClose={close}
        />
      )}
      {sheet === "tabs" && <QueryTabsSheet sessionId={sessionId} session={session} onCloseTab={tabClose.request} onClose={close} />}
      {(sheet === "history" || sheet === "saved") && (
        <BottomSheet title={t(sheet === "history" ? "database.history.toggle" : "database.saved.toggle")} onClose={close}>
          <div className="flex flex-col h-[65vh]">
            {sheet === "history" ? <QueryHistoryList {...list} /> : <SavedQueryList {...list} onForm={openForm} />}
          </div>
        </BottomSheet>
      )}
      {sheet === "form" && (
        <BottomSheet title={savedQueryFormTitle(t, form)} onClose={close}>
          <SavedQueryForm sessionId={sessionId} session={session} connection={connection} target={form} mobile onDone={() => setSheet("saved")} />
        </BottomSheet>
      )}
      {tabClose.confirm}
      <HintPill hint={hint} className="bottom-20" />
    </>
  );
}

const MOBILE_BANNER = "shrink-0 px-4 pb-2 text-sm";

const sortValue = (sort: DbSort | null) => (sort ? `${sort.descending ? "d" : "a"}:${sort.column}` : "");
const parseSort = (value: string): DbSort | null => (value ? { column: value.slice(2), descending: value[0] === "d" } : null);
const sortChoices = (t: TFunction, columns: readonly DbColumn[]) => [
  { value: "", label: t("database.table.noSort") },
  ...columns.flatMap((c) => [false, true].map((descending) => ({
    value: sortValue({ column: c.name, descending }),
    label: c.name,
    sublabel: t(descending ? "database.table.descending" : "database.table.ascending"),
  }))),
];
const HEADER_BUTTON = { size: 18, className: "w-10 h-10 rounded-full text-(--t-text-primary)", style: selectableChipStyle(false) };
const SHEET_BUTTON = { size: 18, className: "w-11 h-11 rounded-full text-(--t-text-dim)" };
const STAGED_ICON_BUTTON = { size: 20, className: "btn btn-secondary w-12 h-12 rounded-full" };

function QueryTabsSheet({ sessionId, session, onCloseTab, onClose }: {
  sessionId: string; session: DbSessionState; onCloseTab: (tab: DbQueryTab) => void; onClose: () => void;
}) {
  const { t } = useTranslation();
  const selectTab = useDatabaseStore((s) => s.selectTab);
  const addTab = useDatabaseStore((s) => s.addTab);
  const [renaming, setRenaming] = useState<string | null>(null);
  return (
    <BottomSheet
      title={t("database.tabs.label")}
      onClose={onClose}
      footer={(
        <div className="px-4 py-3">
          <button
            type="button"
            data-mobile-db-tab-add
            className="btn btn-primary w-full h-12 rounded-full text-sm font-medium flex items-center justify-center gap-2"
            onClick={() => { addTab(sessionId); onClose(); }}
          >
            <Icon icon="lucide:plus" width={18} />
            {t("database.tabs.new")}
          </button>
        </div>
      )}
    >
      {session.tabs.map((tab) => {
        const active = tab.id === session.activeTabId;
        return (
          <div key={tab.id} data-mobile-db-tab={tab.id} className="flex items-center gap-1 rounded-xl" style={active ? { background: "var(--t-bg-card)" } : undefined}>
            {renaming === tab.id ? (
              <div className="flex-1 min-w-0 px-3 py-3.5">
                <TabNameEditor sessionId={sessionId} tab={tab} className="w-full py-1 text-base" onDone={() => setRenaming(null)} />
              </div>
            ) : (
              <button
                type="button"
                aria-current={active || undefined}
                className="flex-1 min-w-0 flex items-center gap-3 px-3 py-3.5 text-left"
                onClick={() => { selectTab(sessionId, tab.id); onClose(); }}
              >
                <Icon icon={queryTabIcon(tab)} width={18} className={`shrink-0 ${queryTabIconClass(tab, active ? "text-(--t-accent)" : "text-(--t-text-dim)")}`} />
                <span className="truncate text-sm font-medium text-(--t-text-primary)">{tab.name}</span>
                {hasStagedEdits(tab) && <span className="shrink-0 w-1.5 h-1.5 rounded-full bg-(--t-status-warning)" aria-label={t("database.tabs.staged")} />}
              </button>
            )}
            <IconOnlyButton {...SHEET_BUTTON} icon="lucide:pencil" label={t("database.tabs.rename")} onClick={() => setRenaming(tab.id)} />
            <IconOnlyButton {...SHEET_BUTTON} icon="lucide:x" label={t("database.tabs.closeTab")} onClick={() => onCloseTab(tab)} />
          </div>
        );
      })}
    </BottomSheet>
  );
}

function RunButton({ sessionId, session, disabled = false, onRun, className = "flex-1 h-12 rounded-full text-base" }: {
  sessionId: string; session: DbSessionState; disabled?: boolean; onRun?: () => void; className?: string;
}) {
  const { t } = useTranslation();
  const cancel = useDatabaseStore((s) => s.cancel);
  const running = isRunning(activeTab(session));
  const action = running
    ? { variant: "btn-warning", icon: "lucide:square", label: t("common.action.cancel"), onClick: () => void cancel(sessionId) }
    : { variant: "btn-primary", icon: "lucide:play", label: t("database.workspace.toolbar.run"), onClick: onRun };
  return (
    <button
      type="button"
      data-mobile-db-run={running ? "cancel" : "run"}
      disabled={!action.onClick || (!running && disabled)}
      className={`btn ${action.variant} flex items-center justify-center gap-2 font-medium ${className}`}
      onClick={action.onClick}
    >
      <Icon icon={action.icon} width={20} />
      {action.label}
    </button>
  );
}

function ResultsView({ sessionId, session, connection, connected }: {
  sessionId: string; session: DbSessionState; connection: Connection; connected: boolean;
}) {
  const { t } = useTranslation();
  const setResultsFilter = useDatabaseStore((s) => s.setResultsFilter);
  const setTableBrowse = useDatabaseStore((s) => s.setTableBrowse);
  const layout = useUIStore((s) => s.mobileDbResultsLayout);
  const setLayout = useUIStore((s) => s.setMobileDbResultsLayout);
  const exportChoices = useResultsExportChoices(sessionId);
  const [exporting, setExporting] = useState(false);
  const tab = activeTab(session);
  const { result, resultsFilter } = tab;
  const { indices, kinds } = useResultsView(result, resultsFilter);
  const editing = useResultEditing(sessionId, session, connection, indices);
  const scroll = useTableScroll(sessionId, tab);
  const wholeRow = useWholeRow(sessionId, tab);
  const [sorting, setSorting] = useState(false);
  const [opened, setOpened] = useState<RowKey | null>(null);
  const [hint, showHint] = useTransientHint();
  const columns = result?.columns;
  const openRow = editing.rows.find((r) => r.key === opened);
  const openWhole = (key: RowKey) => {
    setOpened(key);
    void wholeRow(key).then((why) => why && showHint(why));
  };
  const addRow = explainOr(editing.blocked, showHint, () => setOpened(editing.addRow()));
  const details = tab.table && tab.view !== "data";
  const search = columns && (
    <MobileFilterBar
      attr="mobile-db-results-search"
      value={resultsFilter}
      onChange={(v) => setResultsFilter(sessionId, v)}
      placeholder={t(searchPlaceholderKey(tab))}
      inset="px-4 pt-1 pb-1"
    />
  );

  return (
    <div className="relative flex flex-col flex-1 min-h-0">
      {tab.table && (
        <>
          <TableViewBar sessionId={sessionId} session={session} readOnly={!!connection.database?.read_only} onLocked={showHint} />
          <TabDatabaseError sessionId={sessionId} session={session} className={MOBILE_BANNER} />
        </>
      )}
      {details && <TableDetailsView sessionId={sessionId} session={session} layout="list" header={false} />}
      {!details && (scroll ? <MobileFilterChips key={tab.id} sessionId={sessionId} tab={tab} search={search} /> : search)}
      {!details && result && (
        <div className="shrink-0 flex items-center gap-3 px-4 py-2 min-h-12">
          <RowsSummary sessionId={sessionId} tab={tab} shown={indices.length} className="text-sm text-(--t-text-secondary) tabular-nums" />
          {columns && (
            <div className="ml-auto flex items-center gap-2">
              {scroll && (
                <button
                  type="button"
                  data-mobile-db-sort
                  aria-label={t("database.table.sort")}
                  className="w-9 h-9 shrink-0 flex items-center justify-center rounded-full"
                  style={selectableChipStyle(!!tab.sort)}
                  onClick={() => setSorting(true)}
                >
                  <Icon icon="lucide:arrow-up-down" width={18} />
                </button>
              )}
              <button
                type="button"
                data-mobile-db-add-row
                aria-label={t("database.workspace.edit.addRow")}
                aria-disabled={!!editing.blocked || undefined}
                className="w-12 h-12 -my-2 flex items-center justify-center rounded-full text-(--t-text-primary) aria-disabled:opacity-50"
                onClick={addRow}
              >
                <Icon icon="lucide:plus" width={22} />
              </button>
              <Pills<DbResultsLayout>
                value={layout}
                onChange={setLayout}
                options={[
                  { value: "cards", label: t("database.mobile.cards") },
                  { value: "table", label: t("database.mobile.table") },
                ]}
              />
              <button
                type="button"
                data-mobile-db-export
                aria-haspopup="menu"
                aria-label={t("database.export.button")}
                className="w-9 h-9 shrink-0 flex items-center justify-center rounded-full"
                style={selectableChipStyle(false)}
                onClick={() => setExporting(true)}
              >
                <Icon icon="lucide:download" width={18} />
              </button>
            </div>
          )}
        </div>
      )}
      {!details && (
        <ResultsOutput
          sessionId={sessionId}
          session={session}
          bannerClassName="mx-4 mb-2"
          runningAction={<RunButton sessionId={sessionId} session={session} className="h-12 px-6 rounded-full text-sm" />}
          touch
          renderRows={(columns, rows) => (layout === "cards"
            ? (
              <ResultCards
                columns={columns}
                rows={editing.rows}
                kinds={kinds}
                query={resultsFilter}
                onOpen={openWhole}
                onNearEnd={scroll?.grid.onNearEnd}
                footer={scroll?.grid.footer}
              />
            )
            : (
              <div className={`flex flex-col flex-1 min-h-0 mx-4 mb-4 ${CARD_PANE}`}>
                <ResultsGrid
                  columns={columns}
                  measured={scroll ? scroll.measured(rows) : rows}
                  rows={editing.rows}
                  kinds={kinds}
                  query={resultsFilter}
                  fadeEdges
                  {...scroll?.grid}
                />
              </div>
            ))}
        />
      )}
      {sorting && scroll && columns && (
        <ChoiceSheet
          title={t("database.table.sort")}
          attr="mobile-db-sort"
          options={sortChoices(t, columns)}
          value={sortValue(tab.sort)}
          onPick={(v) => void setTableBrowse(sessionId, { sort: parseSort(v) })}
          onClose={() => setSorting(false)}
        />
      )}
      {exporting && result && (
        <ActionSheet
          {...resultsExportHeader(t, tab, result)}
          attr="mobile-db-export"
          choices={exportChoices}
          onClose={() => setExporting(false)}
        />
      )}
      <TransactionBar sessionId={sessionId} session={session} connected={connected} onLocked={showHint} />
      {(editing.count > 0 || editing.canUndo) && <StagedBar sessionId={sessionId} session={session} editing={editing} />}
      <HintPill hint={hint} className="top-16" />
      {openRow && columns && (
        <RowSheet key={openRow.key} row={openRow} columns={columns} editing={editing} onClose={() => setOpened(null)} />
      )}
      {editing.confirm}
    </div>
  );
}

function TableViewBar({ sessionId, session, readOnly, onLocked }: {
  sessionId: string; session: DbSessionState; readOnly: boolean; onLocked: (reason: string) => void;
}) {
  const setTableView = useDatabaseStore((s) => s.setTableView);
  const tab = activeTab(session);
  const views = useTableViewOptions(session);
  const actions = useViewActions(sessionId, session, true, readOnly);
  const running = isRunning(tab) && tab.view !== "data";
  return (
    <div data-mobile-db-table-views className="shrink-0 flex items-center gap-2 min-h-13 px-4 pt-1 pb-2">
      <Pills
        value={tab.view}
        onChange={(view) => void setTableView(sessionId, view)}
        onLocked={(option) => { if (option.title) onLocked(option.title); }}
        options={views.map(({ value, label, disabled, title }) => ({ value, label, disabled, title }))}
      />
      <span className="ml-auto" />
      {running && <RunButton sessionId={sessionId} session={session} className="h-10 px-4 rounded-full text-sm" />}
      {actions.map((a) => (
        <IconOnlyButton
          key={a.key}
          data-view-action={a.key}
          {...HEADER_BUTTON}
          className={`${HEADER_BUTTON.className} aria-disabled:opacity-40 aria-disabled:text-(--t-text-dim) disabled:opacity-40 disabled:text-(--t-text-dim)`}
          icon={a.icon}
          label={a.label}
          disabled={a.disabled}
          aria-disabled={!!a.reason || undefined}
          onClick={explainOr(a.reason, onLocked, a.onClick)}
        />
      ))}
    </div>
  );
}

function StagedBar({ sessionId, session, editing }: { sessionId: string; session: DbSessionState; editing: ResultEditing }) {
  const { t } = useTranslation();
  const [reviewing, setReviewing] = useState(false);
  const { count, canUndo, dispatch, plan } = editing;
  const { applying } = activeTab(session);
  const idle = count > 0 && !editing.locked;
  return (
    <BottomBar attr="mobile-db-staged" status={editing.countLabel}>
      <IconOnlyButton {...STAGED_ICON_BUTTON} icon="lucide:undo-2" label={t("database.workspace.edit.undo")} disabled={!canUndo || !!editing.locked} onClick={() => dispatch({ type: "undo" })} />
      <IconOnlyButton {...STAGED_ICON_BUTTON} icon="lucide:x" label={t("database.workspace.edit.discard")} disabled={!idle} onClick={() => dispatch({ type: "discard" })} />
      <button type="button" disabled={!idle} className={BAR_BUTTON.secondary} onClick={() => setReviewing(true)}>
        {t("database.workspace.edit.review")}
      </button>
      <button type="button" data-mobile-db-apply disabled={!idle} className={BAR_BUTTON.primary} onClick={editing.apply}>
        {t(applying ? "database.workspace.edit.applying" : "database.workspace.edit.apply")}
      </button>
      {reviewing && plan && count > 0 && (
        <BottomSheet title={editing.reviewTitle} onClose={() => setReviewing(false)}>
          <div className="flex flex-col h-[60vh]">
            <ChangesPreview sessionId={sessionId} session={session} plan={plan} fontSize="16px" bannerClassName="mx-2 my-2" />
          </div>
        </BottomSheet>
      )}
    </BottomBar>
  );
}

function RowSheet({ row, columns, editing, onClose }: { row: GridRow; columns: DbColumn[]; editing: ResultEditing; onClose: () => void }) {
  const { t } = useTranslation();
  const [draft, setDraft] = useState<Record<number, string | null>>({});
  const { blocked } = editing;
  const deleted = row.state === "deleted";
  const toggle = deleteToggle(deleted, false);
  const done = () => {
    if (Object.keys(draft).length) editing.setCells(row, draft);
    onClose();
  };
  const toggleDelete = () => {
    editing.dispatch({ type: "toggleDelete", rows: [row.key] });
    onClose();
  };

  return (
    <BottomSheet
      title={t(row.state === "added" ? "database.workspace.edit.newRow" : "database.workspace.edit.row")}
      onClose={done}
      footer={(
        <div className="flex gap-3 px-4 py-3">
          <button
            type="button"
            data-mobile-db-delete-row
            aria-disabled={!!blocked || undefined}
            className={`btn ${deleted ? "btn-secondary" : "btn-danger"} flex-1 h-12 rounded-full text-sm font-medium flex items-center justify-center gap-2 aria-disabled:opacity-50`}
            onClick={() => (blocked ? undefined : toggleDelete())}
          >
            <Icon icon={toggle.icon} width={18} />
            {t(toggle.label)}
          </button>
          <button type="button" className="btn btn-primary flex-1 h-12 rounded-full text-sm font-medium" onClick={done}>
            {t("database.workspace.edit.done")}
          </button>
        </div>
      )}
    >
      {blocked && <p className="px-2 pt-1 pb-2 text-sm text-(--t-text-dim)">{blocked}</p>}
      <div className="px-2 py-2">
        <RowFields row={row} columns={columns} editing={editing} draft={draft} onChange={(i, v) => setDraft({ ...draft, [i]: v })} touch />
      </div>
    </BottomSheet>
  );
}

function ResultCards({ columns, rows, kinds, query, onOpen, onNearEnd, footer }: {
  columns: DbColumn[]; rows: GridRow[]; kinds: ColumnKind[]; query: string; onOpen: (key: RowKey) => void;
  onNearEnd?: () => void; footer?: ReactNode;
}) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const bodyLines = Math.max(0, columns.length - CARD_TITLE_COLUMNS);
  const virtualizer = useVirtualizer({
    count: rows.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => 64 + bodyLines * 28 + CARD_GAP_PX,
    overscan: 4,
  });
  useNearEnd(virtualizer.range, rows.length, onNearEnd);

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
            <ResultCard columns={columns} row={rows[item.index]} kinds={kinds} query={query} onOpen={onOpen} />
          </div>
        ))}
      </div>
      {footer}
    </div>
  );
}

function ResultCard({ columns, row, kinds, query, onOpen }: {
  columns: DbColumn[]; row: GridRow; kinds: ColumnKind[]; query: string; onOpen: (key: RowKey) => void;
}) {
  const { t } = useTranslation();
  const color = stateColor(row.state);
  const tint = color && tintOf(8, color);
  return (
    <button
      type="button"
      data-mobile-db-card={row.state}
      className={`w-full text-left p-4 rounded-[var(--r-md)] ${row.state === "deleted" ? "line-through" : ""}`}
      style={{
        background: tint ? `linear-gradient(${tint}, ${tint}), var(--t-bg-card)` : "var(--t-bg-card)",
        boxShadow: color ? `var(--t-ring), inset 3px 0 0 ${color}` : "var(--t-ring)",
      }}
      onClick={() => onOpen(row.key)}
    >
      <p className="text-base font-semibold truncate text-(--t-text-bright)">
        <Highlight text={cardTitle(row.cells, { null: t("database.workspace.results.null"), default: t("database.workspace.edit.default") }, row.unset)} query={query} />
      </p>
      {columns.length > CARD_TITLE_COLUMNS && (
        <dl className="mt-2 grid grid-cols-[minmax(0,auto)_minmax(0,1fr)] items-baseline gap-x-4 gap-y-1">
          {columns.slice(CARD_TITLE_COLUMNS).map((c, j) => {
            const i = j + CARD_TITLE_COLUMNS;
            return (
              <Fragment key={i}>
                <dt className="text-sm truncate max-w-[40vw] text-(--t-text-dim)">{c.name}</dt>
                <dd className="min-w-0 flex">
                  <StagedCell row={row} col={i} value={row.cells[i]} kind={kinds[i]} query={query} selected={false} alignNumbers={false} className="flex-1" />
                </dd>
              </Fragment>
            );
          })}
        </dl>
      )}
    </button>
  );
}
