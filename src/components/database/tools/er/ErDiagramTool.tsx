import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import type { DbSchemaSnapshot } from "@/services/database";
import { exportTextFile } from "@/services/saveFile";
import { erId, erNeighbours, erTables, layoutEr, moveNodes, type ErEdge, type ErLayout, type ErNode, type ErPoint } from "@/lib/database/erLayout";
import { pickableSchemas, sideSchema } from "@/lib/database/diffModel";
import { dumpFileName } from "@/lib/database/dumpModel";
import { relatedDatabase, schemaOf, useDatabaseStore } from "@/stores/databaseStore";
import { useDatabaseErStore, useErState } from "@/stores/databaseErStore";
import { busyElsewhere } from "@/stores/databaseToolRun";
import { useCopiedFlash } from "@/hooks/useCopiedFlash";
import { FormSelect } from "@/components/shared/FormSelect";
import { ToolbarButton } from "@/components/shared/ToolbarButton";
import { FilterInput } from "@/components/shared/ToolbarViewControls";
import { findCounter } from "@/components/shared/findCounter";
import { formatNumber } from "@/utils/localeFormat";
import { EmptyNote } from "../../shared/ResultStates";
import { useLoadSchemas } from "../../shared/useLoadSchemas";
import { DesktopOnlyNote, SMALL_BUTTON, ToolSmallButton } from "../shared/ToolFrame";
import { ToolFailed, ToolProgress, percentOf } from "../shared/ToolOutcome";
import { needsDatabase, toolDatabaseName } from "../shared/toolDatabase";
import type { ToolViewProps } from "../ToolTabView";
import { ErCanvas, useErViewport } from "./ErCanvas";
import { ErTablePicker } from "./ErTablePicker";
import { edgeTitles, erSvg, moreText } from "./erSvg";
import { findTables } from "./erFind";
import { useDagre } from "./useDagre";
import { reasonTitle } from "@/components/shared/greyed";

const NO_OFFSETS: ReadonlyMap<string, ErPoint> = new Map();

export function ErDiagramTool(props: ToolViewProps) {
  const { t } = useTranslation();
  if (props.layout === "mobile") return <DesktopOnlyNote data-er-desktop-only text={t("database.tools.er.desktopOnly")} />;
  return <ErDiagram {...props} />;
}

