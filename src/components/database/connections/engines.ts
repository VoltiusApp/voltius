import type { DatabaseEngine, Environment } from "@/lib/database/types";

/** Engines in the order the form offers them. */
export const ENGINES: readonly DatabaseEngine[] = [
  "postgresql",
  "mysql",
  "mariadb",
  "sqlserver",
  "sqlite",
];

export const DEFAULT_PORTS: Record<DatabaseEngine, number> = {
  postgresql: 5432,
  sqlserver: 1433,
  mysql: 3306,
  mariadb: 3306,
  sqlite: 0,
};

const ENGINE_ICONS: Record<DatabaseEngine, string> = {
  postgresql: "devicon-plain:postgresql",
  mysql: "devicon-plain:mysql",
  sqlite: "devicon-plain:sqlite",
  sqlserver: "devicon-plain:microsoftsqlserver",
  // No devicon exists for MariaDB; EngineLogo adds a small "Ma" mark on top.
  mariadb: "lucide:database",
};

/** Iconify id of the engine's logo. */
export function engineIcon(engine: DatabaseEngine): string {
  return ENGINE_ICONS[engine];
}

export const ENVIRONMENTS: readonly Exclude<Environment, "">[] = [
  "production",
  "staging",
  "development",
  "test",
];

/** Fixed environment palette (the only hard-coded colors the workbench uses). */
export const ENVIRONMENT_COLORS: Record<Exclude<Environment, "">, string> = {
  production: "#e5484d",
  staging: "#f5a524",
  development: "#30a46c",
  test: "#3e8ed0",
};

const CSS_HEX = /^#(?:[0-9a-f]{3}|[0-9a-f]{4}|[0-9a-f]{6}|[0-9a-f]{8})$/i;

export function isCssHex(value: string | undefined): value is string {
  return !!value && CSS_HEX.test(value);
}

/** Accent of a connection: its custom color, else its environment's color. */
export function environmentColor(env: Environment, custom?: string): string | undefined {
  if (isCssHex(custom)) return custom;
  return env ? ENVIRONMENT_COLORS[env] : undefined;
}

export function isServerEngine(engine: DatabaseEngine): boolean {
  return engine !== "sqlite";
}
