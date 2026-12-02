// Relations sub-tab: a small SVG diagram of the table's FK neighbourhood
// (layoutEr) above the outgoing and incoming foreign keys with jump links.
import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { layoutEr, type ErNode } from "@/lib/database/schemaDiff";
import type { ForeignKeyInfo, ObjectRef, TableDetails } from "@/lib/database/types";
import { ER_COLORS } from "../tools/er/erColors";
import { ForeignKeyLink } from "./ForeignKeyLink";
import { edgePath, neighbourhood } from "./relationsGraph";
import { Notice, SectionHeader } from "./TableUi";
import { errorText } from "./tableSupport";

interface Props {
  details: TableDetails;
  onOpenTable: (ref: ObjectRef) => void;
}

const HEADER = 24;

export function RelationsView({ details, onOpenTable }: Props) {
  const { t } = useTranslation();
  return (
    <div className="h-full overflow-auto">
      <Diagram details={details} onOpenTable={onOpenTable} />
      <FkList title={t("database.table.relations.references")} icon="lucide:arrow-up-right" list={details.foreignKeys} incoming={false} empty={t("database.table.structure.noForeignKeys")} onOpen={onOpenTable} />
      <FkList title={t("database.table.relations.referencedBy")} icon="lucide:arrow-down-left" list={details.referencedBy} incoming empty={t("database.table.structure.noReferences")} onOpen={onOpenTable} />
    </div>
  );
}

