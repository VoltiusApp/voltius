import i18n from "@/i18n";
import { invoke } from "@/lib/invoke";
import { describeError } from "@/services/backendErrors";
import { toJumpHost } from "@/services/credentials";
import { dockerEngineFor } from "@/services/dockerEngine";
import { emptyHostSecrets, saveHostFromForm } from "@/services/hostForm";
import { prepareSshDial } from "@/services/sftpTarget";
import { cancelAuthPrompt, withConnectPrompts } from "@/services/authPrompt";
import { reportWakeStep } from "@/services/wakeOnLan";
import { allConnections } from "@/stores/connectionStore";
import { importRows, type DiscoveredDatabase, type DiscoveredHost, type DiscoveryRow } from "@/components/database/discovery/discovery";
import type { Connection } from "@/types";

const ERROR_CODES = ["docker_permission_denied", "docker_not_found", "docker_daemon_down", "docker_timeout"];
const FAILED = "docker_failed: ";

/** Runs on `sessionId`, an open terminal's connection to `source`, when given. Else signs in on a connection of its
 *  own that closes when done, reporting `ssh-step-{discoveryId}` and asking its questions under `discoveryId`. */
export async function discoverDatabases(source: Connection, discoveryId: string, sessionId: string | undefined): Promise<DiscoveredDatabase[]> {
  const engine = dockerEngineFor(source.id) ?? null;
  if (sessionId) return invoke<DiscoveredDatabase[]>("docker_discover_databases", { discoveryId, sessionId, engine });
  const [creds, jumpHosts, { proxy, knock }] = await prepareSshDial(source, reportWakeStep(`ssh-step-${discoveryId}`, source.host));
  return withConnectPrompts("ssh-auth-prompt", discoveryId, source, true, () => invoke<DiscoveredDatabase[]>("docker_discover_databases", {
    discoveryId,
    jumpHosts: [...jumpHosts, toJumpHost(source.host, source.port, creds, source.username)],
    proxy: proxy ?? null,
    knock: knock ?? null,
    engine,
  }));
}

/** Stops the discovery and refuses its open sign-in question, if any. */
export async function cancelDiscovery(discoveryId: string): Promise<void> {
  await Promise.all([invoke("docker_discover_cancel", { discoveryId }), cancelAuthPrompt(discoveryId)]);
}

export function discoveryErrorMessage(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err);
  if (ERROR_CODES.includes(raw)) return i18n.t(`database.discover.error.${raw}`);
  if (raw.startsWith(FAILED)) return i18n.t("database.discover.error.docker_failed", { detail: raw.slice(FAILED.length) });
  return describeError(err, i18n.t);
}

export function importDiscovered(rows: DiscoveryRow[], source: Connection, onChange: (rows: DiscoveryRow[]) => void): Promise<DiscoveryRow[]> {
  const save = (host: DiscoveredHost) =>
    saveHostFromForm(null, host.data, { ...emptyHostSecrets(), password: host.password }, source.vault_id, () => {})
      .catch((err: unknown) => { throw new Error(describeError(err, i18n.t)); });
  return importRows(rows, source, allConnections(), save, onChange);
}
