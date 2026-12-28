import { memo, useCallback, useEffect, useId, useMemo, useRef, useState, type PointerEvent } from "react";
import { Icon } from "@iconify/react";
import { ER_GEOMETRY, boxTitle, edgePath, erNeighbours, type ErEdge, type ErLayout, type ErNode } from "@/lib/database/erLayout";
import { FOLDER_ICON_COLOR } from "@/lib/conceptIcons";
import { toLayoutPoint, toLayoutPx } from "@/utils/layoutPx";
import { pinchRatio, pinchTarget } from "@/utils/pinchZoom";
import { ER_ARROW, ER_BOX, erBounds, rowIcon, rowLabels, rowMid, titleText, type ErTone } from "./erSvg";

const G = ER_GEOMETRY;
const ZOOM = { min: 0.1, max: 4, step: 1.2 } as const;
const CLICK_SLOP = 3;
const clampZoom = (k: number) => Math.min(ZOOM.max, Math.max(ZOOM.min, k));

export interface ErView { x: number; y: number; k: number }

export function useErViewport() {
  const ref = useRef<HTMLDivElement>(null);
  const [view, setView] = useState<ErView>({ x: 0, y: 0, k: 1 });
  const size = useCallback(() => ({ w: ref.current?.clientWidth ?? 0, h: ref.current?.clientHeight ?? 0 }), []);
  const zoom = useCallback((change: (k: number) => number, at?: { x: number; y: number }) => setView((v) => {
    const k = clampZoom(change(v.k));
    const { w, h } = size();
    const px = at?.x ?? w / 2;
    const py = at?.y ?? h / 2;
    return { k, x: px - ((px - v.x) * k) / v.k, y: py - ((py - v.y) * k) / v.k };
  }), [size]);
  const fit = useCallback((layout: ErLayout, ids?: ReadonlySet<string>) => {
    const { w, h } = size();
    const box = erBounds(layout, ids);
    const k = clampZoom(Math.min(1, w / box.width, h / box.height));
    setView({ k, x: (w - box.width * k) / 2 - box.x * k, y: (h - box.height * k) / 2 - box.y * k });
  }, [size]);
  const centre = useCallback((node: ErNode) => setView((v) => {
    const { w, h } = size();
    return { ...v, x: w / 2 - (node.x + node.width / 2) * v.k, y: h / 2 - (node.y + node.height / 2) * v.k };
  }), [size]);
  const pan = useCallback((dx: number, dy: number) => setView((v) => ({ ...v, x: v.x + dx, y: v.y + dy })), []);
  return { ref, view, zoom, fit, centre, pan, step: ZOOM.step };
}

export type ErViewport = ReturnType<typeof useErViewport>;

type Hover = { node: string } | { edge: string } | null;

interface BoxEvents {
  down: (e: PointerEvent<SVGGElement>, id: string) => void;
  move: (e: PointerEvent<SVGGElement>) => void;
  up: () => void;
  hover: (hover: Hover) => void;
  focus: (id: string) => void;
  open: (node: ErNode) => void;
}

const TONE_CLASS: Record<ErTone, string> = { pk: "", fk: "text-(--t-accent)", plain: "text-(--t-text-dim)" };

