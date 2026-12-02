// Structure sub-tab: columns with every attribute, indexes, foreign keys in
// both directions (clickable), constraints and triggers. Each section copies
// itself as TSV.
import type { ReactNode } from "react";
import { Icon } from "@iconify/react";
import { useTranslation } from "react-i18next";
import i18n from "@/i18n";
import type { ObjectRef, TableDetails } from "@/lib/database/types";
import { ToolButton } from "../results/ToolButton";
import { Badge, SectionHeader } from "./TableUi";
import { copyText, displayName, formatCount } from "./tableSupport";
import { ForeignKeyLink, foreignKeyText } from "./ForeignKeyLink";

interface Row {
  key: string;
  cells: ReactNode[];
  /** Plain text per cell for copying. */
  text: string[];
}

interface Section {
  id: string;
  title: string;
  icon: string;
  headers: string[];
  rows: Row[];
  empty: string;
}

interface Props {
  details: TableDetails;
  onOpenTable: (ref: ObjectRef) => void;
}

const toTsv = (section: Section) =>
  [section.headers, ...section.rows.map((r) => r.text)].map((cells) => cells.join("\t")).join("\n");

export function StructureView({ details, onOpenTable }: Props) {
  const { t } = useTranslation();
  const sections = useSections(details, onOpenTable);
  return (
    <div className="h-full overflow-auto">
      <Summary details={details} />
      {sections.map((section) => (
        <section key={section.id} aria-label={section.title} className="mb-2">
          <SectionHeader
            title={section.title}
            icon={section.icon}
            count={section.rows.length}
            actions={
              <>
                {section.id === "columns" && (
                  <ToolButton icon="lucide:list" label={t("database.table.structure.copyNames")} onClick={() => void copyText(details.columns.map((c) => c.name).join(", "))} />
                )}
                <ToolButton icon="lucide:copy" label={t("database.table.structure.copySection", { section: section.title })} disabled={!section.rows.length} onClick={() => void copyText(toTsv(section))} />
              </>
            }
          />
          <StructureTable section={section} />
        </section>
      ))}
    </div>
  );
}

function Summary({ details }: { details: TableDetails }) {
  const { t } = useTranslation();
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-1 px-3 py-2 text-xs text-(--t-text-secondary) border-b border-(--t-border)">
      <span className="font-semibold text-(--t-text-primary)">{displayName(details.ref)}</span>
      <span>{t("database.table.structure.columnCount", { count: details.columns.length })}</span>
      {details.rowEstimate !== undefined && (
        <span>{t("database.table.structure.rowEstimate", { count: details.rowEstimate, formatted: formatCount(details.rowEstimate) })}</span>
      )}
      {details.sizeBytes !== undefined && <span>{formatBytes(details.sizeBytes)}</span>}
      {details.comment && <span className="italic text-(--t-text-dim) truncate max-w-[40rem]" title={details.comment}>{details.comment}</span>}
    </div>
  );
}

function formatBytes(bytes: number): string {
  const units = ["B", "KiB", "MiB", "GiB", "TiB"];
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return new Intl.NumberFormat(i18n.language, { maximumFractionDigits: unit ? 1 : 0 }).format(value) + " " + units[unit];
}

