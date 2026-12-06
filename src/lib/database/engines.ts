import type { DatabaseEngine, DatabaseSettings } from "@/types";
import type { ConnectionIconId } from "@/utils/iconOptions";

interface EngineInfo {
  label: string;
  short: string;
  port?: number;
  icon: ConnectionIconId;
  quotes: [string, string];
  defaultSchema?: string;
  clientCertificates?: boolean;
}

export const DATABASE_ENGINE: Record<DatabaseEngine, EngineInfo> = {
  postgres: { label: "PostgreSQL", short: "PG", port: 5432, icon: "postgresql", quotes: ['"', '"'], defaultSchema: "public", clientCertificates: true },
  mysql: { label: "MySQL", short: "MySQL", port: 3306, icon: "mysql", quotes: ["`", "`"], clientCertificates: true },
  mariadb: { label: "MariaDB", short: "MariaDB", port: 3306, icon: "mariadb", quotes: ["`", "`"], clientCertificates: true },
  mssql: { label: "SQL Server", short: "MSSQL", port: 1433, icon: "mssql", quotes: ["[", "]"], defaultSchema: "dbo" },
  sqlite: { label: "SQLite", short: "SQLite", icon: "sqlite", quotes: ['"', '"'], defaultSchema: "main" },
};

export const DATABASE_ENGINES = Object.keys(DATABASE_ENGINE) as DatabaseEngine[];

export const isProduction = (connection: { database?: DatabaseSettings } | null | undefined): boolean =>
  connection?.database?.environment === "production";

export function shownDatabases(s: DatabaseSettings): string[] | null {
  if (s.engine === "sqlite") return [];
  return s.show_all_databases ? null : (s.shown_databases ?? []);
}
