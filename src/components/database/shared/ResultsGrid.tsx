import { useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { useTranslation } from "react-i18next";
import { useVirtualizer } from "@tanstack/react-virtual";
import type { DbColumn, DbValue } from "@/services/database";
import { columnWidths, gridTemplate, type ColumnKind, type MeasureText, type TextFont } from "@/lib/database/values";
import { COLUMN_LABEL_STYLE, ColumnHeaderBar, LIST_ROW_CLASS, listRowSurface, useListViewport, useRowHover } from "@/components/shared/ListGrid";
import { fadeMask } from "@/hooks/useTabStripScroll";
import { KIND_CLASS, ResultCell } from "./ResultCell";

const GAP_PX = 8;
const ROW_PX = 34;
const TYPE_CLASS = "font-mono text-[10px] normal-case";

function probeFont(className: string, style: CSSProperties = {}) {
  const el = document.createElement("span");
  el.className = className;
  Object.assign(el.style, style);
  document.body.appendChild(el);
  const cs = getComputedStyle(el);
  const probe = { font: `${cs.fontStyle} ${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}`, tracking: parseFloat(cs.letterSpacing) || 0, upper: cs.textTransform === "uppercase" };
  el.remove();
  return probe;
}

function domTextMeter(): MeasureText {
  const ctx = document.createElement("canvas").getContext("2d");
  const probes: Record<TextFont, ReturnType<typeof probeFont>> = {
    label: probeFont("", COLUMN_LABEL_STYLE),
    type: probeFont(TYPE_CLASS),
    number: probeFont(KIND_CLASS.number),
    mono: probeFont(KIND_CLASS.mono),
    text: probeFont(KIND_CLASS.text),
  };
  return (text, font) => {
    const { font: css, tracking, upper } = probes[font];
    if (!ctx) return text.length * 8;
    ctx.font = css;
    const shown = upper ? text.toUpperCase() : font === "number" ? text.replace(/\d/g, "0") : text;
    return ctx.measureText(shown).width + tracking * text.length;
  };
}

interface Props {
  columns: DbColumn[];
  rows: DbValue[][];
  indices: number[];
  kinds: ColumnKind[];
  query: string;
  fadeEdges?: boolean;
}

export function ResultsGrid({ columns, rows, indices, kinds, query, fadeEdges = false }: Props) {
  const { t } = useTranslation();
  const scrollRef = useRef<HTMLDivElement>(null);
  const [viewport, reportViewport] = useListViewport();
  const [selected, setSelected] = useState<number | null>(null);
  const widths = useMemo(() => columnWidths(columns, rows, kinds, domTextMeter()), [columns, rows, kinds]);
  const template = gridTemplate(widths);
  const minWidth = widths.reduce((sum, w) => sum + w, 0) + GAP_PX * (widths.length - 1);
  const virtualizer = useVirtualizer({
    count: indices.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => ROW_PX,
    overscan: 15,
  });

  useEffect(() => setSelected(null), [columns]);
  useEffect(() => {
    if (scrollRef.current) reportViewport(scrollRef.current);
  });

  return (
    <div className="flex flex-col flex-1 min-h-0" style={fadeEdges ? fadeMask({ start: viewport.scrollLeft > 1, end: viewport.end }) : undefined}>
      <ColumnHeaderBar template={template} minWidth={minWidth} viewport={viewport}>
        {columns.map((c, i) => (
          <span
            key={i}
            className={`relative min-w-0 flex h-full items-center gap-1 ${kinds[i] === "number" ? "justify-end" : "justify-start"} ${i === 0 ? "" : "px-2"} text-(--t-text-dim)`}
          >
            <span className="truncate" style={COLUMN_LABEL_STYLE}>{c.name}</span>
            <span className={`truncate ${TYPE_CLASS} text-(--t-text-muted) opacity-75`}>{c.type_name}</span>
          </span>
        ))}
      </ColumnHeaderBar>
      <div
        ref={scrollRef}
        role="grid"
        aria-label={t("database.workspace.results.label")}
        aria-rowcount={indices.length}
        tabIndex={0}
        className="flex-1 min-h-0 overflow-auto py-1 focus:outline-hidden"
        onScroll={(e) => reportViewport(e.currentTarget)}
      >
        <div className="relative w-full" style={{ height: virtualizer.getTotalSize() }}>
          {virtualizer.getVirtualItems().map((item) => {
            const rowIndex = indices[item.index];
            return (
              <ResultRow
                key={item.key}
                top={item.start}
                row={rows[rowIndex]}
                kinds={kinds}
                query={query}
                template={template}
                minWidth={minWidth}
                selected={selected === rowIndex}
                onSelect={() => setSelected(rowIndex)}
              />
            );
          })}
        </div>
      </div>
    </div>
  );
}

function ResultRow({ top, row, kinds, query, template, minWidth, selected, onSelect }: {
  top: number; row: DbValue[]; kinds: ColumnKind[]; query: string; template: string; minWidth: number; selected: boolean; onSelect: () => void;
}) {
  const { hovered, hoverHandlers } = useRowHover();
  return (
    <div className="absolute left-0 w-full" style={{ top: 0, transform: `translateY(${top}px)` }}>
      <div
        role="row"
        aria-selected={selected}
        className={LIST_ROW_CLASS}
        style={{ ...listRowSurface({ selected, hovered }), gridTemplateColumns: template, minWidth }}
        onClick={onSelect}
        {...hoverHandlers}
      >
        {row.map((value, i) => (
          <ResultCell key={i} value={value} kind={kinds[i]} query={query} selected={selected} className={i === 0 ? "" : "px-2"} />
        ))}
      </div>
    </div>
  );
}
