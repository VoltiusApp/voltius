import { Fragment, type ReactNode } from "react";
import { Icon } from "@iconify/react";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import type { DbTableDetails, DbTriggerNode } from "@/services/database";
import { describeError } from "@/services/backendErrors";
import { activeTab, schemaOf, useDatabaseStore, type DbSessionState } from "@/stores/databaseStore";
import { useCopiedFlash } from "@/hooks/useCopiedFlash";
import { ErrorBanner } from "@/components/shared/ErrorBanner";
import { ToolbarButton } from "@/components/shared/ToolbarButton";
import { COLUMN_LABEL_STYLE } from "@/components/shared/ListGrid";
import { CARD_PANE } from "@/components/shared/paneFrame";
import { FOLDER_ICON_COLOR } from "@/lib/conceptIcons";
import { CONSTRAINT_ICON, TRIGGER_ICON, indexIcon, tableTriggers } from "@/lib/database/schemaObjects";
import { writeClipboard } from "@/utils/clipboard";
import { formatNumber } from "@/utils/localeFormat";
import { SqlPreview } from "./SqlEditor";
import { columnIcon } from "./SchemaTreeRow";

type Layout = "table" | "list";

interface Item {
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
}

interface Section {
  key: "columns" | "indexes" | "constraints" | "triggers";
  heads: [string, string, string, string];
  items: Item[];
}

const join = (parts: (string | null | undefined)[]) => parts.filter(Boolean).join(" · ") || null;

function sections(t: TFunction, details: DbTableDetails, triggers: DbTriggerNode[]): Section[] {
  const head = (key: string) => t(`database.table.head.${key}`);
  return [
    {
      key: "columns",
      heads: [head("name"), head("type"), head("flags"), head("details")],
      items: details.columns.map((c) => ({
        key: c.name,
        icon: columnIcon(c),
        iconColor: c.primary_key ? FOLDER_ICON_COLOR : undefined,
        name: c.name,
        detail: c.type_name,
        flags: [c.primary_key && t("database.table.flag.primaryKey"), !c.nullable && t("database.table.flag.notNull")].filter((f): f is string => !!f),
        note: join([c.default, c.extra, c.comment]),
      })),
    },
    {
      key: "indexes",
      heads: [head("name"), head("columns"), head("flags"), head("definition")],
      items: details.indexes.map((i) => ({
        key: i.name,
        icon: indexIcon(i),
        iconColor: i.primary ? FOLDER_ICON_COLOR : undefined,
        name: i.name,
        detail: i.columns.join(", "),
        flags: [
          i.primary && t("database.table.flag.primary"),
          i.unique && !i.primary && t("database.table.flag.unique"),
          i.method?.toLowerCase(),
        ].filter((f): f is string => !!f),
        note: i.definition,
      })),
    },
    {
      key: "constraints",
      heads: [head("name"), head("columns"), head("kind"), head("definition")],
      items: details.constraints.map((c, n) => ({
        key: c.name ?? `#${n}`,
        icon: CONSTRAINT_ICON[c.kind],
        iconColor: c.kind === "primary_key" ? FOLDER_ICON_COLOR : undefined,
        name: c.name ?? t("database.table.unnamed"),
        muted: !c.name,
        detail: c.columns.join(", "),
        flags: [t(`database.table.kind.${c.kind}`)],
        note: c.definition,
      })),
    },
    {
      key: "triggers",
      heads: [head("name"), head("timing"), "", ""],
      items: triggers.map((tr) => ({ key: tr.name, icon: TRIGGER_ICON, name: tr.name, detail: tr.timing, flags: [], note: null })),
    },
  ];
}

const TEMPLATE = "minmax(10rem, 1.2fr) minmax(8rem, 1fr) minmax(6rem, auto) minmax(12rem, 2fr)";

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

function SectionTable({ section, label }: { section: Section; label: string }) {
  return (
    <section data-db-structure={section.key} className="flex flex-col">
      <h3 className="px-4 pt-4 pb-2 text-xs font-semibold text-(--t-text-secondary)">{label}</h3>
      <div className="grid items-center gap-x-3 px-4 h-7 border-b border-b-(--t-border) text-(--t-text-dim)" style={{ gridTemplateColumns: TEMPLATE }}>
        {section.heads.map((h, i) => <span key={i} className="truncate" style={COLUMN_LABEL_STYLE}>{h}</span>)}
      </div>
      {section.items.map((item) => (
        <div key={item.key} className="grid items-center gap-x-3 px-4 py-1.5 border-b border-b-(--t-border)" style={{ gridTemplateColumns: TEMPLATE }}>
          <ItemName item={item} />
          <span className="truncate font-mono text-xs text-(--t-text-secondary)" title={item.detail}>{item.detail}</span>
          <Flags flags={item.flags} />
          <span className="truncate font-mono text-xs text-(--t-text-dim) select-text" title={item.note ?? undefined}>{item.note}</span>
        </div>
      ))}
    </section>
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
            <div className="flex flex-col gap-1 px-4 py-3 min-w-0">
              <div className="flex items-center gap-2 min-w-0">
                <span className="flex-1 min-w-0"><ItemName item={item} /></span>
                <Flags flags={item.flags} />
              </div>
              {item.detail && <span className="font-mono text-xs break-words text-(--t-text-secondary)">{item.detail}</span>}
              {item.note && <span className="font-mono text-xs break-words text-(--t-text-dim) select-text">{item.note}</span>}
            </div>
          </Fragment>
        ))}
      </div>
    </section>
  );
}

