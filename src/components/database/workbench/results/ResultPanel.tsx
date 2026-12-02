// Result area of the query tab: a tab per result set ("Result 1 · 120 rows")
// and a "Messages" tab with every executed statement.
import { useEffect, useId, useState } from "react";
import { useTranslation } from "react-i18next";
import { Icon } from "@iconify/react";
import type { ResultSet } from "@/lib/database/types";
import type { WorkbenchSession } from "@/stores/databaseWorkbenchStore";
import type { ExecutedResult } from "./executedResult";
import { MessagesView } from "./MessagesView";
import { ResultGrid } from "./ResultGrid";
import { ResultTabs, type ResultTab } from "./ResultTabs";

export type { ExecutedResult } from "./executedResult";

export interface ResultPanelProps {
  session: WorkbenchSession;
  /** Query tab that shows the results; pending grid edits count as its unsaved work. */
  tabId: string;
  results: ExecutedResult[];
  running?: boolean;
  /** Epoch ms when the current run started (running timer). */
  startedAt?: number | null;
  /** Re-runs a truncated read-only result with the maximum row limit. */
  onLoadAll?: (result: ExecutedResult) => void;
  /** Re-runs a result after its edits were applied. */
  onReload?: (result: ExecutedResult) => void;
  /** Selects the statement of a result in the editor. */
  onJumpTo?: (result: ExecutedResult) => void;
  /** Shown when nothing ran yet. */
  emptyHint?: string;
}

interface GridEntry {
  key: string;
  result: ExecutedResult;
  set: ResultSet;
  index: number;
}

const MESSAGES = "messages";

function gridEntries(results: ExecutedResult[]): GridEntry[] {
  const entries: GridEntry[] = [];
  for (const result of results)
    result.sets.forEach((set, i) => {
      if (set.columns.length)
        entries.push({ key: result.id + ":" + i, result, set, index: entries.length + 1 });
    });
  return entries;
}

function defaultTab(results: ExecutedResult[], grids: GridEntry[]): string {
  if (results.some((r) => r.error) || !grids.length) return MESSAGES;
  return grids[0].key;
}

function RunningTimer({ startedAt }: { startedAt: number }) {
  const { t } = useTranslation();
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 100);
    return () => clearInterval(id);
  }, []);
  return (
    <span role="status" className="inline-flex items-center gap-1.5 tabular-nums">
      <Icon icon="lucide:loader-circle" width={12} className="animate-spin text-(--t-accent)" />
      {t("database.results.running", { seconds: ((now - startedAt) / 1000).toFixed(1) })}
    </span>
  );
}

export function ResultPanel({
  session,
  tabId,
  results,
  running = false,
  startedAt,
  onLoadAll,
  onReload,
  onJumpTo,
  emptyHint,
}: ResultPanelProps) {
  const { t } = useTranslation();
  const panelId = useId();
  const grids = gridEntries(results);
  // Ids survive in-place re-runs ("load all", reload after edits), so the
  // selected tab and mounted grids are keyed by them, not by array identity.
  const run = results.map((r) => r.id).join("|");
  const [selection, setSelection] = useState<{ run: string; key: string } | null>(null);
  const preferred = selection && selection.run === run ? selection.key : defaultTab(results, grids);
  const active = preferred === MESSAGES || grids.some((g) => g.key === preferred) ? preferred : defaultTab(results, grids);
  const errors = results.filter((r) => r.error).length;

  const tabs: ResultTab[] = [
    ...grids.map((g) => ({
      key: g.key,
      label: t("database.results.tabs.result", {
        index: g.index,
        rows: t("database.results.grid.rows", { count: g.set.rows.length }),
      }),
      icon: g.result.kind === "explain" ? "lucide:git-fork" : "lucide:table-2",
      title: g.result.statement,
    })),
    { key: MESSAGES, label: t("database.results.tabs.messages"), icon: "lucide:message-square-text", badge: errors, tone: errors ? "error" : undefined },
  ];
  // Grids stay mounted once visited so pending edits survive switching tabs.
  const [visited, setVisited] = useState<{ run: string; keys: string[] }>({ run, keys: [] });
  const visitedKeys = visited.run === run ? visited.keys : [];
  useEffect(() => {
    if (active === MESSAGES) return;
    setVisited((prev) => {
      const keys = prev.run === run ? prev.keys : [];
      return keys.includes(active) ? prev : { run, keys: [...keys, active] };
    });
  }, [active, run]);
  const mounted = grids.filter((g) => g.key === active || visitedKeys.includes(g.key));

  if (!results.length && !running)
    return (
      <div className="flex h-full items-center justify-center text-center p-4">
        <div className="flex flex-col items-center gap-2 text-(--t-text-dim)">
          <Icon icon="lucide:square-terminal" width={22} />
          <p className="text-xs">{emptyHint ?? t("database.results.empty")}</p>
        </div>
      </div>
    );

  return (
    <div className="flex flex-col h-full min-h-0 bg-(--t-bg-card)">
      <ResultTabs
        tabs={tabs}
        active={active}
        onSelect={(key) => setSelection({ run, key })}
        label={t("database.results.tabs.label")}
        panelId={panelId}
        trailing={running && startedAt ? <RunningTimer startedAt={startedAt} /> : null}
      />
      <div id={panelId} role="tabpanel" className="flex-1 min-h-0">
        {mounted.map((g) => (
          <div key={g.key} className={g.key === active ? "h-full" : "hidden"}>
            <ResultGrid
              session={session}
              tabId={tabId}
              gridKey={g.key}
              result={g.result}

              set={g.set}
              index={g.index}
              running={running}
              onLoadAll={onLoadAll}
              onReload={onReload}
            />
          </div>
        ))}
        {active === MESSAGES && <MessagesView results={results} onJumpTo={onJumpTo} />}
      </div>
    </div>
  );
}