const ErBox = memo(function ErBox({ node, focused, match, dim, more, openLabel, events }: {
  node: ErNode; focused: boolean; match: boolean; dim: boolean; more: string; openLabel: string; events: BoxEvents;
}) {
  const accent = focused || match;
  return (
    <g
      data-er-node={node.table}
      data-er-schema={node.schema}
      data-er-stub={node.stub || undefined}
      data-er-focused={focused || undefined}
      data-er-match={match || undefined}
      data-er-dim={dim || undefined}
      transform={`translate(${node.x} ${node.y})`}
      opacity={dim ? 0.35 : 1}
      className="cursor-move transition-opacity"
      onPointerDown={(e) => events.down(e, node.id)}
      onPointerMove={events.move}
      onPointerUp={events.up}
      onPointerCancel={events.up}
      onPointerEnter={() => events.hover({ node: node.id })}
      onPointerLeave={() => events.hover(null)}
      onClick={() => events.focus(node.id)}
      onDoubleClick={() => events.open(node)}
    >
      <title>{boxTitle(node)}</title>
      <rect
        width={node.width}
        height={node.height}
        rx={ER_BOX.radius}
        className={`fill-(--t-bg-card) ${accent ? "stroke-(--t-accent)" : "stroke-(--t-border-hover)"}`}
        strokeWidth={focused ? 1.5 : 1}
        strokeDasharray={node.stub ? "4 3" : undefined}
      />
      <text
        x={ER_BOX.pad}
        y={G.header / 2}
        dominantBaseline="central"
        fontSize={ER_BOX.titleSize}
        fontWeight={600}
        className={focused ? "fill-(--t-accent)" : "fill-(--t-text-primary)"}
      >
        {titleText(node)}
      </text>
      <g
        data-er-open
        role="button"
        aria-label={openLabel}
        transform={`translate(${node.width - ER_BOX.pad - ER_BOX.open} ${(G.header - ER_BOX.open) / 2})`}
        className="cursor-pointer text-(--t-text-dim) hover:text-(--t-accent)"
        onPointerDown={(e) => e.stopPropagation()}
        onClick={(e) => { e.stopPropagation(); events.open(node); }}
      >
        <title>{openLabel}</title>
        <rect width={ER_BOX.open} height={ER_BOX.open} fill="transparent" />
        <Icon icon="lucide:arrow-up-right" width={ER_BOX.open} height={ER_BOX.open} />
      </g>
      {!node.stub && <line x1={0} y1={G.header} x2={node.width} y2={G.header} className="stroke-(--t-border)" />}
      {node.columns.map((column, row) => {
        const y = rowMid(row);
        const { icon, tone } = rowIcon(column);
        const { name, type } = rowLabels(node, column);
        return (
          <g key={column.name} data-er-row={column.name}>
            <g
              transform={`translate(${ER_BOX.pad} ${y - ER_BOX.icon / 2})`}
              className={TONE_CLASS[tone]}
              style={tone === "pk" ? { color: FOLDER_ICON_COLOR } : undefined}
            >
              <Icon icon={icon} width={ER_BOX.icon} height={ER_BOX.icon} />
            </g>
            <text x={ER_BOX.textX} y={y} dominantBaseline="central" fontSize={ER_BOX.nameSize} className="fill-(--t-text-primary)">{name}</text>
            <text
              x={node.width - ER_BOX.pad}
              y={y}
              textAnchor="end"
              dominantBaseline="central"
              fontSize={ER_BOX.typeSize}
              className="font-mono fill-(--t-text-dim)"
            >
              {type}
            </text>
          </g>
        );
      })}
      {node.more > 0 && (
        <text x={ER_BOX.textX} y={rowMid(node.columns.length)} dominantBaseline="central" fontSize={ER_BOX.nameSize} fontStyle="italic" className="fill-(--t-text-dim)">
          {more}
        </text>
      )}
    </g>
  );
});

function ErLine({ layout, edge, lit, dim, title, marker, onHover }: {
  layout: ErLayout; edge: ErEdge; lit: boolean; dim: boolean; title: string; marker: string; onHover: (hover: Hover) => void;
}) {
  const d = edgePath(layout, edge);
  return (
    <g
      data-er-edge={edge.name ?? ""}
      data-er-lit={lit || undefined}
      data-er-dim={dim || undefined}
      opacity={dim ? 0.2 : 1}
      className="transition-opacity"
      onPointerEnter={() => onHover({ edge: edge.id })}
      onPointerLeave={() => onHover(null)}
    >
      <title>{title}</title>
      <path d={d} fill="none" stroke="transparent" strokeWidth={10} />
      <path
        d={d}
        fill="none"
        className={lit ? "stroke-(--t-accent)" : "stroke-(--t-text-muted)"}
        strokeWidth={lit ? 2 : 1.25}
        strokeDasharray={edge.optional ? "5 4" : undefined}
        markerEnd={`url(#${marker})`}
      />
    </g>
  );
}

