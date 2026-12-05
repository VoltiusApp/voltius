import { buildIcon, getIcon } from "@iconify/react";
import type { TFunction } from "i18next";
import { ER_GEOMETRY, edgePath, type ErColumn, type ErEdge, type ErLayout, type ErNode } from "@/lib/database/erLayout";
import { CONSTRAINT_ICON } from "@/lib/database/schemaObjects";
import { FOLDER_ICON_COLOR } from "@/lib/conceptIcons";
import { formatNumber } from "@/utils/localeFormat";
import { columnIcon } from "../../shared/SchemaTreeRow";

const G = ER_GEOMETRY;

export const ER_BOX = { radius: 8, pad: 10, icon: 12, textX: 28, open: 14, titleSize: 12, nameSize: 11.5, typeSize: 10.5 } as const;
export const ER_ARROW = { path: "M 0 0 L 10 5 L 0 10 z", viewBox: "0 0 10 10", refX: 9, refY: 5, size: 7 } as const;

export type ErTone = "pk" | "fk" | "plain";

export const rowMid = (row: number) => G.header + row * G.row + G.row / 2;

export const boxTitle = (node: ErNode) => (node.stub ? `${node.schema}.${node.table}` : node.table);

export function rowIcon(column: ErColumn): { icon: string; tone: ErTone } {
  if (column.pk) return { icon: columnIcon({ primary_key: true, type_name: column.type }), tone: "pk" };
  if (column.fk) return { icon: CONSTRAINT_ICON.foreign_key, tone: "fk" };
  return { icon: columnIcon({ primary_key: false, type_name: column.type }), tone: "plain" };
}

const fit = (text: string, chars: number) => (text.length > chars ? `${text.slice(0, Math.max(1, chars - 1))}…` : text);

const room = (width: number, inset: number) => Math.floor((width - inset) / G.char);

export const titleText = (node: ErNode) => fit(boxTitle(node), room(node.width, ER_BOX.pad * 3 + ER_BOX.open));

export function rowLabels(node: ErNode, column: ErColumn) {
  const chars = room(node.width, ER_BOX.textX + ER_BOX.pad * 2);
  const type = fit(column.type, Math.max(Math.floor(chars / 3), chars - column.name.length - 2));
  return { name: fit(column.name, chars - type.length - 2), type };
}

export const moreText = (t: TFunction, n: number) => t("database.tools.er.more", { n: formatNumber(n) });

export function edgeTitles(t: TFunction, layout: ErLayout): Map<string, string> {
  const names = new Map(layout.nodes.map((node) => [node.id, node.table]));
  return new Map(layout.edges.map((edge: ErEdge) => [edge.id, [
    edge.name ?? `${names.get(edge.from) ?? ""} → ${names.get(edge.to) ?? ""}`,
    edge.onDelete && t("database.table.relations.onDelete", { rule: edge.onDelete }),
    edge.onUpdate && t("database.table.relations.onUpdate", { rule: edge.onUpdate }),
  ].filter(Boolean).join("\n")]));
}

export function erBounds(layout: ErLayout) {
  const x = Math.min(0, ...layout.nodes.map((node) => node.x - G.margin));
  const y = Math.min(0, ...layout.nodes.map((node) => node.y - G.margin));
  const right = Math.max(layout.width, ...layout.nodes.map((node) => node.x + node.width + G.margin));
  const bottom = Math.max(layout.height, ...layout.nodes.map((node) => node.y + node.height + G.margin));
  return { x, y, width: right - x, height: bottom - y };
}

const TOKENS = {
  base: "--t-bg-base", card: "--t-bg-card", border: "--t-border", text: "--t-text-primary", dim: "--t-text-dim", edge: "--t-text-muted", accent: "--t-accent",
} as const;
type Palette = Record<keyof typeof TOKENS, string>;
const FALLBACK: Palette = { base: "#ffffff", card: "#ffffff", border: "#d4d4d8", text: "#18181b", dim: "#71717a", edge: "#a1a1aa", accent: "#3b82f6" };

/** Tokens resolved through a probe's computed colour, so `color-mix()` and friends land as plain rgb(). */
function palette(element: Element): Palette {
  const probe = document.createElement("span");
  element.appendChild(probe);
  try {
    const entries = (Object.keys(TOKENS) as (keyof Palette)[]).map((key) => {
      probe.style.color = `var(${TOKENS[key]})`;
      const value = getComputedStyle(probe).color.trim();
      return [key, value && !value.startsWith("var(") ? value : FALLBACK[key]] as const;
    });
    return Object.fromEntries(entries) as Palette;
  } finally {
    probe.remove();
  }
}

