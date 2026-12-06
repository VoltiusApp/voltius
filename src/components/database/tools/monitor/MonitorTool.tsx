import { useMemo, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import type { DbActivityNote, DbServerSession } from "@/services/database";
import { describeError } from "@/services/backendErrors";
import { filterLocks, filterSessions, sortSessions, summarize, type MonitorPrefs, type MonitorView } from "@/lib/database/monitorModel";
import { useDatabaseMonitorStore, useMonitor } from "@/stores/databaseMonitorStore";
import { ToolbarButton } from "@/components/shared/ToolbarButton";
import { EmptyNote } from "../../shared/ResultStates";
import { SMALL_BUTTON, ToolNote } from "../shared/ToolFrame";
import { ToolFailed } from "../shared/ToolOutcome";
import type { ToolViewProps } from "../ToolTabView";
import { M } from "./monitorParts";
import { SessionList, SessionSheet, SessionsTable, stateLabel, type OnEnd } from "./MonitorSessions";
import { LockList, LocksTable } from "./MonitorLocks";
import { DesktopToolbar, MobileToolbar, MonitorOptionsSheet } from "./MonitorToolbar";
import { EndSessionConfirm, type EndRequest } from "./EndSessionConfirm";

const LOCK_NOTES = new Set<DbActivityNote["kind"]>(["locksUnavailable", "locksSummaryOnly", "lockNamesCurrentDatabase"]);

const noteView = (note: DbActivityNote): MonitorView => (LOCK_NOTES.has(note.kind) ? "locks" : "sessions");

const noteText = (t: TFunction, note: DbActivityNote) => t(`${M}.note.${note.kind}`, { ...note });

export function MonitorTool({ sessionId, session, tab, connection, connected, layout }: ToolViewProps) {
  const { t } = useTranslation();
  const { state, prefs } = useMonitor(sessionId, tab.id);
  const setPrefs = useDatabaseMonitorStore((s) => s.setPrefs);
  const refresh = useDatabaseMonitorStore((s) => s.refresh);
  const end = useDatabaseMonitorStore((s) => s.end);
  const [selected, setSelected] = useState<number | null>(null);
  const [ending, setEnding] = useState<EndRequest | null>(null);
  const [options, setOptions] = useState(false);
  const mobile = layout === "mobile";
  const readOnly = !!connection.database?.read_only;
  const ctx = useMemo(() => ({ engine: session.engine, readOnly, connected }), [session.engine, readOnly, connected]);
  const { activity } = state;
  const label = useMemo(() => stateLabel(t), [t]);
  const all = useMemo(() => activity?.sessions ?? [], [activity]);
  const listed = useMemo(() => new Set(all.map((r) => r.id)), [all]);
  const rows = useMemo(() => sortSessions(filterSessions(all, prefs, label)), [all, prefs, label]);
  const locks = useMemo(() => filterLocks(activity?.locks ?? [], prefs.filter), [activity, prefs.filter]);
  const summary = useMemo(() => summarize(all), [all]);
  const queryHidden = !!activity?.notes.some((n) => n.kind === "queryTextHidden");
  const narrowed = prefs.filter.trim() !== "" || prefs.hideIdle;
  const refreshBlocked = connected ? null : t("database.tools.reason.disconnected");

  const change = (c: Partial<MonitorPrefs>) => setPrefs(sessionId, tab.id, c);
  const doRefresh = () => {
    if (!refreshBlocked) void refresh(tab.id);
  };
  const onEnd: OnEnd = (row, mode) => {
    setSelected(null);
    setEnding({ row, mode });
  };
  const jump = (id: number) => {
    setSelected(id);
    if (mobile) return;
    if (!rows.some((r) => r.id === id)) change({ view: "sessions", filter: "", hideIdle: false });
    else if (prefs.view !== "sessions") change({ view: "sessions" });
  };

  const common = { listed, onJump: jump };
  let body: ReactNode;
  if (!activity) {
    body = state.error ? (
      <div data-monitor-failed className="p-4">
        <ToolFailed
          error={state.error}
          retry={<ToolbarButton icon="lucide:rotate-ccw" iconSize={14} label={t("database.tools.tryAgain")} className={SMALL_BUTTON} onClick={doRefresh} />}
        />
      </div>
    ) : <EmptyNote>{t(`${M}.loading`)}</EmptyNote>;
  } else if (prefs.view === "sessions") {
    const sessions = { ...common, rows, ctx, queryHidden, onEnd, empty: t(`${M}.empty.${narrowed ? "sessionsFiltered" : "sessions"}`) };
    body = mobile
      ? <SessionList {...sessions} onOpen={setSelected} />
      : <SessionsTable {...sessions} selected={selected} onSelect={setSelected} />;
  } else {
    const lockProps = { ...common, locks, empty: t(`${M}.empty.${prefs.filter.trim() ? "locksFiltered" : "locks"}`) };
    body = mobile ? <LockList {...lockProps} /> : <LocksTable {...lockProps} />;
  }

  const toolbar = {
    prefs,
    counts: { sessions: rows.length, locks: locks.length },
    summary,
    updatedAt: state.updatedAt,
    loading: state.loading,
    refreshBlocked,
    onChange: change,
    onRefresh: doRefresh,
  };
  const live = mobile && selected !== null ? all.find((r) => r.id === selected) : undefined;
  const [seen, setSeen] = useState<DbServerSession | null>(null);
  if (live && live !== seen) setSeen(live);
  const sheetRow = live ?? (mobile && seen?.id === selected ? seen : undefined);

  return (
    <div
      data-db-monitor
      data-monitor-layout={layout}
      role="region"
      aria-label={t(`${M}.title`)}
      tabIndex={-1}
      className="flex flex-col flex-1 min-h-0 outline-hidden"
      onKeyDown={(e) => {
        if (mobile || e.key !== "F5") return;
        e.preventDefault();
        doRefresh();
      }}
    >
      {mobile ? <MobileToolbar {...toolbar} onOptions={() => setOptions(true)} /> : <DesktopToolbar {...toolbar} />}
      {activity && state.error && (
        <ToolNote warn role="alert" data-monitor-error="">{t(`${M}.refreshFailed`, { error: describeError(state.error, t) })}</ToolNote>
      )}
      {activity?.notes.filter((n) => noteView(n) === prefs.view).map((n) => (
        <ToolNote key={n.kind} data-monitor-note={n.kind}>{noteText(t, n)}</ToolNote>
      ))}
      <div className="flex flex-col flex-1 min-h-0">{body}</div>
      {sheetRow && (
        <SessionSheet row={sheetRow} ended={!live} listed={listed} ctx={ctx} queryHidden={queryHidden} onJump={setSelected} onEnd={onEnd} onClose={() => setSelected(null)} />
      )}
      {options && (
        <MonitorOptionsSheet
          prefs={prefs}
          updatedAt={state.updatedAt}
          refreshBlocked={refreshBlocked}
          onChange={change}
          onRefresh={doRefresh}
          onClose={() => setOptions(false)}
        />
      )}
      {ending && (
        <EndSessionConfirm
          request={ending}
          connection={connection}
          queryHidden={queryHidden}
          end={() => end(tab.id, ending.row, ending.mode, ctx)}
          onClose={() => setEnding(null)}
        />
      )}
    </div>
  );
}
