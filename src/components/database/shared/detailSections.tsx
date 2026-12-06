import { Fragment, type ReactNode } from "react";
import { Icon } from "@iconify/react";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import type { DbTriggerNode } from "@/services/database";
import { TRIGGER_ICON } from "@/lib/database/schemaObjects";
import { useDatabaseStore } from "@/stores/databaseStore";
import { COLUMN_LABEL_STYLE } from "@/components/shared/ListGrid";
import { CARD_PANE } from "@/components/shared/paneFrame";
import { ToolbarButton } from "@/components/shared/ToolbarButton";

export type Layout = "table" | "list";

export interface Item {
  key: string;
  icon: string;
  iconColor?: string;
  name: string;
  muted?: boolean;
  /** Type, or the columns an index or constraint covers. */
  detail: string;
  flags: string[];
  /** Default, extra clause, comment or definition. */
  note: string | null;
  onOpen?: () => void;
}

export interface Section {
  key: string;
  heads: [string, string, string, string];
  items: Item[];
}

const noteSelect = (item: Item) => (item.onOpen ? "" : " select-text");

const TEMPLATE = "minmax(10rem, 1.2fr) minmax(8rem, 1fr) minmax(6rem, auto) minmax(12rem, 2fr)";
export const SUBGRID_ROW = "col-span-full grid grid-cols-subgrid items-center px-4 border-b border-b-(--t-border)";

function Flags({ flags }: { flags: string[] }) {
  return (
    <span className="flex flex-wrap items-center gap-1 min-w-0">
      {flags.map((f) => (
        <span key={f} className="px-1.5 py-px rounded-md text-[0.6875rem] font-semibold whitespace-nowrap bg-(--t-bg-input) text-(--t-text-secondary)">{f}</span>
      ))}
    </span>
  );
}

function ItemName({ item }: { item: Item }) {
  return (
    <span className="flex items-center gap-2 min-w-0">
      <Icon icon={item.icon} width={14} className="shrink-0 text-(--t-text-dim)" style={item.iconColor ? { color: item.iconColor } : undefined} />
      <span className={`truncate text-sm ${item.muted ? "italic text-(--t-text-dim)" : "text-(--t-text-primary)"}`} title={item.name}>{item.name}</span>
    </span>
  );
}

function Row({ item, className, children }: { item: Item; className: string; children: ReactNode }) {
  if (!item.onOpen) return <div className={className}>{children}</div>;
  return (
    <button type="button" className={`${className} w-full text-left cursor-pointer hover:bg-(--t-bg-card-hover) active:bg-(--t-bg-card-hover)`} onClick={item.onOpen}>
      {children}
    </button>
  );
}

export function SectionFrame({ sectionKey, label, heads, children }: { sectionKey: string; label: string; heads: readonly string[]; children: ReactNode }) {
  return (
    <section data-db-structure={sectionKey} className="col-span-full grid grid-cols-subgrid">
      <h3 className="col-span-full px-4 pt-4 pb-2 text-xs font-semibold text-(--t-text-secondary)">{label}</h3>
      <div className={`${SUBGRID_ROW} h-7 text-(--t-text-dim)`}>
        {heads.map((h, i) => <span key={i} className="truncate" style={COLUMN_LABEL_STYLE}>{h}</span>)}
      </div>
      {children}
    </section>
  );
}

function SectionTable({ section, label }: { section: Section; label: string }) {
  return (
    <SectionFrame sectionKey={section.key} label={label} heads={section.heads}>
      {section.items.map((item) => (
        <Row key={item.key} item={item} className={`${SUBGRID_ROW} py-1.5`}>
          <ItemName item={item} />
          <span className="truncate font-mono text-xs text-(--t-text-secondary)" title={item.detail}>{item.detail}</span>
          <Flags flags={item.flags} />
          <span className={`truncate font-mono text-xs text-(--t-text-dim)${noteSelect(item)}`} title={item.note ?? undefined}>{item.note}</span>
        </Row>
      ))}
    </SectionFrame>
  );
}

function SectionList({ section, label }: { section: Section; label: string }) {
  return (
    <section data-db-structure={section.key} className="flex flex-col">
      <h3 className="px-6 pt-4 pb-2 text-xs font-semibold text-(--t-text-secondary)">{label}</h3>
      <div className={`mx-4 ${CARD_PANE}`}>
        {section.items.map((item, i) => (
          <Fragment key={item.key}>
            {i > 0 && <div className="h-px mx-4 bg-(--t-border)" />}
            <Row item={item} className="flex flex-col gap-1 px-4 py-3 min-w-0">
              <ItemName item={item} />
              {item.detail && <span className="font-mono text-xs break-words text-(--t-text-secondary)">{item.detail}</span>}
              {item.flags.length > 0 && <Flags flags={item.flags} />}
              {item.note && <span className={`font-mono text-xs break-words text-(--t-text-dim)${noteSelect(item)}`}>{item.note}</span>}
            </Row>
          </Fragment>
        ))}
      </div>
    </section>
  );
}

export const triggersSection = (t: TFunction, triggers: DbTriggerNode[]): Section => ({
  key: "triggers",
  heads: [t("database.table.head.name"), t("database.table.head.timing"), "", ""],
  items: triggers.map((tr) => ({ key: tr.name, icon: TRIGGER_ICON, name: tr.name, detail: tr.timing, flags: [], note: null })),
});

export function DetailSections({ layout, sections, label }: { layout: Layout; sections: Section[]; label: (key: string) => string }) {
  if (layout === "list") return <>{sections.map((s) => <SectionList key={s.key} section={s} label={label(s.key)} />)}</>;
  return (
    <div data-db-sections className="grid gap-x-3" style={{ gridTemplateColumns: TEMPLATE }}>
      {sections.map((s) => <SectionTable key={s.key} section={s} label={label(s.key)} />)}
    </div>
  );
}

export function ReloadButton({ sessionId }: { sessionId: string }) {
  const { t } = useTranslation();
  const loadTableView = useDatabaseStore((s) => s.loadTableView);
  return <ToolbarButton icon="lucide:refresh-cw" iconSize={16} label={t("database.table.refresh")} onClick={() => void loadTableView(sessionId, true)} />;
}

export const detailsScroll = (layout: Layout) => `flex-1 min-h-0 overflow-auto ${layout === "list" ? "pb-4" : "pb-2"}`;
