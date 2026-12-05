import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Icon } from "@iconify/react";
import { useTranslation } from "react-i18next";
import type { DbSchemaSnapshot } from "@/services/database";
import { exportTextFile } from "@/services/saveFile";
import { erId, layoutEr, type ErEdge, type ErLayout, type ErNode } from "@/lib/database/erLayout";
import { pickableSchemas, sideSchema } from "@/lib/database/diffModel";
import { dumpFileName } from "@/lib/database/dumpModel";
import { relatedDatabase, schemaOf, useDatabaseStore } from "@/stores/databaseStore";
import { useDatabaseErStore, useErState } from "@/stores/databaseErStore";
import { busyElsewhere } from "@/stores/databaseToolRun";
import { useCopiedFlash } from "@/hooks/useCopiedFlash";
import { FormSelect } from "@/components/shared/FormSelect";
import { ToolbarButton } from "@/components/shared/ToolbarButton";
import { FilterInput } from "@/components/shared/ToolbarViewControls";
import { formatNumber } from "@/utils/localeFormat";
import { EmptyNote } from "../../shared/ResultStates";
import { useLoadSchemas } from "../../shared/useLoadSchemas";
import { SMALL_BUTTON, ToolRunButton } from "../shared/ToolFrame";
import { ToolFailed, ToolProgress, percentOf } from "../shared/ToolOutcome";
import { needsDatabase, toolDatabaseName } from "../shared/toolDatabase";
import type { ToolViewProps } from "../ToolTabView";
import { ErCanvas, moveNodes, useErViewport, type Offset } from "./ErCanvas";
import { ErTablePicker } from "./ErTablePicker";
import { edgeTitle, erSvg } from "./erSvg";

type Dagre = typeof import("@dagrejs/dagre");

const NO_OFFSETS: ReadonlyMap<string, Offset> = new Map();

function useDagre() {
  const [dagre, setDagre] = useState<Dagre | null>(null);
  useEffect(() => {
    let live = true;
    void import("@dagrejs/dagre").then((module) => { if (live) setDagre(module); });
    return () => { live = false; };
  }, []);
  return dagre;
}

function findNode(layout: ErLayout | null, query: string): ErNode | null {
  const needle = query.trim().toLowerCase();
  if (!layout || !needle) return null;
  const name = (node: ErNode) => node.table.toLowerCase();
  return layout.nodes.find((node) => name(node) === needle)
    ?? layout.nodes.find((node) => name(node).startsWith(needle))
    ?? layout.nodes.find((node) => name(node).includes(needle))
    ?? null;
}

export function ErDiagramTool(props: ToolViewProps) {
  const { t } = useTranslation();
  if (props.layout === "mobile") {
    return (
      <div data-er-desktop-only className="flex flex-1 flex-col items-center justify-center gap-3 px-6 text-center">
        <Icon icon="lucide:monitor" width={28} className="text-(--t-text-dim)" />
        <p className="text-sm text-(--t-text-secondary)">{t("database.tools.er.desktopOnly")}</p>
      </div>
    );
  }
  return <ErDiagram {...props} />;
}

