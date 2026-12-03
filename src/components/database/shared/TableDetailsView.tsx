import { Fragment, useMemo, type ReactNode } from "react";
import { Icon } from "@iconify/react";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import CodeMirror from "@uiw/react-codemirror";
import { EditorView } from "@codemirror/view";
import { sql } from "@codemirror/lang-sql";
import type { DbTableDetails } from "@/services/database";
import { describeError } from "@/services/backendErrors";
import { activeTab, useDatabaseStore, type DbSessionState } from "@/stores/databaseStore";
import { useCmTheme } from "@/components/filetransfer/editor/useCmTheme";
import { useCopiedFlash } from "@/hooks/useCopiedFlash";
import { ErrorBanner } from "@/components/shared/ErrorBanner";
import { ToolbarButton } from "@/components/shared/ToolbarButton";
import { COLUMN_LABEL_STYLE } from "@/components/shared/ListGrid";
import { CARD_PANE } from "@/components/shared/paneFrame";
import { FOLDER_ICON_COLOR } from "@/lib/conceptIcons";
import { writeClipboard } from "@/utils/clipboard";
import { formatNumber } from "@/utils/localeFormat";
import { DIALECTS } from "./SqlEditor";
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
  key: "columns" | "indexes" | "constraints";
  heads: [string, string, string, string];
  items: Item[];
}

const join = (parts: (string | null | undefined)[]) => parts.filter(Boolean).join(" · ") || null;

function sections(t: TFunction, details: DbTableDetails): Section[] {
  const head = (key: string) => t(`database.table.head.${key}`);
  return [
    {
      key: "columns",
      heads: [head("name"), head("type"), head("flags"), head("default")],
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
        icon: i.primary ? "lucide:key-round" : "lucide:list-tree",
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
        icon: c.kind === "primary_key" ? "lucide:key-round" : c.kind === "foreign_key" ? "lucide:link" : c.kind === "unique" ? "lucide:fingerprint" : "lucide:shield-check",
        iconColor: c.kind === "primary_key" ? FOLDER_ICON_COLOR : undefined,
        name: c.name ?? t("database.table.unnamed"),
        muted: !c.name,
        detail: c.columns.join(", "),
        flags: [t(`database.table.kind.${c.kind}`)],
        note: c.definition,
      })),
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
        {section.heads.map((h) => <span key={h} className="truncate" style={COLUMN_LABEL_STYLE}>{h}</span>)}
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

export function detailsSummary(t: TFunction, details: DbTableDetails): string {
  const count = (key: string, n: number) => t(`database.table.${key}`, { count: n, n: formatNumber(n) });
  return [
    count("columnCount", details.columns.length),
    count("indexCount", details.indexes.length),
    count("constraintCount", details.constraints.length),
  ].join(" · ");
}

function Structure({ details, layout }: { details: DbTableDetails; layout: Layout }) {
  const { t } = useTranslation();
  const Body = layout === "table" ? SectionTable : SectionList;
  return (
    <div data-db-structure-view className={`flex-1 min-h-0 overflow-auto ${layout === "list" ? "pb-4" : "pb-2"}`}>
      {details.comment && <p className="px-4 pt-3 text-sm text-(--t-text-secondary)">{details.comment}</p>}
      {sections(t, details).filter((s) => s.items.length > 0).map((s) => (
        <Body key={s.key} section={s} label={t(`database.table.${s.key}`)} />
      ))}
    </div>
  );
}

function Ddl({ ddl, engine, layout }: { ddl: string; engine: DbSessionState["engine"]; layout: Layout }) {
  const themeExt = useCmTheme();
  const extensions = useMemo(
    () => [...themeExt, sql({ dialect: DIALECTS[engine], upperCaseKeywords: true }), EditorView.lineWrapping],
    [themeExt, engine],
  );
  return (
    <div data-db-ddl-view className={layout === "list" ? `flex flex-col flex-1 min-h-0 mx-4 mb-4 overflow-hidden ${CARD_PANE}` : "flex flex-col flex-1 min-h-0"}>
      <CodeMirror
        value={ddl}
        editable={false}
        readOnly
        extensions={extensions}
        basicSetup={{ lineNumbers: layout === "table", foldGutter: false, highlightActiveLine: false, highlightActiveLineGutter: false }}
        className="flex-1 min-h-0 overflow-auto"
        height="100%"
        style={layout === "list" ? { fontSize: "14px" } : undefined}
      />
    </div>
  );
}

export function useDdlActions(sessionId: string, session: DbSessionState) {
  const { t } = useTranslation();
  const addTab = useDatabaseStore((s) => s.addTab);
  const { copied, flash } = useCopiedFlash(1500);
  const tab = activeTab(session);
  const ddl = tab.details?.ddl ?? null;
  return {
    ddl,
    copied,
    copy: () => { if (ddl) void writeClipboard(ddl).then(() => flash()); },
    open: () => { if (ddl && tab.table) addTab(sessionId, { name: t("database.table.ddlTab", { table: tab.table.table }), text: ddl }); },
  };
}

function DdlHeader({ sessionId, session }: { sessionId: string; session: DbSessionState }) {
  const { t } = useTranslation();
  const { ddl, copied, copy, open } = useDdlActions(sessionId, session);
  return (
    <>
      <ToolbarButton
        icon={copied ? "lucide:check" : "lucide:copy"}
        iconSize={14}
        label={copied ? t("database.workspace.results.copied") : t("common.action.copy")}
        className="h-7! px-2.5! text-xs!"
        disabled={!ddl}
        onClick={copy}
      />
      <ToolbarButton
        icon="lucide:square-pen"
        iconSize={14}
        label={t("database.table.openDdl")}
        title={t("database.table.openDdlTip")}
        className="h-7! px-2.5! text-xs!"
        disabled={!ddl}
        onClick={open}
      />
    </>
  );
}

/** A table tab's Structure or DDL view, with its loading and error states. */
export function TableDetailsView({ sessionId, session, layout, header = true }: {
  sessionId: string; session: DbSessionState; layout: Layout; header?: boolean;
}) {
  const { t } = useTranslation();
  const loadTableView = useDatabaseStore((s) => s.loadTableView);
  const tab = activeTab(session);
  const { details, detailsError, detailsLoading, view } = tab;
  let body: ReactNode = null;
  if (details) body = view === "ddl" ? <Ddl ddl={details.ddl} engine={session.engine} layout={layout} /> : <Structure details={details} layout={layout} />;
  else if (detailsLoading) {
    body = (
      <div className="flex flex-1 flex-col items-center justify-center gap-3" role="status">
        <Icon icon="lucide:loader-circle" width={24} className="animate-spin text-(--t-accent)" />
        <span className="text-sm text-(--t-text-secondary)">{t("database.table.loading")}</span>
      </div>
    );
  }
  return (
    <>
      {header && details && (
        <div className="flex items-center gap-2 px-3 py-2 shrink-0 border-b border-b-(--t-border)">
          <span className="text-xs text-(--t-text-secondary) tabular-nums whitespace-nowrap truncate">{detailsSummary(t, details)}</span>
          {view === "ddl" && <span className="ml-auto flex items-center gap-2"><DdlHeader sessionId={sessionId} session={session} /></span>}
        </div>
      )}
      {detailsError && (
        <ErrorBanner
          className={layout === "list" ? "mx-4 mb-2" : "mx-3 mt-3"}
          error={describeError(detailsError, t)}
          onDismiss={() => void loadTableView(sessionId, true)}
        />
      )}
      {body}
    </>
  );
}