function StructureTable({ section }: { section: Section }) {
  if (!section.rows.length) return <p className="px-3 py-2 text-xs text-(--t-text-dim)">{section.empty}</p>;
  return (
    <table className="w-full text-xs border-collapse">
      <thead>
        <tr>
          {section.headers.map((h) => (
            <th key={h} scope="col" className="h-7 px-3 text-left font-medium text-(--t-text-dim) border-b border-(--t-border) whitespace-nowrap">{h}</th>
          ))}
        </tr>
      </thead>
      <tbody>
        {section.rows.map((row) => (
          <tr key={row.key} className="hover:bg-(--t-bg-card-hover)">
            {row.cells.map((cell, i) => (
              <td key={i} className="h-7 px-3 border-b border-(--t-border) align-middle text-(--t-text-primary) max-w-[28rem] truncate">{cell}</td>
            ))}
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function Mono({ children, dim }: { children: ReactNode; dim?: boolean }) {
  return <span className={`font-mono ${dim ? "text-(--t-text-dim)" : ""}`}>{children}</span>;
}

function useSections(details: TableDetails, onOpen: (ref: ObjectRef) => void): Section[] {
  const { t } = useTranslation();
  const yes = t("database.table.structure.yes");
  const h = (key: string) => t("database.table.structure.headers." + key);
  return [
    {
      id: "columns",
      title: t("database.table.structure.columns"),
      icon: "lucide:columns-3",
      empty: t("database.table.structure.noColumns"),
      headers: ["#", h("name"), h("type"), h("nullable"), h("default"), h("primaryKey"), h("references"), h("comment"), h("collation")],
      rows: details.columns.map((c, i) => {
        const fk = details.foreignKeys.find((f) => f.columns.includes(c.name));
        return {
          key: c.name,
          text: [String(i + 1), c.name, c.type, c.nullable ? yes : "", c.defaultValue ?? "", c.primaryKeyOrdinal ? String(c.primaryKeyOrdinal) : "", fk ? foreignKeyText(fk, false) : "", c.comment ?? "", c.collation ?? ""],
          cells: [
            <span className="text-(--t-text-dim) tabular-nums">{i + 1}</span>,
            <span className="inline-flex items-center gap-1.5 font-medium">
              {c.primaryKeyOrdinal > 0 && <Icon icon="lucide:key-round" width={12} className="text-(--t-status-warning)" aria-label={h("primaryKey")} />}
              {fk && <Icon icon="lucide:link" width={12} className="text-(--t-accent)" aria-label={h("references")} />}
              {c.name}
              {c.autoIncrement && <Badge tone="accent" title={t("database.table.structure.autoIncrement")}>AI</Badge>}
              {!c.writable && <Badge title={t("database.table.structure.generated")}>{t("database.table.structure.generatedShort")}</Badge>}
            </span>,
            <Mono>{c.type}</Mono>,
            c.nullable ? <span className="text-(--t-text-dim)">{yes}</span> : <Badge>NOT NULL</Badge>,
            c.defaultValue !== null ? <Mono>{c.defaultValue}</Mono> : null,
            c.primaryKeyOrdinal ? <span className="tabular-nums">{c.primaryKeyOrdinal}</span> : null,
            fk ? <ForeignKeyLink fk={fk} incoming={false} onOpen={onOpen} /> : null,
            c.comment ? <span title={c.comment} className="text-(--t-text-secondary)">{c.comment}</span> : null,
            c.collation ? <Mono dim>{c.collation}</Mono> : null,
          ],
        };
      }),
    },
    {
      id: "indexes",
      title: t("database.table.structure.indexes"),
      icon: "lucide:list-tree",
      empty: t("database.table.structure.noIndexes"),
      headers: [h("name"), h("columns"), h("kind"), h("method"), h("definition")],
      rows: details.indexes.map((ix) => {
        const kind = ix.primary ? "PRIMARY" : ix.unique ? "UNIQUE" : "";
        return {
          key: ix.name,
          text: [ix.name, ix.columns.join(", "), kind, ix.method ?? "", ix.definition ?? ""],
          cells: [
            <span className="font-medium">{ix.name}</span>,
            <Mono>{ix.columns.join(", ")}</Mono>,
            kind ? <Badge tone={ix.primary ? "warning" : "accent"}>{kind}</Badge> : null,
            ix.method ? <Mono dim>{ix.method}</Mono> : null,
            ix.definition ? <span title={ix.definition}><Mono dim>{ix.definition}</Mono></span> : null,
          ],
        };
      }),
    },
    ...[false, true].map((incoming): Section => {
      const list = incoming ? details.referencedBy : details.foreignKeys;
      return {
        id: incoming ? "referenced-by" : "foreign-keys",
        title: t(incoming ? "database.table.structure.referencedBy" : "database.table.structure.foreignKeys"),
        icon: incoming ? "lucide:arrow-down-left" : "lucide:arrow-up-right",
        empty: t(incoming ? "database.table.structure.noReferences" : "database.table.structure.noForeignKeys"),
        headers: [h("name"), h(incoming ? "referencingColumns" : "columns"), h(incoming ? "from" : "references"), h("onUpdate"), h("onDelete")],
        rows: list.map((fk) => ({
          key: fk.schema + "." + fk.table + "." + fk.name,
          text: [fk.name, (incoming ? fk.refColumns : fk.columns).join(", "), foreignKeyText(fk, incoming), fk.onUpdate ?? "", fk.onDelete ?? ""],
          cells: [
            <span className="font-medium">{fk.name}</span>,
            <Mono>{(incoming ? fk.refColumns : fk.columns).join(", ")}</Mono>,
            <ForeignKeyLink fk={fk} incoming={incoming} onOpen={onOpen} />,
            fk.onUpdate ? <Mono dim>{fk.onUpdate}</Mono> : null,
            fk.onDelete ? <Mono dim>{fk.onDelete}</Mono> : null,
          ],
        })),
      };
    }),
    {
      id: "constraints",
      title: t("database.table.structure.constraints"),
      icon: "lucide:shield-check",
      empty: t("database.table.structure.noConstraints"),
      headers: [h("name"), h("kind"), h("definition")],
      rows: details.constraints.map((c) => ({
        key: c.name,
        text: [c.name, c.type, c.definition],
        cells: [<span className="font-medium">{c.name}</span>, <Badge>{c.type}</Badge>, <span title={c.definition}><Mono>{c.definition}</Mono></span>],
      })),
    },
    {
      id: "triggers",
      title: t("database.table.structure.triggers"),
      icon: "lucide:zap",
      empty: t("database.table.structure.noTriggers"),
      headers: [h("name"), h("timing"), h("events"), h("definition")],
      rows: details.triggers.map((tr) => ({
        key: tr.name,
        text: [tr.name, tr.timing, tr.events, tr.definition],
        cells: [<span className="font-medium">{tr.name}</span>, <Mono>{tr.timing}</Mono>, <Mono>{tr.events}</Mono>, <span title={tr.definition}><Mono dim>{tr.definition}</Mono></span>],
      })),
    },
  ];
}