export function ErCanvas({ layout, focused, matches, viewport, label, texts, onFocus, onOpen, onMove }: {
  layout: ErLayout;
  focused: string | null;
  matches: ReadonlySet<string> | null;
  viewport: ErViewport;
  label: string;
  texts: { open: string; more: (n: number) => string; edge: (edge: ErEdge) => string };
  onFocus: (id: string) => void;
  onOpen: (node: ErNode) => void;
  onMove: (id: string, dx: number, dy: number) => void;
}) {
  const { ref, view, zoom, fit, pan, step } = viewport;
  const [hover, setHover] = useState<Hover>(null);
  const uid = useId().replace(/[^\w-]/g, "");
  const marker = { base: `er-arrow-${uid}`, lit: `er-arrow-lit-${uid}` };
  const panning = useRef<{ x: number; y: number } | null>(null);
  const dragging = useRef<{ id: string; x: number; y: number; startX: number; startY: number } | null>(null);
  const dragged = useRef(false);
  const scale = useRef(view.k);
  useEffect(() => { scale.current = view.k; }, [view.k]);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    let pinched: number | null = null;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      if (!(e.ctrlKey || e.metaKey)) pan(-e.deltaX, -e.deltaY);
      else if (pinched === null) zoom((k) => k * pinchRatio(e), toLayoutPoint(el, e));
    };
    // WKWebView reports a trackpad pinch as gesture events with a running scale, not as ctrl+wheel.
    const onGesture = (e: Event) => {
      e.preventDefault();
      const gesture = e as Event & { scale: number; clientX: number; clientY: number };
      if (e.type === "gestureend") pinched = null;
      else if (e.type === "gesturestart" || pinched === null) pinched = 1;
      else if (gesture.scale > 0) {
        const ratio = gesture.scale / pinched;
        pinched = gesture.scale;
        zoom((k) => k * ratio, toLayoutPoint(el, gesture));
      }
    };
    const listeners: [string, (e: Event) => void][] = [
      ["wheel", onWheel as (e: Event) => void], ["gesturestart", onGesture], ["gesturechange", onGesture], ["gestureend", onGesture],
    ];
    for (const [type, listener] of listeners) el.addEventListener(type, listener, { passive: false });
    return () => { for (const [type, listener] of listeners) el.removeEventListener(type, listener); };
  }, [ref, zoom, pan]);

  const events = useMemo<BoxEvents>(() => ({
    down: (e, id) => {
      if (e.button !== 0) return;
      e.stopPropagation();
      dragging.current = { id, x: e.clientX, y: e.clientY, startX: e.clientX, startY: e.clientY };
      dragged.current = false;
      e.currentTarget.setPointerCapture(e.pointerId);
    },
    move: (e) => {
      const drag = dragging.current;
      if (!drag) return;
      onMove(drag.id, toLayoutPx(e.clientX - drag.x) / scale.current, toLayoutPx(e.clientY - drag.y) / scale.current);
      dragging.current = { ...drag, x: e.clientX, y: e.clientY };
      if (Math.hypot(e.clientX - drag.startX, e.clientY - drag.startY) > CLICK_SLOP) dragged.current = true;
    },
    up: () => { dragging.current = null; },
    hover: setHover,
    focus: (id) => {
      if (dragged.current) dragged.current = false;
      else onFocus(id);
    },
    open: onOpen,
  }), [onMove, onFocus, onOpen]);

  const hoverNode = hover && "node" in hover ? hover.node : null;
  const litEdge = (edge: ErEdge) => !!hover && ("edge" in hover ? hover.edge === edge.id : edge.from === hover.node || edge.to === hover.node);
  const near = useMemo(() => (hoverNode ? erNeighbours(layout.edges, hoverNode) : null), [hoverNode, layout.edges]);
  const edges = [...layout.edges].sort((a, b) => Number(litEdge(a)) - Number(litEdge(b)));

  return (
    <div
      ref={ref}
      data-er-canvas
      {...pinchTarget}
      role="application"
      aria-label={label}
      tabIndex={0}
      className="relative flex-1 min-h-0 overflow-hidden outline-none cursor-grab active:cursor-grabbing bg-(--t-bg-base) touch-none"
      onPointerDown={(e) => {
        if (e.button !== 0) return;
        panning.current = { x: e.clientX, y: e.clientY };
        e.currentTarget.setPointerCapture(e.pointerId);
      }}
      onPointerMove={(e) => {
        const from = panning.current;
        if (!from) return;
        pan(toLayoutPx(e.clientX - from.x), toLayoutPx(e.clientY - from.y));
        panning.current = { x: e.clientX, y: e.clientY };
      }}
      onPointerUp={() => { panning.current = null; }}
      onPointerCancel={() => { panning.current = null; }}
      onKeyDown={(e) => {
        if (e.ctrlKey || e.metaKey || e.altKey) return;
        if (e.key === "+" || e.key === "=") zoom((k) => k * step);
        else if (e.key === "-") zoom((k) => k / step);
        else if (e.key === "0") fit(layout);
        else return;
        e.preventDefault();
      }}
    >
      <svg className="absolute inset-0 w-full h-full select-none">
        <defs>
          {([["base", "fill-(--t-text-muted)"], ["lit", "fill-(--t-accent)"]] as const).map(([key, fill]) => (
            <marker
              key={key}
              id={marker[key]}
              viewBox={ER_ARROW.viewBox}
              refX={ER_ARROW.refX}
              refY={ER_ARROW.refY}
              markerWidth={ER_ARROW.size}
              markerHeight={ER_ARROW.size}
              orient="auto-start-reverse"
            >
              <path d={ER_ARROW.path} className={fill} />
            </marker>
          ))}
        </defs>
        <g transform={`translate(${view.x} ${view.y}) scale(${view.k})`}>
          {edges.map((edge) => {
            const lit = litEdge(edge);
            return (
              <ErLine
                key={edge.id}
                layout={layout}
                edge={edge}
                lit={lit}
                dim={hover ? !lit : !!matches && !matches.has(edge.from) && !matches.has(edge.to)}
                title={texts.edge(edge)}
                marker={lit ? marker.lit : marker.base}
                onHover={setHover}
              />
            );
          })}
          {layout.nodes.map((node) => (
            <ErBox
              key={node.id}
              node={node}
              focused={node.id === focused}
              match={!!matches?.has(node.id)}
              dim={hover ? !!near && !near.has(node.id) : !!matches && !matches.has(node.id)}
              more={texts.more(node.more)}
              openLabel={texts.open}
              events={events}
            />
          ))}
        </g>
      </svg>
    </div>
  );
}
