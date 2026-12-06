import type { TFunction } from "i18next";
import type { OmniCommand } from "@/plugins/api";
import { defineCommand } from "@/commands/defineCommand";
import i18n, { lazyLabel } from "@/i18n";
import { DB_TOOLS, DB_TOOL_KINDS, toolChoiceLabel, toolUnavailable, type DbToolKind } from "@/lib/database/tools";
import { isMobileShell } from "@/utils/platform";
import { useSessionStore } from "@/stores/sessionStore";
import { findAnyConnection } from "@/stores/connectionStore";

const activeDatabase = () => {
  const { activeSessionId, sessions } = useSessionStore.getState();
  const session = sessions.find((s) => s.id === activeSessionId);
  const settings = session?.type === "database" ? findAnyConnection(session.connectionId)?.database : undefined;
  return session && settings ? { session, settings } : null;
};

const blocked = (kind: DbToolKind): string | null => {
  const active = activeDatabase();
  if (!active) return "database.tools.reason.noDatabaseTab";
  const { session, settings } = active;
  return toolUnavailable(kind, { engine: settings.engine, readOnly: !!settings.read_only, connected: session.status === "connected", mobile: isMobileShell() });
};

const label = (kind: DbToolKind, t: TFunction) => t("omni.commands.databaseTool", { tool: toolChoiceLabel(t, kind) });

export const commands: OmniCommand[] = DB_TOOL_KINDS.map((kind) => defineCommand({
  id: `database.tool.${kind}`,
  label: lazyLabel((t) => label(kind, t)),
  icon: DB_TOOLS[kind].icon,
  keywords: ["database", "tool", "sql", ...DB_TOOLS[kind].keywords],
  guard: () => {
    const reason = blocked(kind);
    return reason ? { message: i18n.t(reason), proceed: false } : undefined;
  },
  // The workspace store stays out of the startup bundle, like the plugin runtime's.
  execute: async () => {
    const active = activeDatabase();
    if (!active || blocked(kind)) return;
    const { useDatabaseStore } = await import("@/stores/databaseStore");
    useDatabaseStore.getState().openTool(active.session.id, kind);
  },
}));