function detailsSummary(t: TFunction, details: DbTableDetails, triggers: DbTriggerNode[]): string {
  const count = (key: string, n: number) => t(`database.table.${key}`, { count: n, n: formatNumber(n) });
  return [
    count("columnCount", details.columns.length),
    count("indexCount", details.indexes.length),
    count("constraintCount", details.constraints.length),
    ...(triggers.length ? [count("triggerCount", triggers.length)] : []),
  ].join(" · ");
}

function Structure({ details, triggers, layout }: { details: DbTableDetails; triggers: DbTriggerNode[]; layout: Layout }) {
  const { t } = useTranslation();
  const Body = layout === "table" ? SectionTable : SectionList;
  return (
    <div data-db-structure-view className={`flex-1 min-h-0 overflow-auto ${layout === "list" ? "pb-4" : "pb-2"}`}>
      {details.comment && <p className="px-4 pt-3 text-sm text-(--t-text-secondary)">{details.comment}</p>}
      {sections(t, details, triggers).filter((s) => s.items.length > 0).map((s) => (
        <Body key={s.key} section={s} label={t(`database.table.${s.key}`)} />
      ))}
    </div>
  );
}

function Ddl({ ddl, engine, layout }: { ddl: string; engine: DbSessionState["engine"]; layout: Layout }) {
  return (
    <div data-db-ddl-view className={layout === "list" ? `flex flex-col flex-1 min-h-0 mx-4 mb-4 overflow-hidden ${CARD_PANE}` : "flex flex-col flex-1 min-h-0"}>
      <SqlPreview engine={engine} text={ddl} fontSize={layout === "list" ? "14px" : undefined} />
    </div>
  );
}

export interface ViewAction { key: string; icon: string; label: string; title?: string; disabled: boolean; onClick: () => void }

export function useDdlActions(sessionId: string, session: DbSessionState): ViewAction[] {
  const { t } = useTranslation();
  const addTab = useDatabaseStore((s) => s.addTab);
  const { copied, flash } = useCopiedFlash(1500);
  const tab = activeTab(session);
  const ddl = tab.details?.ddl ?? null;
  if (tab.view !== "ddl") return [];
  return [
    {
      key: "copy",
      icon: copied ? "lucide:check" : "lucide:copy",
      label: copied ? t("database.workspace.results.copied") : t("common.action.copy"),
      disabled: !ddl,
      onClick: () => { if (ddl) void writeClipboard(ddl).then(() => flash()); },
    },
    {
      key: "open",
      icon: "lucide:square-pen",
      label: t("database.table.openDdl"),
      title: t("database.table.openDdlTip"),
      disabled: !ddl,
      onClick: () => { if (ddl && tab.table) addTab(sessionId, { name: t("database.table.ddlTab", { table: tab.table.table }), text: ddl }); },
    },
  ];
}

function DetailsHeader({ sessionId, session, details, triggers }: {
  sessionId: string; session: DbSessionState; details: DbTableDetails; triggers: DbTriggerNode[];
}) {
  const { t } = useTranslation();
  const actions = useDdlActions(sessionId, session);
  return (
    <div className="flex items-center gap-2 px-3 py-2 shrink-0 border-b border-b-(--t-border)">
      <span className="text-xs text-(--t-text-secondary) tabular-nums whitespace-nowrap truncate">{detailsSummary(t, details, triggers)}</span>
      {actions.length > 0 && (
        <span className="ml-auto flex items-center gap-2">
          {actions.map(({ key, ...a }) => <ToolbarButton key={key} iconSize={14} className="h-7! px-2.5! text-xs!" {...a} />)}
        </span>
      )}
    </div>
  );
}

/** A table tab's Structure or DDL view, with its loading and error states. */
export function TableDetailsView({ sessionId, session, layout, header = true }: {
  sessionId: string; session: DbSessionState; layout: Layout; header?: boolean;
}) {
  const { t } = useTranslation();
  const loadTableView = useDatabaseStore((s) => s.loadTableView);
  const dismissDetailsError = useDatabaseStore((s) => s.dismissDetailsError);
  const tab = activeTab(session);
  const { details, detailsError, detailsLoading, view, table } = tab;
  const triggers = table ? tableTriggers(schemaOf(session, tab.database).tree?.schemas.find((s) => s.name === table.schema), table.table) : [];
  let body: ReactNode = null;
  if (details) body = view === "ddl" ? <Ddl ddl={details.ddl} engine={session.engine} layout={layout} /> : <Structure details={details} triggers={triggers} layout={layout} />;
  else if (detailsLoading) {
    body = (
      <div className="flex flex-1 flex-col items-center justify-center gap-3" role="status">
        <Icon icon="lucide:loader-circle" width={24} className="animate-spin text-(--t-accent)" />
        <span className="text-sm text-(--t-text-secondary)">{t("database.table.loading")}</span>
      </div>
    );
  } else if (!detailsError) {
    body = (
      <div className="flex flex-1 items-center justify-center">
        <ToolbarButton icon="lucide:refresh-cw" iconSize={16} label={t("database.table.refresh")} onClick={() => void loadTableView(sessionId, true)} />
      </div>
    );
  }
  return (
    <>
      {header && details && <DetailsHeader sessionId={sessionId} session={session} details={details} triggers={triggers} />}
      {detailsError && (
        <ErrorBanner
          className={layout === "list" ? "mx-4 mb-2" : "mx-3 mt-3"}
          error={describeError(detailsError, t)}
          onDismiss={() => dismissDetailsError(sessionId)}
        />
      )}
      {body}
    </>
  );
}
