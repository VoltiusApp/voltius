import type { DatabaseEngine } from "@/types";
import type { ConnectionIconId } from "@/utils/iconOptions";

interface EngineInfo {
  label: string;
  short: string;
  port?: number;
  icon: ConnectionIconId;
  quotes: [string, string];
  defaultSchema?: string;
}

export const DATABASE_ENGINE: Record<DatabaseEngine, EngineInfo> = {
  postgres: { label: "PostgreSQL", short: "PG", port: 5432, icon: "postgresql", quotes: ['"', '"'], defaultSchema: "public" },
  mysql: { label: "MySQL", short: "MySQL", port: 3306, icon: "mysql", quotes: ["`", "`"] },
  mariadb: { label: "MariaDB", short: "MariaDB", port: 3306, icon: "mariadb", quotes: ["`", "`"] },
  mssql: { label: "SQL Server", short: "MSSQL", port: 1433, icon: "mssql", quotes: ["[", "]"], defaultSchema: "dbo" },
  sqlite: { label: "SQLite", short: "SQLite", icon: "sqlite", quotes: ['"', '"'], defaultSchema: "main" },
};

export const DATABASE_ENGINES = Object.keys(DATABASE_ENGINE) as DatabaseEngine[];
