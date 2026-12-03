import type { Connection, ConnectionFormData, DatabaseEngine, DatabaseEnvironment, DatabaseTlsMode } from "@/types";
import { databaseSettingsForSave } from "@/components/connections/hostFormDefaults";

export type DiscoveryRoute = "published" | "container" | "hostNetwork";

export interface DiscoveredTarget {
  host: string;
  port: number;
  via: DiscoveryRoute;
  network: string | null;
}

export interface DiscoveredDatabase {
  containerId: string;
  container: string;
  image: string;
  engine: DatabaseEngine;
  tlsMode: DatabaseTlsMode;
  label: string | null;
  target: DiscoveredTarget | null;
  database: string | null;
  username: string | null;
  password: string | null;
  passwordFile: string | null;
}

export interface DiscoveryChoice {
  selected: boolean;
  name: string;
  environment?: DatabaseEnvironment;
  read_only: boolean;
}

export type DiscoveryRow = { found: DiscoveredDatabase; duplicate: boolean; choice: DiscoveryChoice };

type DatabaseHost = Pick<Connection, "host" | "port" | "connection_type" | "jump_hosts" | "database">;

const viaHost = (c: Pick<Connection, "jump_hosts">) => c.jump_hosts?.[c.jump_hosts.length - 1]?.connection_id;

export function isDuplicate(found: DiscoveredDatabase, sourceId: string, existing: DatabaseHost[]): boolean {
  const target = found.target;
  if (!target) return false;
  return existing.some((c) =>
    c.connection_type === "database"
    && viaHost(c) === sourceId
    && c.host === target.host
    && c.port === target.port
    && (c.database?.database ?? "") === (found.database ?? ""));
}

export function discoveryRows(found: DiscoveredDatabase[], sourceId: string, existing: DatabaseHost[]): DiscoveryRow[] {
  return found.map((f) => {
    const duplicate = isDuplicate(f, sourceId, existing);
    return { found: f, duplicate, choice: { selected: !!f.target && !duplicate, name: f.label ?? f.container, read_only: true } };
  });
}

export const importable = (row: DiscoveryRow) => row.choice.selected && !!row.found.target && !row.duplicate;

export function discoveredHost(
  found: DiscoveredDatabase,
  choice: DiscoveryChoice,
  source: Pick<Connection, "id" | "vault_id">,
): { data: ConnectionFormData; password: string | null } | null {
  const target = found.target;
  if (!target) return null;
  return {
    data: {
      name: choice.name.trim() || found.container,
      host: target.host,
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
      }),
    },
    password: found.password,
  };
}