function ErDiagram({ sessionId, session, tab, connection, connected }: ToolViewProps) {
  const { t } = useTranslation();
  const state = useErState(tab.id);
  const store = useDatabaseErStore.getState();
  const openTable = useDatabaseStore((s) => s.openTable);
  const dagre = useDagre();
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
  const [drag, setDrag] = useState<{ base: ErLayout | null; offsets: ReadonlyMap<string, Offset> }>({ base: null, offsets: NO_OFFSETS });
  const offsets = drag.base === base ? drag.offsets : NO_OFFSETS;
  const layout = useMemo(() => base && moveNodes(base, offsets), [base, offsets]);
  const [focused, setFocused] = useState<string | null>(focus && erId(focus.schema, focus.table));
  const [find, setFind] = useState("");

  const framed = useRef<{ base: ErLayout | null; summary: DbSchemaSnapshot | null }>({ base: null, summary: null });
  useEffect(() => {
    if (!base || framed.current.base === base) return;
    const first = framed.current.summary !== state.summary;
    framed.current = { base, summary: state.summary };
    const node = first && focus ? base.nodes.find((n) => n.id === erId(focus.schema, focus.table)) : undefined;
    if (node) centre(node);
    else fit(base);
  }, [base, state.summary, focus, centre, fit]);

  const onMove = useCallback((id: string, dx: number, dy: number) => setDrag((d) => {
    const next = new Map(d.base === base ? d.offsets : NO_OFFSETS);
    const at = next.get(id) ?? { x: 0, y: 0 };
    next.set(id, { x: at.x + dx, y: at.y + dy });
    return { base, offsets: next };
  }), [base]);
  const onOpen = useCallback((node: ErNode) => {
    const home = state.summary?.schema ?? node.schema;
    void openTable(sessionId, { schema: node.schema, table: node.table }, "data", relatedDatabase(session, tab.database, home, node.schema));
  }, [openTable, sessionId, session, tab.database, state.summary]);
  const texts = useMemo(() => ({
    open: t("database.export.openTable"),
    more: (n: number) => t("database.tools.er.more", { n: formatNumber(n) }),
    edge: (edge: ErEdge) => (layout ? edgeTitle(t, layout, edge) : ""),
  }), [t, layout]);

  const onFind = (query: string) => {
    setFind(query);
    const hit = findNode(layout, query);
    if (!hit) return;
    setFocused(hit.id);
    centre(hit);
  };
  const missing = !!find.trim() && !!layout && !findNode(layout, find);

  const exportSvg = async () => {
    const element = viewport.ref.current;
    if (!layout || !element) return;
    const name = dumpFileName([toolDatabaseName(session, tab, connection), schema, "er"].filter(Boolean).join("-"), new Date(), "svg");
    if (await exportTextFile(name, erSvg(t, layout, { focused, element }))) flash();
  };

  const noDiagram = !layout || layout.nodes.length === 0 ? t(running ? "database.tools.er.reading" : "database.tools.er.empty") : null;
  const button = (key: string, icon: string, label: string, run: () => void, reason: string | null, compact = true) => (
    <ToolRunButton
      data-er-action={key}
      variant="neutral"
      icon={icon}
      iconSize={14}
      className={SMALL_BUTTON}
      compact={compact}
      label={label}
      blocked={reason}
      mobile={false}
      onRun={run}
    />
  );
  const schemaLabel = t("database.diff.schema");
  const options = tree.tree?.schemas.map((s) => s.name) ?? [];

  const toolbar = (
    <div className="flex flex-wrap items-center gap-2 px-3 py-2 shrink-0 border-b border-b-(--t-border)">
      {pickable && schema !== null && (
        <FormSelect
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
        snapshot={state.summary}
        selected={state.selected ?? []}
        blocked={running ? blocked : state.summary ? null : noDiagram}
        actions={{
          select: (ids, on) => store.select(tab.id, ids, on),
          all: () => store.selectAll(tab.id),
          none: () => store.selectNone(tab.id),
          related: () => store.selectRelated(tab.id),
        }}
      />
      <FilterInput value={find} onChange={onFind} placeholder={t("database.tools.er.find")} width={168} shortcutId="filter" />
      {missing && <span data-er-not-found className="text-xs text-(--t-status-warning)">{t("database.tools.er.notFound")}</span>}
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
        title={t("database.tools.er.actualSize")}
        className="h-7 min-w-12 px-1.5 rounded-md text-xs tabular-nums text-(--t-text-secondary) hover:bg-(--t-bg-input)"
        onClick={() => viewport.zoom(() => 1)}
      >
        {formatNumber(viewport.view.k, { style: "percent", maximumFractionDigits: 0 })}
      </button>
      {button("zoom-in", "lucide:zoom-in", t("database.tools.er.zoomIn"), () => viewport.zoom((k) => k * viewport.step), noDiagram)}
      {button("fit", "lucide:maximize", t("database.tools.er.fit"), () => { if (layout) fit(layout); }, noDiagram)}
      {button("reset", "lucide:layout-grid", t("database.tools.er.reset"), () => {
        setDrag({ base, offsets: NO_OFFSETS });
        if (base) fit(base);
      }, noDiagram)}
      {button("export", exported ? "lucide:check" : "lucide:image-down", t(exported ? "database.tools.er.exported" : "database.tools.er.export"), () => void exportSvg(), noDiagram, false)}
      {button("refresh", "lucide:refresh-cw", t("database.table.refresh"), () => load(schema), blocked)}
    </div>
  );

  const note = running || (idle && !blockedKey) ? "database.tools.er.reading"
    : blockedKey && !state.summary ? blockedKey
    : state.phase === "failed" ? null
    : "database.tools.er.empty";
  let body: ReactNode = note && <EmptyNote>{t(note)}</EmptyNote>;
  if (layout && layout.nodes.length > 0) {
    body = (
      <ErCanvas
        layout={layout}
        focused={focused}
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
        retry={button("retry", "lucide:rotate-ccw", t("database.tools.tryAgain"), () => load(schema), blocked, false)}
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
