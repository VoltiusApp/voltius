import type { ReactNode } from "react";
import { Icon } from "@iconify/react";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import type { Connection } from "@/types";
import type { DbTableDetails, DbTriggerNode } from "@/services/database";
import { describeError } from "@/services/backendErrors";
import { activeTab, activeTransaction, schemaOf, useDatabaseStore, useDbConnected, type DbSessionState } from "@/stores/databaseStore";
import { useDatabaseDesignStore, useDesign } from "@/stores/databaseDesignStore";
import { useCopiedFlash } from "@/hooks/useCopiedFlash";
import { ErrorBanner } from "@/components/shared/ErrorBanner";
import { ToolbarButton } from "@/components/shared/ToolbarButton";
import { CARD_PANE } from "@/components/shared/paneFrame";
import { FOLDER_ICON_COLOR } from "@/lib/conceptIcons";
import { CONSTRAINT_ICON, indexIcon, tableTriggers } from "@/lib/database/schemaObjects";
import { DB_TOOLS, designUnavailable, toolUnavailable } from "@/lib/database/tools";
import { writeClipboard } from "@/utils/clipboard";
import { formatNumber } from "@/utils/localeFormat";
import { SqlPreview } from "./SqlEditor";
import { columnIcon } from "./SchemaTreeRow";
import { DetailSections, ReloadButton, detailsScroll, triggersSection, type Layout, type Section } from "./detailSections";
import { RelationsView, relationsSummary } from "./RelationsView";
import { tabShowsView } from "./tableViews";
import { TableDesigner } from "../designer/TableDesigner";
import { reasonTitle } from "@/components/shared/greyed";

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
    triggersSection(t, triggers),
  ];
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
  return (
    <div data-db-structure-view className={detailsScroll(layout)}>
      {details.comment && <p className="px-4 pt-3 text-sm text-(--t-text-secondary)">{details.comment}</p>}
      <DetailSections
        layout={layout}
        sections={sections(t, details, triggers).filter((s) => s.items.length > 0)}
        label={(key) => t(`database.table.${key}`)}
      />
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

/** `reason` greys the action out and says why. */
export interface ViewAction { key: string; icon: string; label: string; title?: string; disabled: boolean; reason?: string; onClick: () => void }

export function useViewActions(sessionId: string, session: DbSessionState, mobile: boolean, readOnly: boolean): ViewAction[] {
  const { t } = useTranslation();
  const addTab = useDatabaseStore((s) => s.addTab);
  const openTool = useDatabaseStore((s) => s.openTool);
  const edit = useDatabaseDesignStore((s) => s.edit);
  const connected = useDbConnected(sessionId);
  const { copied, flash } = useCopiedFlash(1500);
  const tab = activeTab(session);
  const ddl = tab.details?.ddl ?? null;
  if (tab.view === "structure") {
    const why = designUnavailable({
      engine: session.engine, readOnly, connected, mobile, view: tabShowsView(session), transaction: activeTransaction(session) !== null,
    });
    return [{
      key: "design",
      icon: "lucide:pencil",
      label: t("database.design.edit"),
      disabled: !tab.details,
      reason: why ? t(why) : undefined,
      onClick: () => edit(sessionId, tab.id),
    }];
  }
  if (tab.view === "relations") {
    const why = toolUnavailable("er-diagram", { engine: session.engine, readOnly: false, connected, mobile })
      ?? (tabShowsView(session) ? "database.table.relations.viewHasNone" : null);
    return [{
      key: "er",
      icon: DB_TOOLS["er-diagram"].icon,
      label: t("database.tools.er.show"),
      disabled: false,
      reason: why ? t(why) : undefined,
      onClick: () => { if (tab.table) openTool(sessionId, "er-diagram", { table: tab.table, database: tab.database }); },
    }];
  }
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

function DetailsHeader({ sessionId, session, summary, readOnly }: { sessionId: string; session: DbSessionState; summary: string; readOnly: boolean }) {
  const actions = useViewActions(sessionId, session, false, readOnly);
  return (
    <div className="flex items-center gap-2 px-3 py-2 shrink-0 border-b border-b-(--t-border)">
      <span className="text-xs text-(--t-text-secondary) tabular-nums whitespace-nowrap truncate">{summary}</span>
      {actions.length > 0 && (
        <span className="ml-auto flex items-center gap-2">
          {actions.map(({ key, reason, title, onClick, ...a }) => (
            <ToolbarButton
              key={key}
              data-view-action={key}
              iconSize={14}
              className="h-7! px-2.5! text-xs!"
              {...a}
              {...reasonTitle(reason, title)}
              aria-disabled={!!reason || undefined}
              onClick={reason ? undefined : onClick}
            />
          ))}
        </span>
      )}
    </div>
  );
}

/** A table tab's Structure, DDL or Relations view, with its loading and error states. */
export function TableDetailsView({ sessionId, session, layout, header = true, connection }: {
  sessionId: string; session: DbSessionState; layout: Layout; header?: boolean; connection?: Connection;
}) {
  const { t } = useTranslation();
  const dismissDetailsError = useDatabaseStore((s) => s.dismissDetailsError);
  const tab = activeTab(session);
  const designing = !!useDesign(tab.id) && tab.view === "structure" && layout === "table";
  if (designing && connection) return <TableDesigner sessionId={sessionId} tabId={tab.id} session={session} connection={connection} />;
  const { details, detailsLoading, view, table } = tab;
  const detailsError = tab.detailsError ?? (view === "relations" ? tab.referencesError : null);
  const triggers = table ? tableTriggers(schemaOf(session, tab.database).tree?.schemas.find((s) => s.name === table.schema), table.table) : [];
  const summary = details && (view === "relations" ? relationsSummary(t, details, tab.references) : detailsSummary(t, details, triggers));
  let body: ReactNode = null;
  if (details) {
    body = view === "ddl" ? <Ddl ddl={details.ddl} engine={session.engine} layout={layout} />
      : view === "relations" ? <RelationsView sessionId={sessionId} session={session} layout={layout} />
      : <Structure details={details} triggers={triggers} layout={layout} />;
  } else if (detailsLoading) {
    body = (
      <div className="flex flex-1 flex-col items-center justify-center gap-3" role="status">
        <Icon icon="lucide:loader-circle" width={24} className="animate-spin text-(--t-accent)" />
        <span className="text-sm text-(--t-text-secondary)">{t("database.table.loading")}</span>
      </div>
    );
  } else if (!detailsError) {
    body = (
      <div className="flex flex-1 items-center justify-center">
        <ReloadButton sessionId={sessionId} />
      </div>
    );
  }
  return (
    <>
      {header && summary && <DetailsHeader sessionId={sessionId} session={session} summary={summary} readOnly={!!connection?.database?.read_only} />}
      {!header && summary && view === "relations" && (
        <p data-db-relations-summary className="shrink-0 px-6 pb-1 text-sm text-(--t-text-secondary) tabular-nums">{summary}</p>
      )}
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