function FkList({ title, icon, list, incoming, empty, onOpen }: {
  title: string;
  icon: string;
  list: ForeignKeyInfo[];
  incoming: boolean;
  empty: string;
  onOpen: (ref: ObjectRef) => void;
}) {
  const { t } = useTranslation();
  return (
    <section aria-label={title}>
      <SectionHeader title={title} icon={icon} count={list.length} />
      {!list.length && <p className="px-3 py-2 text-xs text-(--t-text-dim)">{empty}</p>}
      <ul className="flex flex-col">
        {list.map((fk) => (
          <li key={fk.schema + "." + fk.table + "." + fk.name} className="flex items-center gap-2 h-7 px-3 text-xs border-b border-(--t-border) hover:bg-(--t-bg-card-hover) min-w-0">
            <span className="font-mono text-(--t-text-primary) shrink-0">{(incoming ? fk.refColumns : fk.columns).join(", ")}</span>
            <span className="text-(--t-text-dim) shrink-0">{incoming ? "←" : "→"}</span>
            <ForeignKeyLink fk={fk} incoming={incoming} onOpen={onOpen} />
            <span className="flex-1" />
            <span className="text-(--t-text-dim) truncate" title={fk.name}>{fk.name}</span>
            {(fk.onDelete || fk.onUpdate) && (
              <span className="font-mono text-[11px] text-(--t-text-dim) shrink-0">
                {fk.onDelete ? t("database.table.relations.onDelete", { rule: fk.onDelete }) : ""} {fk.onUpdate ? t("database.table.relations.onUpdate", { rule: fk.onUpdate }) : ""}
              </span>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}

function Diagram({ details, onOpenTable }: Props) {
  const { t } = useTranslation();
  const [hover, setHover] = useState<string | null>(null);
  const layout = useMemo(() => {
    try {
      const graph = neighbourhood(details);
      return { ...layoutEr(graph.tables), hidden: graph.hidden, error: null };
    } catch (e) {
      return { nodes: [], edges: [], width: 0, height: 0, hidden: 0, error: errorText(e) };
    }
  }, [details]);
  if (layout.error) return <Notice tone="warning">{t("database.table.relations.diagramFailed", { error: layout.error })}</Notice>;
  if (!details.foreignKeys.length && !details.referencedBy.length)
    return <p className="px-3 py-6 text-center text-xs text-(--t-text-dim)">{t("database.table.relations.none")}</p>;
  const nodes = new Map(layout.nodes.map((n) => [n.id, n]));
  const center = layout.nodes.find((n) => n.table.ref.schema === details.ref.schema && n.table.ref.name === details.ref.name);
  const pad = 16;
  return (
    <figure className="m-0 border-b border-(--t-border) bg-(--t-bg-base)" aria-label={t("database.table.relations.diagram")}>
      <div className="overflow-auto max-h-[22rem] p-2">
        <svg
          role="img"
          aria-label={t("database.table.relations.diagram")}
          viewBox={`${-pad} ${-pad} ${layout.width + pad * 2 + 40} ${layout.height + pad * 2}`}
          width={layout.width + pad * 2 + 40}
          height={layout.height + pad * 2}
          className="max-w-none"
        >
          <defs>
            <marker id="rel-arrow" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
              <path d="M0,0 L8,4 L0,8 z" fill={ER_COLORS.edge} />
            </marker>
          </defs>
          {layout.edges.map((edge) => {
            const from = nodes.get(edge.from);
            const to = nodes.get(edge.to);
            if (!from || !to) return null;
            const lit = hover === edge.from || hover === edge.to;
            return (
              <path
                key={edge.id}
                d={edgePath(from, to)}
                fill="none"
                stroke={lit ? ER_COLORS.lit : ER_COLORS.edge}
                strokeWidth={lit ? 1.8 : 1.2}
                markerEnd="url(#rel-arrow)"
              >
                <title>{edge.foreignKey.name}</title>
              </path>
            );
          })}
          {layout.nodes.map((node) => (
            <NodeBox
              key={node.id}
              node={node}
              isCenter={node === center}
              lit={hover === node.id}
              onHover={setHover}
              onOpen={node === center ? undefined : () => onOpenTable(node.table.ref)}
            />
          ))}
        </svg>
      </div>
      {layout.hidden > 0 && (
        <figcaption className="px-3 pb-2 text-[11px] text-(--t-text-dim)">{t("database.table.relations.hidden", { count: layout.hidden })}</figcaption>
      )}
    </figure>
  );
}

function NodeBox({ node, isCenter, lit, onHover, onOpen }: {
  node: ErNode;
  isCenter: boolean;
  lit: boolean;
  onHover: (id: string | null) => void;
  onOpen?: () => void;
}) {
  const { t } = useTranslation();
  const columns = node.table.columns;
  const rowHeight = columns.length ? Math.max(14, (node.height - HEADER) / columns.length) : 0;
  const maxChars = Math.max(6, Math.floor((node.width - 16) / 6.6));
  const clip = (text: string) => (text.length > maxChars ? text.slice(0, maxChars - 1) + "…" : text);
  const label = node.table.ref.schema ? node.table.ref.schema + "." + node.table.ref.name : node.table.ref.name;
  return (
    <g
      transform={`translate(${node.x} ${node.y})`}
      onMouseEnter={() => onHover(node.id)}
      onMouseLeave={() => onHover(null)}
      onClick={onOpen}
      onKeyDown={(e) => {
        if (onOpen && (e.key === "Enter" || e.key === " ")) {
          e.preventDefault();
          onOpen();
        }
      }}
      role={onOpen ? "button" : undefined}
      tabIndex={onOpen ? 0 : undefined}
      aria-label={onOpen ? t("database.table.openTable", { table: label }) : label}
      style={{ cursor: onOpen ? "pointer" : "default", outline: "none" }}
    >
      <rect
        width={node.width}
        height={node.height}
        rx={6}
        fill={ER_COLORS.nodeFill}
        stroke={isCenter || lit ? ER_COLORS.lit : ER_COLORS.nodeBorder}
        strokeWidth={isCenter ? 2 : 1}
      />
      <rect width={node.width} height={HEADER} rx={6} fill={isCenter ? "color-mix(in srgb, var(--t-accent) 18%, var(--t-bg-card))" : "var(--t-bg-elevated)"} />
      <text x={8} y={16} fontSize={11.5} fontWeight={600} fill="var(--t-text-primary)">{clip(label)}</text>
      {columns.map((c, i) => {
        const y = HEADER + rowHeight * i + rowHeight * 0.7;
        return (
          <g key={c.name}>
            {c.primaryKeyOrdinal > 0 && <circle cx={10} cy={y - 3.5} r={2.6} fill="var(--t-status-warning)" />}
            <text x={18} y={y} fontSize={11} fontFamily="var(--font-mono)" fill={c.primaryKeyOrdinal ? "var(--t-text-primary)" : "var(--t-text-secondary)"}>
              {clip(c.name)}
            </text>
          </g>
        );
      })}
    </g>
  );
}