// XML 1.0 forbids C0 controls other than tab, LF and CR, even escaped.
const esc = (text: string) =>
  text.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, "").replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

const attrs = (values: Record<string, string | number | undefined>) =>
  Object.entries(values).filter(([, v]) => v !== undefined).map(([k, v]) => `${k}="${esc(String(v))}"`).join(" ");

function iconMarkup(name: string, x: number, y: number, color: string) {
  const data = getIcon(name);
  if (!data) return "";
  const built = buildIcon(data, { width: ER_BOX.icon, height: ER_BOX.icon });
  return `<svg ${attrs({ x, y, width: ER_BOX.icon, height: ER_BOX.icon, viewBox: built.attributes.viewBox, color })}>${built.body}</svg>`;
}

function nodeMarkup(node: ErNode, focused: boolean, colors: Palette, more: string) {
  const toneColor: Record<ErTone, string> = { pk: FOLDER_ICON_COLOR, fk: colors.accent, plain: colors.dim };
  const rows = node.columns.map((column, row) => {
    const y = rowMid(row);
    const { icon, tone } = rowIcon(column);
    const { name, type } = rowLabels(node, column);
    return [
      iconMarkup(icon, ER_BOX.pad, y - ER_BOX.icon / 2, toneColor[tone]),
      `<text ${attrs({ x: ER_BOX.textX, y, "dominant-baseline": "central", "font-size": ER_BOX.nameSize, fill: colors.text })}>${esc(name)}</text>`,
      `<text ${attrs({ x: node.width - ER_BOX.pad, y, "text-anchor": "end", "dominant-baseline": "central", "font-size": ER_BOX.typeSize, "font-family": "ui-monospace, SFMono-Regular, Menlo, monospace", fill: colors.dim })}>${esc(type)}</text>`,
    ].join("");
  });
  if (node.more > 0) {
    rows.push(`<text ${attrs({ x: ER_BOX.textX, y: rowMid(node.columns.length), "dominant-baseline": "central", "font-size": ER_BOX.nameSize, "font-style": "italic", fill: colors.dim })}>${esc(more)}</text>`);
  }
  return [
    `<g ${attrs({ transform: `translate(${node.x} ${node.y})` })}>`,
    `<rect ${attrs({ width: node.width, height: node.height, rx: ER_BOX.radius, fill: colors.card, stroke: focused ? colors.accent : colors.border, "stroke-width": focused ? 1.5 : 1, "stroke-dasharray": node.stub ? "4 3" : undefined })}/>`,
    `<text ${attrs({ x: ER_BOX.pad, y: G.header / 2, "dominant-baseline": "central", "font-size": ER_BOX.titleSize, "font-weight": 600, fill: focused ? colors.accent : colors.text })}>${esc(titleText(node))}</text>`,
    node.stub ? "" : `<line ${attrs({ x1: 0, y1: G.header, x2: node.width, y2: G.header, stroke: colors.border })}/>`,
    ...rows,
    "</g>",
  ].join("");
}

/** A standalone SVG of `layout`, its theme colours resolved from `element`. */
export function erSvg(t: TFunction, layout: ErLayout, { focused, element }: { focused: string | null; element: Element }) {
  const colors = palette(element);
  const font = getComputedStyle(element).fontFamily || "system-ui, sans-serif";
  const box = erBounds(layout);
  const titles = edgeTitles(t, layout);
  const edges = layout.edges.map((edge) => [
    `<path ${attrs({ d: edgePath(layout, edge), fill: "none", stroke: colors.edge, "stroke-width": 1.25, "stroke-dasharray": edge.optional ? "5 4" : undefined, "marker-end": "url(#er-arrow)" })}>`,
    `<title>${esc(titles.get(edge.id) ?? "")}</title></path>`,
  ].join(""));
  const nodes = layout.nodes.map((node) => nodeMarkup(node, node.id === focused, colors, moreText(t, node.more)));
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    `<svg ${attrs({ xmlns: "http://www.w3.org/2000/svg", width: box.width, height: box.height, viewBox: `${box.x} ${box.y} ${box.width} ${box.height}`, "font-family": font })}>`,
    `<defs><marker ${attrs({ id: "er-arrow", viewBox: ER_ARROW.viewBox, refX: ER_ARROW.refX, refY: ER_ARROW.refY, markerWidth: ER_ARROW.size, markerHeight: ER_ARROW.size, orient: "auto-start-reverse" })}>`,
    `<path ${attrs({ d: ER_ARROW.path, fill: colors.edge })}/></marker></defs>`,
    `<rect ${attrs({ x: box.x, y: box.y, width: box.width, height: box.height, fill: colors.base })}/>`,
    ...edges,
    ...nodes,
    "</svg>",
    "",
  ].join("\n");
}
