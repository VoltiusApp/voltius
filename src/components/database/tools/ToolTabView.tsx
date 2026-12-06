import type { ComponentType } from "react";
import { Icon } from "@iconify/react";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import type { Connection } from "@/types";
import { activeTab, type DbQueryTab, type DbSessionState } from "@/stores/databaseStore";
import { DB_TOOLS, serverWide, type DbToolKind } from "@/lib/database/tools";
import { tableLabel } from "@/lib/database/sql";
import { DATABASE_ENGINE } from "@/lib/database/engines";
import { connectionDisplayName } from "@/utils/connectionDisplayName";
import { CARD_PANE } from "@/components/shared/paneFrame";
import { ImportTool } from "./import/ImportTool";
import { DumpTool } from "./dump/DumpTool";
import { ErDiagramTool } from "./er/ErDiagramTool";
import { RestoreTool } from "./restore/RestoreTool";
import { DataDiffTool } from "./diff/DataDiffTool";
import { SchemaDiffTool } from "./diff/SchemaDiffTool";
import { CopyTool } from "./copy/CopyTool";
import { MonitorTool } from "./monitor/MonitorTool";
import { UsersTool } from "./users/UsersTool";
import { NewTableTool } from "./design/NewTableTool";
import { toolDatabase } from "./shared/toolDatabase";

export interface ToolViewProps {
  sessionId: string;
  session: DbSessionState;
  tab: DbQueryTab;
  connection: Connection;
  connected: boolean;
  layout: "desktop" | "mobile";
}

export const TOOL_VIEWS: Record<DbToolKind, ComponentType<ToolViewProps>> = {
  import: ImportTool, dump: DumpTool, restore: RestoreTool, "schema-diff": SchemaDiffTool, "data-diff": DataDiffTool, "copy-table": CopyTool,
  "new-table": NewTableTool, users: UsersTool, "er-diagram": ErDiagramTool, monitor: MonitorTool,
};

export function toolTabHeading(t: TFunction, session: DbSessionState, tab: DbQueryTab, connection: Connection) {
  if (!tab.tool) return null;
  const tool = DB_TOOLS[tab.tool.kind];
  const table = tab.tool.table ? tableLabel(session.engine, tab.tool.table) : tab.tool.schema;
  const where = serverWide(tab.tool.kind)
    ? [connectionDisplayName(connection), DATABASE_ENGINE[session.engine].label]
    : [table, toolDatabase(session, tab)];
  return { kind: tab.tool.kind, tool, title: t(tool.labelKey), detail: where.filter(Boolean).join(" · ") };
}

export function ToolTabView({ sessionId, session, connection, connected }: {
  sessionId: string; session: DbSessionState; connection: Connection; connected: boolean;
}) {
  const { t } = useTranslation();
  const tab = activeTab(session);
  const heading = toolTabHeading(t, session, tab, connection);
  if (!heading) return null;
  const Body = TOOL_VIEWS[heading.kind];
  return (
    <div data-db-tool={heading.kind} className={`relative flex flex-col flex-1 min-h-0 ${CARD_PANE}`}>
      <div className="flex items-center gap-2 px-3 py-2 shrink-0 border-b border-b-(--t-border)">
        <Icon icon={heading.tool.icon} width={16} className="shrink-0 text-(--t-accent)" />
        <h2 className="shrink-0 text-sm font-semibold text-(--t-text-primary)" title={t(heading.tool.descriptionKey)}>{heading.title}</h2>
        <span className="min-w-0 truncate text-xs text-(--t-text-dim)">{heading.detail}</span>
      </div>
      <Body key={tab.id} sessionId={sessionId} session={session} tab={tab} connection={connection} connected={connected} layout="desktop" />
    </div>
  );
}
