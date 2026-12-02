// SVG canvas of the ER diagram: drag to pan, wheel to zoom at the cursor,
// hover a table to highlight its relations, click (or Enter) to open it.
import { forwardRef, useEffect, useImperativeHandle, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { ErEdge, ErNode } from "@/lib/database/schemaDiff";
import { ER_COLORS } from "./erColors";
import {
  centerOn, columnRows, edgePath, fitView, HEADER_H, neighbourhood, panBy, standaloneSvg,
  zoomAt, ZOOM_STEP, type Size, type ViewTransform,
} from "./erView";

export interface ErLayout {
  nodes: ErNode[];
  edges: ErEdge[];
  width: number;
  height: number;
}

export interface ErCanvasHandle {
  zoom: (factor: number) => void;
  fit: () => void;
  actualSize: () => void;
  focusNode: (node: ErNode) => void;
  exportSvg: () => string;
}

const ARROW_ID = "db-er-arrow";

export const ErCanvas = forwardRef<ErCanvasHandle, {
  layout: ErLayout;
  onOpen: (node: ErNode) => void;
  onZoomChange?: (k: number) => void;
}>(function ErCanvas({ layout, onOpen, onZoomChange }, ref) {
  const { t } = useTranslation();
  const wrapRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<SVGGElement>(null);
  const [view, setView] = useState<ViewTransform>({ x: 0, y: 0, k: 1 });
  const [hover, setHover] = useState<string | null>(null);
  const drag = useRef<{ x: number; y: number; moved: boolean; pointer: number } | null>(null);
  const byId = useMemo(() => new Map(layout.nodes.map((n) => [n.id, n])), [layout]);
  const near = useMemo(() => neighbourhood(layout.edges, hover), [layout, hover]);

  const viewport = (): Size => ({
    width: wrapRef.current?.clientWidth ?? 800,
    height: wrapRef.current?.clientHeight ?? 600,
  });

  useImperativeHandle(ref, () => ({
    zoom: (factor) => setView((v) => zoomAt(v, factor, { x: viewport().width / 2, y: viewport().height / 2 })),
    fit: () => setView(fitView(layout, viewport())),
    actualSize: () => setView((v) => zoomAt(v, 1 / v.k, { x: viewport().width / 2, y: viewport().height / 2 })),
    focusNode: (node) => {
      setView((v) => centerOn(node, viewport(), Math.max(v.k, 0.8)));
      setHover(node.id);
    },
    exportSvg: () => {
      const styles = getComputedStyle(wrapRef.current ?? document.documentElement);
      return standaloneSvg(
        contentRef.current?.innerHTML ?? "",
        layout,
        (token) => styles.getPropertyValue(token).trim(),
        "--t-bg-base",
      );
    },
  }), [layout]);

  // Fit whenever a new layout arrives.
  useEffect(() => {
    setView(fitView(layout, viewport()));
    setHover(null);
  }, [layout]);

  useEffect(() => {
    onZoomChange?.(view.k);
  }, [view.k, onZoomChange]);

  // Native listener: React registers wheel as passive, so it cannot preventDefault.
  useEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const box = el.getBoundingClientRect();
      const factor = Math.exp(-e.deltaY * (e.ctrlKey ? 0.01 : 0.0015));
      setView((v) => zoomAt(v, factor, { x: e.clientX - box.left, y: e.clientY - box.top }));
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, []);

  const onPointerDown = (e: React.PointerEvent) => {
    if (e.button !== 0) return;
    drag.current = { x: e.clientX, y: e.clientY, moved: false, pointer: e.pointerId };
  };
  const onPointerMove = (e: React.PointerEvent) => {
    const state = drag.current;
    if (!state || state.pointer !== e.pointerId) return;
    const dx = e.clientX - state.x;
    const dy = e.clientY - state.y;
    if (!state.moved && Math.hypot(dx, dy) < 4) return;
    if (!state.moved) wrapRef.current?.setPointerCapture(e.pointerId);
    state.moved = true;
    state.x = e.clientX;
    state.y = e.clientY;
    setView((v) => panBy(v, dx, dy));
  };
  const onPointerUp = (e: React.PointerEvent) => {
    if (drag.current?.moved) wrapRef.current?.releasePointerCapture(e.pointerId);
  };
  const clickNode = (node: ErNode) => {
    if (!drag.current?.moved) onOpen(node);
  };

  const onKeyDown = (e: React.KeyboardEvent) => {
    const center = { x: viewport().width / 2, y: viewport().height / 2 };
    const pan: Record<string, [number, number]> = { ArrowLeft: [60, 0], ArrowRight: [-60, 0], ArrowUp: [0, 60], ArrowDown: [0, -60] };
    if (e.key === "+" || e.key === "=") setView((v) => zoomAt(v, ZOOM_STEP, center));
    else if (e.key === "-") setView((v) => zoomAt(v, 1 / ZOOM_STEP, center));
    else if (e.key === "0") setView(fitView(layout, viewport()));
    else if (e.key in pan && e.target === wrapRef.current) setView((v) => panBy(v, ...pan[e.key]));
    else return;
    e.preventDefault();
  };

  return (
    <div
      ref={wrapRef}
      tabIndex={0}
      role="application"
      aria-label={t("database.tools.er.canvasLabel")}
      onKeyDown={onKeyDown}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={() => (drag.current = null)}
      className="relative flex-1 min-h-0 overflow-hidden outline-hidden cursor-grab active:cursor-grabbing select-none bg-(--t-bg-base) focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-(--t-accent)"
      style={{
        backgroundImage: "radial-gradient(color-mix(in srgb, var(--t-text-dim) 22%, transparent) 1px, transparent 1px)",
        backgroundSize: `${20 * view.k}px ${20 * view.k}px`,
        backgroundPosition: `${view.x}px ${view.y}px`,
      }}
    >
      <svg className="absolute inset-0 w-full h-full" aria-hidden={false}>
        <g transform={`translate(${view.x} ${view.y}) scale(${view.k})`} ref={contentRef}>
          <defs>
            <marker id={ARROW_ID} viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
              <path d="M 0 0 L 10 5 L 0 10 z" style={{ fill: ER_COLORS.edge }} />
            </marker>
          </defs>
          {layout.edges.map((edge) => {
            const from = byId.get(edge.from);
            const to = byId.get(edge.to);
            if (!from || !to) return null;
            const lit = near.edges.has(edge.id);
            const dim = hover !== null && !lit;
            return (
              <path
                key={edge.id}
                d={edgePath(from, to, edge)}
                fill="none"
                markerEnd={`url(#${ARROW_ID})`}
                style={{
                  stroke: lit ? ER_COLORS.lit : ER_COLORS.edge,
                  strokeWidth: lit ? 2 : 1.2,
                  opacity: dim ? 0.15 : 0.8,
                }}
              >
                <title>{`${edge.foreignKey.name}: ${edge.foreignKey.columns.join(", ")} → ${edge.foreignKey.refTable}(${edge.foreignKey.refColumns.join(", ")})`}</title>
              </path>
            );
          })}
          {layout.nodes.map((node) => (
            <TableNode
              key={node.id}
              node={node}
              dimmed={hover !== null && !near.nodes.has(node.id)}
              highlighted={hover === node.id}
              onHover={setHover}
              onClickNode={clickNode}
              onOpen={onOpen}
              label={t("database.tools.er.openTable", { name: node.table.ref.name })}
            />
          ))}
        </g>
      </svg>
    </div>
  );
});

