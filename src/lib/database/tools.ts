import type { TFunction } from "i18next";
import type { DatabaseEngine } from "@/types";
import type { ActionChoice } from "@/components/database/shared/ExportControls";
import type { TableRef } from "./sql";

export type DbToolKind = "import";

export interface DbToolTab {
  kind: DbToolKind;
  table: TableRef | null;
}

export interface DbTool {
  icon: string;
  labelKey: string;
  descriptionKey: string;
  writes: boolean;
  engines: readonly DatabaseEngine[] | "all";
  keywords: readonly string[];
}

export const DB_TOOLS: Record<DbToolKind, DbTool> = {
  import: {
    icon: "lucide:file-up",
    labelKey: "database.tools.import.title",
    descriptionKey: "database.tools.import.description",
    writes: true,
    engines: "all",
    keywords: ["import", "csv", "load", "upload", "rows"],
  },
};

export const DB_TOOL_KINDS = Object.keys(DB_TOOLS) as DbToolKind[];

export interface DbToolContext { engine: DatabaseEngine; readOnly: boolean; connected: boolean }

/** The i18n key of why the tool can't be used on this host now, or null. */
export function toolUnavailable(kind: DbToolKind, { engine, readOnly, connected }: DbToolContext): string | null {
  const tool = DB_TOOLS[kind];
  if (tool.engines !== "all" && !tool.engines.includes(engine)) return "database.tools.reason.engine";
  if (tool.writes && readOnly) return "database.tools.reason.readOnly";
  return connected ? null : "database.tools.reason.disconnected";
}

export const toolChoiceLabel = (t: TFunction, kind: DbToolKind) => t("database.tools.choice", { tool: t(DB_TOOLS[kind].labelKey) });

export function toolChoices(t: TFunction, ctx: DbToolContext, open: (kind: DbToolKind) => void): ActionChoice[] {
  return DB_TOOL_KINDS.map((kind) => {
    const reason = toolUnavailable(kind, ctx);
    return {
      key: kind,
      label: toolChoiceLabel(t, kind),
      icon: DB_TOOLS[kind].icon,
      disabledReason: reason ? t(reason) : undefined,
      run: () => open(kind),
    };
  });
}
