// Entry point for tool tabs. Each tool is its own chunk so the workbench does
// not pay for the ER canvas or the import wizard until a tool tab opens.
import { Component, lazy, Suspense, type ComponentType, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { EmptyState } from "@/components/shared/EmptyState";
import {
  useDatabaseWorkbench,
  type ToolKind,
  type ToolTab,
  type WorkbenchSession,
} from "@/stores/databaseWorkbenchStore";
import { ProgressBar } from "./ProgressBar";
import type { ToolProps } from "./toolParams";

type ToolModule = Promise<{ default: ComponentType<ToolProps> }>;

const named = <K extends string>(load: () => Promise<Record<K, ComponentType<ToolProps>>>, key: K) =>
  lazy((): ToolModule => load().then((m) => ({ default: m[key] })));

const TOOLS: Record<ToolKind, ComponentType<ToolProps>> = {
  "server-monitor": named(() => import("./monitor/ServerMonitor"), "ServerMonitor"),
  users: named(() => import("./users/UsersTool"), "UsersTool"),
  "er-diagram": named(() => import("./er/ErDiagram"), "ErDiagram"),
  "schema-diff": named(() => import("./diff/SchemaDiff"), "SchemaDiff"),
  "data-diff": named(() => import("./diff/DataDiff"), "DataDiff"),
  import: named(() => import("./import/ImportWizard"), "ImportWizard"),
  dump: named(() => import("./dump/DumpTool"), "DumpTool"),
  restore: named(() => import("./dump/RestoreTool"), "RestoreTool"),
  "copy-table": named(() => import("./copy/CopyTable"), "CopyTable"),
};

function Loading() {
  const { t } = useTranslation();
  return (
    <div className="h-full flex items-center justify-center p-8">
      <div className="w-64">
        <ProgressBar value={null} label={t("database.tools.common.loadingTool")} />
      </div>
    </div>
  );
}

function Failure({ message, onRetry }: { message: string; onRetry: () => void }) {
  const { t } = useTranslation();
  return (
    <EmptyState
      icon="lucide:bug"
      title={t("database.tools.common.crashed")}
      body={message}
      action={{ label: t("database.shared.retry"), icon: "lucide:rotate-ccw", onClick: onRetry }}
    />
  );
}

/**
 * Keeps a crashing tool (or a chunk that failed to load) inside its tab
 * instead of blanking the whole workbench. React still has no function
 * component equivalent of an error boundary.
 */
class ToolBoundary extends Component<{ children: ReactNode }, { error: string | null }> {
  state = { error: null as string | null };
  static getDerivedStateFromError(error: unknown) {
    return { error: error instanceof Error ? error.message : String(error) };
  }
  render() {
    if (this.state.error !== null)
      return <Failure message={this.state.error} onRetry={() => this.setState({ error: null })} />;
    return this.props.children;
  }
}

export function ToolTabView({ session, tab }: { session: WorkbenchSession; tab: ToolTab }) {
  const activeSessionId = useDatabaseWorkbench((s) => s.activeSessionId);
  const active = activeSessionId === session.id && session.activeTabId === tab.id;
  const Tool = TOOLS[tab.tool];
  return (
    <div className="h-full min-h-0 flex flex-col bg-(--t-bg-base) text-sm text-(--t-text-primary)">
      <ToolBoundary key={tab.id}>
        <Suspense fallback={<Loading />}>
          <Tool session={session} tab={tab} active={active} />
        </Suspense>
      </ToolBoundary>
    </div>
  );
}
