// Entry point of a table tab (contract shared with the workbench shell):
// header with sub-tabs and the "⋯" menu, and the Data / Structure / DDL /
// Relations / Design views. Data and Design stay mounted once visited so
// pending edits and drafts survive switching sub-tabs.
import { useState, type KeyboardEvent, type ReactNode } from "react";
import { Icon } from "@iconify/react";
import { useTranslation } from "react-i18next";
import type { ObjectKind, ObjectRef, TableDetails } from "@/lib/database/types";
import { invalidateCatalog, useObjects, useSchemas, useTableDetails } from "@/stores/databaseCatalogStore";
import { objectKey, useDatabaseWorkbench, type TableTab, type TableView, type WorkbenchSession } from "@/stores/databaseWorkbenchStore";
import { OBJECT_KIND_ICON } from "../icons";
import { objectTitle } from "../tabModel";
import { DataView } from "./DataView";
import { DdlView } from "./DdlView";
import { TableDesigner } from "./designer/TableDesigner";
import { RelationsView } from "./RelationsView";
import { StructureView } from "./StructureView";
import { TableActionsMenu } from "./TableActionsMenu";
import { subTabIndex } from "./tableKeys";
import { openObjectTab } from "./tableNavigation";
import { TableSubTabs, subTabId, viewsFor } from "./TableSubTabs";
import { displayName, formatCount } from "./tableSupport";
import { Notice, NoticeButton } from "./TableUi";

const STRUCTURED = new Set<ObjectKind>(["table", "view", "materialized-view"]);
/** Views that keep their state while hidden. */
const KEEP_MOUNTED = new Set<TableView>(["data", "design"]);

export function TableTabView({ session, tab }: { session: WorkbenchSession; tab: TableTab }) {
  const { t } = useTranslation();
  const object = tab.object;
  const isNew = object.name === "";
  const views = viewsFor(object.kind, isNew);
  const view = views.includes(tab.view) ? tab.view : views[0];
  const structured = !isNew && STRUCTURED.has(object.kind);
  const details = useTableDetails(session, structured ? object : null);
  const objects = useObjects(session, structured ? object.schema : null, object.kind);
  const dbObject = objects.data?.find((o) => o.name === object.name);
  const schemas = useSchemas(session);
  const defaultSchema = schemas.data?.find((s) => s.isDefault)?.name;
  const [visited, setVisited] = useState<TableView[]>([view]);
  const [dataToken, setDataToken] = useState(0);
  const [structureToken, setStructureToken] = useState(0);
  if (!visited.includes(view)) setVisited([...visited, view]);
  // Keep showing the last loaded structure while it reloads after an
  // invalidation, so Data and Design (with pending edits) stay mounted.
  const identity = objectKey(object);
  const [lastDetails, setLastDetails] = useState<{ identity: string; data: TableDetails } | null>(null);
  if (details.data && (lastDetails?.data !== details.data || lastDetails.identity !== identity))
    setLastDetails({ identity, data: details.data });
  const shown = details.data ?? (lastDetails?.identity === identity ? lastDetails.data : undefined);

  const select = (next: TableView) => useDatabaseWorkbench.getState().updateTab(session.id, tab.id, { view: next });
  const openTable = (ref: ObjectRef) => openObjectTab(session.id, ref, { defaultSchema });
  const refreshMeta = () => {
    invalidateCatalog(session.id, object.schema);
    setStructureToken((n) => n + 1);
  };
  const onApplied = (ref: ObjectRef) => {
    invalidateCatalog(session.id, object.schema);
    if (ref.name !== object.name)
      useDatabaseWorkbench.getState().updateTab(session.id, tab.id, { object: ref, title: objectTitle(ref, defaultSchema) });
    setStructureToken((n) => n + 1);
  };
  const onKeyDown = (e: KeyboardEvent) => {
    const index = subTabIndex(e);
    if (index !== null && views[index]) {
      e.preventDefault();
      select(views[index]);
    }
  };

  const body = (v: TableView): ReactNode => {
    if (v === "ddl") return <DdlView session={session} object={object} reloadToken={structureToken} />;
    if (v === "design" && isNew) return <TableDesigner key="new" session={session} tab={tab} details={null} onApplied={onApplied} />;
    if (!shown) return <DetailsState status={details.status} error={details.error} onRetry={details.reload} />;
    switch (v) {
      case "data":
        return <DataView key={object.name} session={session} tab={tab} details={shown} object={dbObject} reloadToken={dataToken} defaultSchema={defaultSchema} />;
      case "structure":
        return <StructureView details={shown} onOpenTable={openTable} />;
      case "relations":
        return <RelationsView details={shown} onOpenTable={openTable} />;
      case "design":
        return <TableDesigner key={object.name} session={session} tab={tab} details={shown} onApplied={onApplied} />;
    }
  };
  const mounted = views.filter((v) => v === view || (KEEP_MOUNTED.has(v) && visited.includes(v)));

  return (
    <div className="flex flex-col h-full min-h-0 bg-(--t-bg-base)" onKeyDown={onKeyDown}>
      <header className="flex items-center gap-2 h-9 pl-3 pr-1.5 border-b border-(--t-border) bg-(--t-bg-toolbar) shrink-0">
        <Icon icon={isNew ? "lucide:table-properties" : OBJECT_KIND_ICON[object.kind]} width={15} className="text-(--t-accent) shrink-0" />
        <h2 className="text-[13px] font-semibold text-(--t-text-primary) truncate max-w-[22rem]" title={isNew ? undefined : displayName(object)}>
          {isNew ? t("database.table.newTable") : displayName(object)}
        </h2>
        <span className="text-[11px] text-(--t-text-dim) shrink-0">{t("database.shared.objectKind." + object.kind)}</span>
        <span aria-hidden className="mx-1 h-4 w-px bg-(--t-border)" />
        <TableSubTabs tabId={tab.id} views={views} active={view} onChange={select} />
        <span className="flex-1" />
        {shown?.rowEstimate !== undefined && (
          <span className="text-[11px] text-(--t-text-dim) tabular-nums shrink-0" title={t("database.table.estimateHint")}>
            {t("database.table.estimate", { count: shown.rowEstimate, formatted: formatCount(shown.rowEstimate) })}
          </span>
        )}
        {!isNew && (
          <TableActionsMenu
            session={session}
            tabId={tab.id}
            object={object}
            defaultSchema={defaultSchema}
            onRefresh={refreshMeta}
            onDataChanged={() => setDataToken((n) => n + 1)}
          />
        )}
      </header>
      <div className="relative flex-1 min-h-0">
        {mounted.map((v) => (
          <div
            key={v}
            role="tabpanel"
            id={subTabId(tab.id, v) + "-panel"}
            aria-labelledby={views.length > 1 ? subTabId(tab.id, v) : undefined}
            hidden={v !== view}
            className="absolute inset-0 flex flex-col"
          >
            {body(v)}
          </div>
        ))}
      </div>
    </div>
  );
}

function DetailsState({ status, error, onRetry }: { status: string; error?: string; onRetry: () => void }) {
  const { t } = useTranslation();
  if (status === "error")
    return (
      <Notice tone="error" action={<NoticeButton label={t("database.shared.retry")} onClick={onRetry} />}>
        {t("database.table.detailsFailed", { error })}
      </Notice>
    );
  return (
    <div className="flex items-center justify-center gap-2 h-full text-xs text-(--t-text-dim)">
      <Icon icon="lucide:loader-circle" width={14} className="animate-spin" />
      {t("database.shared.loading")}
    </div>
  );
}
