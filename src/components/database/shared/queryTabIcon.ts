import { isRunning, type DbQueryTab } from "@/stores/databaseStore";
import { DB_TOOLS } from "@/lib/database/tools";

export const queryTabIcon = (tab: DbQueryTab): string =>
  isRunning(tab) ? "lucide:loader-circle"
    : tab.tool ? DB_TOOLS[tab.tool.kind].icon
      : tab.savedQueryId ? "lucide:bookmark" : tab.table ? "lucide:table-2" : "lucide:file-code";

export const queryTabIconClass = (tab: DbQueryTab, idle: string): string => (isRunning(tab) ? "animate-spin text-(--t-accent)" : idle);
