import type { TFunction } from "i18next";
import type { DatabaseEngine } from "@/types";
import type { ActionChoice } from "@/components/database/shared/ExportControls";
import type { TableRef } from "./sql";
import type { MonitorPrefs } from "./monitorModel";
import type { UsersPrefs } from "./usersModel";

export type DbToolKind = "import" | "dump" | "restore" | "schema-diff" | "data-diff" | "copy-table" | "monitor" | "users";

/** Where a tool is offered besides the Tools menu: a table's menu opens it on that table. */
export type DbToolTarget = "table" | "database";

export interface DbToolTab {
  kind: DbToolKind;
  table: TableRef | null;
  monitor?: MonitorPrefs;
  users?: UsersPrefs;
}

export type DbToolOptions = Omit<DbToolTab, "kind" | "table">;

export interface DbTool {
  icon: string;
  labelKey: string;
  descriptionKey: string;
  writes: boolean;
  targets: readonly DbToolTarget[];
  engines: readonly DatabaseEngine[] | "all";
  keywords: readonly string[];
}

export const DB_TOOLS: Record<DbToolKind, DbTool> = {
  import: {
    icon: "lucide:file-up",
    labelKey: "database.tools.import.title",
    descriptionKey: "database.tools.import.description",
    writes: true,
    targets: ["table"],
    engines: "all",
    keywords: ["import", "csv", "load", "upload", "rows"],
  },
  dump: {
    icon: "lucide:database-backup",
    labelKey: "database.tools.dump.title",
    descriptionKey: "database.tools.dump.description",
    writes: false,
    targets: ["table", "database"],
    engines: "all",
    keywords: ["dump", "backup", "export", "sql", "schema", "pg_dump", "mysqldump"],
  },
  restore: {
    icon: "lucide:archive-restore",
    labelKey: "database.tools.restore.title",
    descriptionKey: "database.tools.restore.description",
    writes: true,
    targets: ["database"],
    engines: "all",
    keywords: ["restore", "load", "run", "script", "sql", "file", "backup"],
  },
  "schema-diff": {
    icon: "lucide:git-compare",
    labelKey: "database.tools.schemaDiff.title",
    descriptionKey: "database.tools.schemaDiff.description",
    writes: false,
    targets: ["database"],
    engines: "all",
    keywords: ["compare", "diff", "schema", "structure", "migration", "sync", "align"],
  },
  "data-diff": {
    icon: "lucide:git-compare-arrows",
    labelKey: "database.tools.dataDiff.title",
    descriptionKey: "database.tools.dataDiff.description",
    writes: false,
    targets: ["table", "database"],
    engines: "all",
    keywords: ["compare", "diff", "data", "rows", "sync", "align"],
  },
  "copy-table": {
    icon: "lucide:copy",
    labelKey: "database.tools.copyTable.title",
    descriptionKey: "database.tools.copyTable.description",
    writes: false,
    targets: ["table"],
    engines: "all",
    keywords: ["copy", "table", "transfer", "migrate", "move", "clone", "rows"],
  },
  monitor: {
    icon: "lucide:activity",
    labelKey: "database.tools.monitor.title",
    descriptionKey: "database.tools.monitor.description",
    writes: false,
    targets: [],
    engines: ["postgres", "mysql", "mariadb", "mssql"],
    keywords: ["monitor", "sessions", "processlist", "locks", "kill", "activity", "blocking", "queries"],
  },
  users: {
    icon: "lucide:users",
    labelKey: "database.tools.users.title",
    descriptionKey: "database.tools.users.description",
    writes: false,
    targets: ["database"],
    engines: ["postgres", "mysql", "mariadb", "mssql"],
    keywords: ["users", "roles", "logins", "grants", "privileges", "permissions", "accounts", "password"],
  },
};

export const DB_TOOL_KINDS = Object.keys(DB_TOOLS) as DbToolKind[];

export const serverWide = (kind: DbToolKind) => DB_TOOLS[kind].targets.length === 0;

export interface DbToolContext { engine: DatabaseEngine; readOnly: boolean; connected: boolean }

/** The i18n key of why the tool can't be used on this host now, or null. */
export function toolUnavailable(kind: DbToolKind, { engine, readOnly, connected }: DbToolContext): string | null {
  const tool = DB_TOOLS[kind];
  if (tool.engines !== "all" && !tool.engines.includes(engine)) return "database.tools.reason.engine";
  if (tool.writes && readOnly) return "database.tools.reason.readOnly";
  return connected ? null : "database.tools.reason.disconnected";
}

export const firstReason = (prefix: string, reasons: Record<string, boolean>): string | null => {
  const hit = Object.entries(reasons).find(([, holds]) => holds);
  return hit ? `${prefix}.${hit[0]}` : null;
};

export const toolChoiceLabel = (t: TFunction, kind: DbToolKind) => t("database.tools.choice", { tool: t(DB_TOOLS[kind].labelKey) });

export function toolChoices(t: TFunction, ctx: DbToolContext, open: (kind: DbToolKind) => void, target?: DbToolTarget): ActionChoice[] {
  return DB_TOOL_KINDS.filter((kind) => !target || DB_TOOLS[kind].targets.includes(target)).map((kind) => {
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
