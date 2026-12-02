import { isRunning, type DbQueryTab } from "@/stores/databaseStore";

export const queryTabIcon = (tab: DbQueryTab): string =>
  isRunning(tab) ? "lucide:loader-circle" : tab.savedQueryId ? "lucide:bookmark" : tab.resultTable ? "lucide:table-2" : "lucide:file-code";
