import type { TFunction } from "i18next";
import type { Connection, ConnectionFormData, ContainerEngine, DatabaseEngine, DatabaseEnvironment, DatabaseTlsMode } from "@/types";
import { databaseSettingsForSave } from "@/components/connections/hostFormDefaults";
import { DATABASE_ENGINE } from "@/lib/database/engines";
import { mysqlFamily } from "@/lib/database/usersModel";

export type DiscoveryRoute = "published" | "container" | "hostNetwork" | "native";

export interface DiscoveredTarget {
  host: string;
  port: number;
  via: DiscoveryRoute;
  network: string | null;
}

/** `container`, `image` and `runtime` are set for a container, `process` for a database installed on the host. */
export interface DiscoveredDatabase {
  id: string;
  kind: "container" | "native";
  container: string | null;
  image: string | null;
  runtime: ContainerEngine | null;
  process: string | null;
  rootless: boolean;
  engine: DatabaseEngine;
  tlsMode: DatabaseTlsMode;
  label: string | null;
  target: DiscoveredTarget | null;
  database: string | null;
  username: string | null;
  password: string | null;
  passwordFile: string | null;
  uncertain: boolean;
}

/** The rows, plus the container search's error when installed databases were found anyway. */
export interface DiscoveryResult {
  found: DiscoveredDatabase[];
  containerError: string | null;
}

export interface DiscoveryChoice {
  selected: boolean;
  name: string;
  environment?: DatabaseEnvironment;
  read_only: boolean;
}

export type DiscoveryRow = {
  found: DiscoveredDatabase;
  duplicate: boolean;
  choice: DiscoveryChoice;
  saved?: boolean;
  error?: string;
};

type DatabaseHost = Pick<ConnectionFormData, "host" | "port" | "connection_type" | "jump_hosts" | "database">;
export type DiscoveredHost = { data: ConnectionFormData; password: string | null };

/** What a found database is called until the user names it. */
export function foundName(f: DiscoveredDatabase): string {
  if (f.kind === "container") return f.label ?? f.container ?? f.id;
  return `${DATABASE_ENGINE[f.engine].label} ${f.target?.port ?? DATABASE_ENGINE[f.engine].port ?? ""}`.trim();
}

const viaHost = (c: Pick<Connection, "jump_hosts">) => c.jump_hosts?.[c.jump_hosts.length - 1]?.connection_id;

const sameEngine = (a: DatabaseEngine | undefined, b: DatabaseEngine) => a === b || (!!a && mysqlFamily(a) && mysqlFamily(b));

function sameTarget(c: DatabaseHost, found: DiscoveredDatabase, target: DiscoveredTarget): boolean {
  const container = c.database?.container;
  if (c.port !== target.port) return false;
  if (target.via === "container") return container?.name === found.container;
  return !container && c.host === target.host;
}

/** A saved host on the same server, whatever database it opens by default. */
export function isDuplicate(found: DiscoveredDatabase, sourceId: string, existing: DatabaseHost[]): boolean {
  const target = found.target;
  if (!target) return false;
  return existing.some((c) =>
    c.connection_type === "database"
    && viaHost(c) === sourceId
    && sameEngine(c.database?.engine, found.engine)
    && sameTarget(c, found, target));
}

export function discoveryRows(found: DiscoveredDatabase[], sourceId: string, existing: DatabaseHost[]): DiscoveryRow[] {
  return found.map((f) => {
    const duplicate = isDuplicate(f, sourceId, existing);
    const preferred = !!f.target && f.target.via !== "container" && !f.uncertain;
    return { found: f, duplicate, choice: { selected: preferred && !duplicate, name: foundName(f), read_only: true } };
  });
}

export const withDuplicates = (rows: DiscoveryRow[], sourceId: string, existing: DatabaseHost[]): DiscoveryRow[] =>
  rows.map((r) => (r.saved ? r : { ...r, duplicate: isDuplicate(r.found, sourceId, existing) }));

export const importable = (row: DiscoveryRow) => row.choice.selected && !!row.found.target && !row.duplicate && !row.saved;

export type DiscoveryPhase = "loading" | "error" | "ready";

export const discoveryFooter = (phase: DiscoveryPhase, rows: DiscoveryRow[]): "cancel" | "retry" | "import" =>
  phase === "loading" ? "cancel" : phase === "ready" && rows.length > 0 ? "import" : "retry";

export function discoveryFootnote(rows: DiscoveryRow[], host: string, t: TFunction): string {
  const saved = rows.filter((r) => r.saved).length;
  const failed = rows.filter((r) => r.error && !r.saved);
  const duplicates = rows.filter((r) => r.duplicate).length;
  const parts = saved + failed.length === 0
    ? [t("database.discover.footnote", { host })]
    : [
      saved > 0 && t("database.discover.savedCount", { n: saved }),
      failed.length === 1
        ? t("database.discover.failedOne", { error: failed[0].error })
        : failed.length > 1 && t("database.discover.importFailed", { n: failed.length }),
    ];
  if (duplicates > 0) parts.push(t("database.discover.duplicatesSkipped", { n: duplicates }));
  return parts.filter(Boolean).join(" ");
}

export function discoveredHost(
  found: DiscoveredDatabase,
  choice: DiscoveryChoice,
  source: Pick<Connection, "id" | "vault_id">,
): DiscoveredHost | null {
  const target = found.target;
  if (!target) return null;
  const container = target.via === "container" && found.container && found.runtime
    ? { name: found.container, runtime: found.runtime, port: target.port }
    : undefined;
  return {
    data: {
      name: choice.name.trim() || foundName(found),
      host: container ? container.name : target.host,
      port: target.port,
      username: found.username ?? "",
      auth_type: "password",
      tags: [],
      vault_id: source.vault_id,
      jump_hosts: [{ id: crypto.randomUUID(), connection_id: source.id }],
      connection_type: "database",
      database: databaseSettingsForSave({
        engine: found.engine,
        database: found.database ?? undefined,
        tls_mode: found.tlsMode,
        read_only: choice.read_only,
        environment: choice.environment,
        container,
        show_all_databases: true,
      }),
    },
    password: found.password,
  };
}

/** Saves the chosen rows one by one; `onChange` hears each outcome, and a failed row stays chosen for a retry. */
export async function importRows(
  rows: DiscoveryRow[],
  source: Pick<Connection, "id" | "vault_id">,
  existing: DatabaseHost[],
  save: (host: DiscoveredHost) => Promise<unknown>,
  onChange: (rows: DiscoveryRow[]) => void = () => {},
): Promise<DiscoveryRow[]> {
  const known = [...existing];
  let current = rows;
  for (let i = 0; i < current.length; i++) {
    const row = current[i];
    const host = importable(row) ? discoveredHost(row.found, row.choice, source) : null;
    if (!host) continue;
    let outcome: DiscoveryRow;
    try {
      await save(host);
      known.push(host.data);
      outcome = { ...row, saved: true, error: undefined };
    } catch (err) {
      outcome = { ...row, error: err instanceof Error ? err.message : String(err) };
    }
    current = withDuplicates(current.map((r, j) => (j === i ? outcome : r)), source.id, known);
    onChange(current);
  }
  return current;
}
