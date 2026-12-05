import { useMonitor } from "@/stores/databaseMonitorStore";
import type { ToolViewProps } from "../ToolTabView";

export function MonitorTool({ sessionId, tab }: ToolViewProps) {
  useMonitor(sessionId, tab.id);
  return <div data-db-monitor className="flex-1 min-h-0" />;
}
