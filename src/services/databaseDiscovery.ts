import i18n from "@/i18n";
import { invoke } from "@/lib/invoke";
import { useSessionStore } from "@/stores/sessionStore";
import { dockerEngineFor } from "@/services/dockerEngine";
import { emptyHostSecrets, saveHostFromForm } from "@/services/hostForm";
import { discoveredHost, importable, type DiscoveredDatabase, type DiscoveryRow } from "@/components/database/discovery/discovery";
import type { Connection } from "@/types";

const ERROR_CODES = ["docker_permission_denied", "docker_not_found", "docker_daemon_down", "docker_timeout"];
const FAILED = "docker_failed: ";

async function shellSessionOf(connectionId: string): Promise<string> {
  const store = useSessionStore.getState();
  const open = store.sessions.find((s) =>
    s.connectionId === connectionId && s.type === "ssh" && s.status === "connected" && !s.containerExec);
  return open?.id ?? store.connect(connectionId, { background: true });
}

export async function discoverDatabases(source: Connection): Promise<DiscoveredDatabase[]> {
  const sessionId = await shellSessionOf(source.id);
  return invoke<DiscoveredDatabase[]>("docker_discover_databases", { sessionId, engine: dockerEngineFor(source.id) ?? null });
}

export function discoveryErrorMessage(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err);
  if (ERROR_CODES.includes(raw)) return i18n.t(`database.discover.error.${raw}`);
  if (raw.startsWith(FAILED)) return i18n.t("database.discover.error.docker_failed", { detail: raw.slice(FAILED.length) });
  return raw;
}

export async function importDiscovered(rows: DiscoveryRow[], source: Connection): Promise<number> {
  let saved = 0;
  for (const row of rows.filter(importable)) {
    const host = discoveredHost(row.found, row.choice, source);
    if (!host) continue;
    await saveHostFromForm(null, host.data, { ...emptyHostSecrets(), password: host.password }, source.vault_id, () => {});
    saved += 1;
  }
  return saved;
}
