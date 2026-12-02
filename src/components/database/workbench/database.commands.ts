// App command palette (omni) entries for the database workbench. Picked up by
// useCoreOmniCommands through the *.commands.ts glob, so this module loads at
// startup: keep it light and import the workbench lazily on execute.
import i18n, { lazyT } from "@/i18n";
import type { OmniCommand } from "@/plugins/api";
import { defineCommand, navCommand } from "@/commands/defineCommand";
import { useUIStore } from "@/stores/uiStore";
import { useDatabaseWorkbench } from "@/stores/databaseWorkbenchStore";

function activeSessionId(): string | null {
  const { sessions, activeSessionId } = useDatabaseWorkbench.getState();
  return sessions.some((s) => s.id === activeSessionId) ? activeSessionId : null;
}

const needsSession = () =>
  activeSessionId()
    ? undefined
    : { message: i18n.t("database.workbench.commands.noSession"), proceed: false };

const showWorkbench = () => useUIStore.getState().setActiveNav("databases");

export const commands: OmniCommand[] = [
  navCommand({
    id: "database:workbench",
    label: lazyT("database.workbench.commands.open"),
    icon: "lucide:database",
    keywords: ["database", "sql", "postgres", "mysql", "mariadb", "sqlite", "sql server", "workbench"],
    nav: "databases",
  }),
  defineCommand({
    id: "database:search",
    label: lazyT("database.workbench.commands.search"),
    icon: "lucide:table-2",
    keywords: ["database", "table", "column", "find", "object", "catalog"],
    guard: needsSession,
    execute: () => {
      showWorkbench();
      useDatabaseWorkbench.getState().setPaletteOpen(true);
    },
  }),
  defineCommand({
    id: "database:new-query",
    label: lazyT("database.workbench.commands.newQuery"),
    icon: "lucide:square-code",
    keywords: ["database", "sql", "query", "editor", "console"],
    guard: needsSession,
    execute: async () => {
      const sessionId = activeSessionId();
      if (!sessionId) return;
      showWorkbench();
      const { openQueryTab } = await import("./tabActions");
      openQueryTab(sessionId);
    },
  }),
];