function TableNode({
  node, dimmed, highlighted, onHover, onClickNode, onOpen, label,
}: {
  node: ErNode;
  dimmed: boolean;
  highlighted: boolean;
  onHover: (id: string | null) => void;
  /** Pointer click; ignored by the canvas when the pointer dragged. */
  onClickNode: (node: ErNode) => void;
  /** Keyboard activation. */
  onOpen: (node: ErNode) => void;
  label: string;
}) {
  const { rowHeight, visible } = columnRows(node);
  const fkColumns = new Set(node.table.foreignKeys.flatMap((fk) => fk.columns));
  const hidden = node.table.columns.length - visible;
  return (
    <g
      transform={`translate(${node.x} ${node.y})`}
      role="button"
      tabIndex={0}
      aria-label={label}
      className="cursor-pointer outline-hidden"
      style={{ opacity: dimmed ? 0.3 : 1 }}
      onMouseEnter={() => onHover(node.id)}
      onMouseLeave={() => onHover(null)}
      onFocus={() => onHover(node.id)}
      onBlur={() => onHover(null)}
      onClick={() => onClickNode(node)}
      onKeyDown={(e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          onOpen(node);
        }
      }}
    >
      <rect width={node.width} height={node.height} rx={6} style={{ fill: ER_COLORS.nodeFill, stroke: highlighted ? ER_COLORS.lit : ER_COLORS.nodeBorder, strokeWidth: highlighted ? 2 : 1 }} />
      <path d={`M 0 6 a 6 6 0 0 1 6 -6 h ${node.width - 12} a 6 6 0 0 1 6 6 v ${HEADER_H - 6} h ${-node.width} z`} style={{ fill: "color-mix(in srgb, var(--t-accent) 16%, var(--t-bg-card))" }} />
      <text x={10} y={HEADER_H / 2} dominantBaseline="central" style={{ fill: "var(--t-text-bright)", fontSize: 12, fontWeight: 600 }}>
        {node.table.ref.name}
      </text>
      {node.table.columns.slice(0, visible).map((column, i) => {
        const y = HEADER_H + (i + 0.5) * rowHeight;
        const pk = column.primaryKeyOrdinal > 0;
        const fk = fkColumns.has(column.name);
        return (
          <g key={column.name}>
            {(pk || fk) && (
              <text x={8} y={y} dominantBaseline="central" style={{ fill: pk ? "var(--t-status-warning)" : "var(--t-accent)", fontSize: 8, fontWeight: 700 }}>
                {pk ? "PK" : "FK"}
              </text>
            )}
            <text x={26} y={y} dominantBaseline="central" style={{ fill: "var(--t-text-primary)", fontSize: 11, fontWeight: pk ? 600 : 400 }}>
              {column.name}
            </text>
            <text x={node.width - 8} y={y} dominantBaseline="central" textAnchor="end" style={{ fill: "var(--t-text-dim)", fontSize: 10 }}>
              {column.type.length > 18 ? column.type.slice(0, 17) + "…" : column.type}
            </text>
          </g>
        );
      })}
      {hidden > 0 && (
        <text x={node.width / 2} y={node.height - 6} textAnchor="middle" style={{ fill: "var(--t-text-dim)", fontSize: 10 }}>
          {`+${hidden}`}
        </text>
      )}
      <title>{node.table.comment ?? `${node.table.ref.schema}.${node.table.ref.name}`}</title>
    </g>
  );
}