function ErDiagram({ sessionId, session, tab, connection, connected }: ToolViewProps) {
  const { t } = useTranslation();
  const state = useErState(tab.id);
  const store = useDatabaseErStore.getState();
  const openTable = useDatabaseStore((s) => s.openTable);
  const { dagre, error: layoutError, retry: retryLayout } = useDagre();
  const viewport = useErViewport();
  const { centre, fit } = viewport;
  const { copied: exported, flash } = useCopiedFlash(1500);
  useLoadSchemas(sessionId, connected, [tab.database]);

  const { engine } = session;
  const focus = tab.tool?.table ?? null;
  const tree = schemaOf(session, tab.database);
  const pickable = pickableSchemas(engine);
  const schema = pickable ? state.schema ?? sideSchema(tree.tree, engine, focus?.schema ?? null) : null;
  const running = state.phase === "running";
  const blockedKey = !connected ? "database.tools.reason.disconnected"
    : needsDatabase(session, tab) ? "database.dump.blocked.noDatabase"
    : busyElsewhere(session, state.phase) ? "database.dump.blocked.busy"
    : null;
  const blocked = running ? t("database.tools.er.reading") : blockedKey && t(blockedKey);
  const ready = !pickable || !!tree.tree || !!tree.error;

  const load = (which: string | null) => { if (!blocked) void store.load(sessionId, tab.id, tab.database, which); };
  const idle = state.phase === "idle" && !state.summary;
  useEffect(() => {
    if (idle && !blockedKey && ready) void useDatabaseErStore.getState().load(sessionId, tab.id, tab.database, schema);
  }, [idle, blockedKey, ready, sessionId, tab.id, tab.database, schema]);

  const base = useMemo(
    () => (dagre && state.summary && state.selected
      ? layoutEr(dagre, state.summary, { selected: new Set(state.selected), keysOnly: state.keysOnly })
      : null),
    [dagre, state.summary, state.selected, state.keysOnly],
  );
  const dragKey = useMemo(() => ({ summary: state.summary, selected: state.selected }), [state.summary, state.selected]);
  const [drag, setDrag] = useState<{ key: object | null; offsets: ReadonlyMap<string, ErPoint> }>({ key: null, offsets: NO_OFFSETS });
  const offsets = drag.key === dragKey ? drag.offsets : NO_OFFSETS;
  const layout = useMemo(() => base && moveNodes(base, offsets), [base, offsets]);
  const [focused, setFocused] = useState<string | null>(focus && erId(focus.schema, focus.table));
  const [find, setFind] = useState("");

  const framed = useRef<{ base: ErLayout | null; summary: DbSchemaSnapshot | null }>({ base: null, summary: null });
  const reframe = useRef<{ centre: string | null } | null>(null);
  useEffect(() => {
    if (!base || framed.current.base === base) return;
    framed.current.base = base;
    const next = reframe.current;
    reframe.current = null;
    const added = next?.centre && base.nodes.find((n) => n.id === next.centre);
    const focusId = focus && erId(focus.schema, focus.table);
    if (added) centre(added);
    else if (next && base.nodes.length > 0) fit(base);
    else if (framed.current.summary !== state.summary && base.nodes.length > 0) {
      framed.current.summary = state.summary;
      fit(base, focusId && base.nodes.some((n) => n.id === focusId) ? erNeighbours(base.edges, focusId) : undefined);
    }
  }, [base, state.summary, focus, centre, fit]);

  const onMove = useCallback((id: string, dx: number, dy: number) => setDrag((d) => {
    const next = new Map(d.key === dragKey ? d.offsets : NO_OFFSETS);
    const at = next.get(id) ?? { x: 0, y: 0 };
    next.set(id, { x: at.x + dx, y: at.y + dy });
    return { key: dragKey, offsets: next };
  }), [dragKey]);
  const onOpen = useCallback((node: ErNode) => {
    const home = state.summary?.schema ?? node.schema;
    void openTable(sessionId, { schema: node.schema, table: node.table }, "data", relatedDatabase(session, tab.database, home, node.schema));
  }, [openTable, sessionId, session, tab.database, state.summary]);
  const texts = useMemo(() => {
    const titles = base ? edgeTitles(t, base) : new Map<string, string>();
    return { open: t("database.export.openTable"), more: (n: number) => moreText(t, n), edge: (edge: ErEdge) => titles.get(edge.id) ?? "" };
  }, [t, base]);

  const tables = useMemo(() => (state.summary ? erTables(state.summary) : []), [state.summary]);
  const query = find.trim();
  const drawnMatches = (value: string) => (layout ? findTables(layout.nodes, value) : []);
  const shown = drawnMatches(find);
  const all = useMemo(() => findTables(tables, find), [tables, find]);
  const offDiagram = useMemo(() => {
    const drawn = new Set(layout?.nodes.map((n) => n.id));
    return all.filter((item) => !drawn.has(item.id));
  }, [all, layout]);
  const matches = query && all.length > 0 ? new Set(shown.map((n) => n.id)) : null;
  const at = shown.findIndex((n) => n.id === focused);
  const go = (index: number, among: readonly ErNode[] = shown) => {
    if (among.length === 0) return;
    const next = among[((index % among.length) + among.length) % among.length];
    setFocused(next.id);
    centre(next);
  };
  const step = (by: 1 | -1) => go(at < 0 ? (by > 0 ? 0 : -1) : at + by);
  const onFind = (value: string) => {
    setFind(value);
    go(0, drawnMatches(value));
  };
  const onFindKey = (e: KeyboardEvent) => {
    if (e.key === "Enter") step(e.shiftKey ? -1 : 1);
    else if (e.key === "Escape" && find) onFind("");
    else return;
    e.preventDefault();
  };
  const addOffDiagram = () => {
    const first = offDiagram[0];
    if (!first) return;
    reframe.current = { centre: first.id };
    setFocused(first.id);
    store.select(tab.id, offDiagram.map((item) => item.id), true);
  };
  const toggleOnlyMatches = () => {
    reframe.current = { centre: null };
    if (state.narrowed) store.widen(tab.id);
    else store.narrow(tab.id, all.map((item) => item.id));
  };

  const exportSvg = async () => {
    const element = viewport.ref.current;
    if (!layout || !element) return;
    const name = dumpFileName([toolDatabaseName(session, tab, connection), schema, "er"].filter(Boolean).join("-"), new Date(), "svg");
    if (await exportTextFile(name, erSvg(t, layout, { focused, element }))) flash();
  };

  const waiting = running || (!dagre && !layoutError);
  const noDiagram = !layout || layout.nodes.length === 0 ? t(waiting ? "database.tools.er.reading" : "database.tools.er.empty") : null;
  const button = (
    key: string, icon: string, label: string, run: () => void, reason: string | null,
    { compact = true, pressed }: { compact?: boolean; pressed?: boolean } = {},
  ) => (
    <ToolSmallButton data-er-action={key} icon={icon} compact={compact} pressed={pressed} label={label} blocked={reason} onRun={run} />
  );
  const notFound = t("database.tools.er.notFound");
  const pickBlocked = (running ? blocked : state.summary ? null : noDiagram) || null;
  const nothing = !!query && !!state.summary && all.length === 0;
  const noStep = shown.length > 0 ? null : notFound;
  const schemaLabel = t("database.diff.schema");
  const options = tree.tree?.schemas.map((s) => s.name) ?? [];

  const toolbar = (
    <div className="flex flex-wrap items-center gap-2 px-3 py-2 shrink-0 border-b border-b-(--t-border)">
      {pickable && schema !== null && (
        <FormSelect
          compact
          className="w-44"
          title={schemaLabel}
          ariaLabel={schemaLabel}
          disabled={!!blocked}
          tooltip={blocked ?? undefined}
          value={schema}
          options={(options.includes(schema) ? options : [schema, ...options]).map((name) => ({ value: name, label: name }))}
          onChange={(next) => { if (!blocked) void store.setSchema(sessionId, tab.id, tab.database, next); }}
        />
      )}
      <ErTablePicker
        tables={tables}
        selected={state.selected ?? []}
        blocked={pickBlocked}
        actions={{
          select: (ids, on) => store.select(tab.id, ids, on),
          all: () => store.selectAll(tab.id),
          none: () => store.selectNone(tab.id),
          related: () => store.selectRelated(tab.id),
        }}
      />
      <div className="flex" onKeyDown={onFindKey}>
        <FilterInput value={find} onChange={onFind} placeholder={t("database.tools.er.find")} width={168} shortcutId="filter" />
      </div>
      {shown.length > 0 && (
        <span data-er-count className="text-xs tabular-nums text-(--t-text-dim)">
          {findCounter(t, { query, invalid: false, index: at, count: shown.length })}
        </span>
      )}
      {query && (
        <>
          {button("find-prev", "lucide:chevron-up", t("terminal.search.previousMatch"), () => step(-1), noStep)}
          {button("find-next", "lucide:chevron-down", t("terminal.search.nextMatch"), () => step(1), noStep)}
        </>
      )}
      {(query || state.narrowed) && button(
        "only-matches",
        "lucide:filter",
        t("database.tools.er.onlyMatches"),
        toggleOnlyMatches,
        pickBlocked ?? (!state.narrowed && all.length === 0 ? notFound : null),
        { compact: false, pressed: !!state.narrowed },
      )}
      {nothing && <span data-er-not-found className="text-xs text-(--t-status-warning)">{notFound}</span>}
      {offDiagram.length > 0 && button(
        "show-more",
        "lucide:plus",
        t("database.tools.er.showMore", { count: offDiagram.length, n: formatNumber(offDiagram.length) }),
        addOffDiagram,
        pickBlocked,
        { compact: false },
      )}
      <ToolbarButton
        data-er-action="keys"
        icon="lucide:key-round"
        iconSize={14}
        className={SMALL_BUTTON}
        label={t("database.tools.er.keysOnly")}
        pressed={state.keysOnly}
        onClick={() => store.setKeysOnly(tab.id, !state.keysOnly)}
      />
      <span className="flex-1" />
      {button("zoom-out", "lucide:zoom-out", t("database.tools.er.zoomOut"), () => viewport.zoom((k) => k / viewport.step), noDiagram)}
      <button
        type="button"
        data-er-zoom
        aria-label={t("database.tools.er.actualSize")}
        aria-disabled={!!noDiagram || undefined}
        {...reasonTitle(noDiagram, t("database.tools.er.actualSize"))}
        className="h-7 min-w-12 px-1.5 rounded-md text-xs tabular-nums text-(--t-text-secondary) hover:bg-(--t-bg-input) aria-disabled:opacity-50 aria-disabled:cursor-not-allowed"
        onClick={() => { if (!noDiagram) viewport.zoom(() => 1); }}
      >
        {formatNumber(viewport.view.k, { style: "percent", maximumFractionDigits: 0 })}
      </button>
      {button("zoom-in", "lucide:zoom-in", t("database.tools.er.zoomIn"), () => viewport.zoom((k) => k * viewport.step), noDiagram)}
      {button("fit", "lucide:maximize", t("database.tools.er.fit"), () => { if (layout) fit(layout); }, noDiagram)}
      {button("reset", "lucide:layout-grid", t("database.tools.er.reset"), () => {
        setDrag({ key: dragKey, offsets: NO_OFFSETS });
        if (base) fit(base);
      }, noDiagram)}
      {button("export", exported ? "lucide:check" : "lucide:image-down", t(exported ? "database.tools.er.exported" : "database.tools.er.export"), () => void exportSvg(), noDiagram, { compact: false })}
      {button("refresh", "lucide:refresh-cw", t("database.table.refresh"), () => load(schema), blocked)}
    </div>
  );

  const note = running ? "database.tools.er.reading"
    : blockedKey && !state.summary ? blockedKey
    : state.phase === "failed" || layoutError ? null
    : idle || !dagre ? "database.tools.er.reading"
    : "database.tools.er.empty";
  let body: ReactNode = note && <EmptyNote>{t(note)}</EmptyNote>;
  if (layout && layout.nodes.length > 0) {
    body = (
      <ErCanvas
        layout={layout}
        focused={focused}
        matches={matches}
        viewport={viewport}
        label={t("database.tools.er.title")}
        texts={texts}
        onFocus={setFocused}
        onOpen={onOpen}
        onMove={onMove}
      />
    );
  }

  let footer: ReactNode = null;
  if (running) {
    const progress = state.progress;
    footer = (
      <ToolProgress
        percent={progress ? percentOf(progress.objectsDone, progress.objects) : null}
        detail={progress?.current}
        label={t("database.tools.er.progress", { done: formatNumber(progress?.objectsDone ?? 0), total: formatNumber(progress?.objects ?? 0) })}
        onCancel={() => void store.cancel(tab.id)}
      />
    );
  } else if (state.phase === "failed" && state.error) {
    footer = (
      <ToolFailed
        error={state.error}
        cancelled={t("database.tools.er.cancelled")}
        retry={button("retry", "lucide:rotate-ccw", t("database.tools.tryAgain"), () => load(schema), blocked, { compact: false })}
      />
    );
  } else if (layoutError) {
    footer = (
      <ToolFailed
        error={layoutError}
        failure={t("database.tools.er.layoutFailed")}
        retry={button("retry-layout", "lucide:rotate-ccw", t("database.tools.tryAgain"), retryLayout, null, { compact: false })}
      />
    );
  } else if (state.hidden > 0 && state.selected) {
    const total = state.selected.length + state.hidden;
    footer = (
      <span data-er-showing className="text-xs text-(--t-text-dim)">
        {t("database.tools.er.showing", { count: total, shown: formatNumber(state.selected.length), total: formatNumber(total) })}
      </span>
    );
  }

  return (
    <div data-db-er role="region" aria-label={t("database.tools.er.title")} className="flex flex-col flex-1 min-h-0">
      {toolbar}
      <div className="flex flex-col flex-1 min-h-0">{body}</div>
      {footer && <footer className="shrink-0 px-3 py-2 border-t border-t-(--t-border)">{footer}</footer>}
    </div>
  );
}
