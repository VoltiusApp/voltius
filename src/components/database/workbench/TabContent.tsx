// Tab views of one session. The most recently visited tabs stay mounted
// (hidden) so editor text, results and grid state survive switching; older
// ones unmount to bound memory. Each view loads lazily and is isolated by an
// error boundary so one failing tab cannot take the workbench down.
import { Component, lazy, Suspense, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Icon } from "@iconify/react";
import type { WorkbenchSession, WorkbenchTab } from "@/stores/databaseWorkbenchStore";
import { tabElementId } from "./TabStrip";
import { touchKeepAlive } from "./tabModel";

const QueryTabView = lazy(() =>
  import("./query/QueryTabView").then((m) => ({ default: m.QueryTabView })),
);
const TableTabView = lazy(() =>
  import("./table/TableTabView").then((m) => ({ default: m.TableTabView })),
);
const ToolTabView = lazy(() =>
  import("./tools/ToolTabView").then((m) => ({ default: m.ToolTabView })),
);

function TabView({ session, tab }: { session: WorkbenchSession; tab: WorkbenchTab }) {
  if (tab.kind === "query") return <QueryTabView session={session} tab={tab} />;
  if (tab.kind === "table") return <TableTabView session={session} tab={tab} />;
  return <ToolTabView session={session} tab={tab} />;
}

function Loading() {
  const { t } = useTranslation();
  return (
    <div className="flex flex-1 items-center justify-center gap-2 text-xs text-(--t-text-dim)">
      <Icon icon="lucide:loader-circle" width={14} className="animate-spin" />
      {t("database.shared.loading")}
    </div>
  );
}

function Crashed({ error, onRetry }: { error: unknown; onRetry: () => void }) {
  const { t } = useTranslation();
  return (
    <div role="alert" className="flex flex-1 flex-col items-center justify-center gap-3 p-6 text-center">
      <Icon icon="lucide:octagon-alert" width={22} className="text-(--t-status-error)" />
      <p className="text-sm font-medium text-(--t-text-primary)">
        {t("database.workbench.tabs.crashed")}
      </p>
      <p className="max-w-[32rem] text-xs font-mono text-(--t-text-dim) break-words">{String(error)}</p>
      <button type="button" className="btn btn-secondary px-3 py-1.5 rounded-lg text-xs" onClick={onRetry}>
        {t("database.workbench.tabs.reload")}
      </button>
    </div>
  );
}

// React 19 still has no hook for render errors, so this one stays a class.
class TabBoundary extends Component<{ children: ReactNode }, { error: unknown; failed: boolean }> {
  state = { error: null as unknown, failed: false };

  static getDerivedStateFromError(error: unknown) {
    return { error, failed: true };
  }

  render() {
    if (this.state.failed)
      return <Crashed error={this.state.error} onRetry={() => this.setState({ error: null, failed: false })} />;
    return this.props.children;
  }
}

export function TabContent({ session }: { session: WorkbenchSession }) {
  const [alive, setAlive] = useState<readonly string[]>([]);
  const next = touchKeepAlive(
    alive,
    session.activeTabId,
    session.tabs.map((tab) => tab.id),
  );
  // Adjusting state while rendering: React re-renders right away without committing the stale list.
  if (next !== alive) setAlive(next);
  const mounted = new Set(next);
  return (
    <div className="relative flex-1 min-h-0">
      {session.tabs
        .filter((tab) => mounted.has(tab.id))
        .map((tab) => (
          <div
            key={tab.id}
            role="tabpanel"
            aria-labelledby={tabElementId(session.id, tab.id)}
            hidden={tab.id !== session.activeTabId}
            className="absolute inset-0 flex flex-col min-h-0 min-w-0"
          >
            <TabBoundary>
              <Suspense fallback={<Loading />}>
                <TabView session={session} tab={tab} />
              </Suspense>
            </TabBoundary>
          </div>
        ))}
    </div>
  );
}
