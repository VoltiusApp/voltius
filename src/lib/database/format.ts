import type { DatabaseEngine } from "@/types";

const LANGUAGE = {
  postgres: "postgresql",
  mysql: "mysql",
  mariadb: "mariadb",
  mssql: "transactsql",
  sqlite: "sqlite",
} as const satisfies Record<DatabaseEngine, string>;

/** Loads the formatter on first use, so it stays out of the startup bundle. Throws on SQL it can't parse. */
export async function sqlFormatter(engine: DatabaseEngine): Promise<(sql: string) => string> {
  const { format } = await import("sql-formatter");
  return (sql) => format(sql, { language: LANGUAGE[engine], keywordCase: "upper", tabWidth: 2 });
}
