import { canonical, isAlive, unionKeys, type TimestampedEntity } from "@/services/crdt";
import { ENTITY_FILES, parseEntities, type BlobPayload } from "@/services/sync";
import { LAN_GROUP_FILE } from "@/services/lanGroupFiles";
import { secretObjectId } from "@/services/syncExclusion";

export type VaultObjectType =
  | "connection"
  | "identity"
  | "key"
  | "folder"
  | "snippet"
  | "snippetFolder"
  | "portForward"
  | "favoriteCommand"
  | "plugin";

export interface VaultChange {
  id: string;
  type: VaultObjectType;
  file: string;
  kind: "removed" | "modified" | "added";
  name: string;
  vaultId?: string;
  changedFields: string[];
  changedSecrets: string[];
  before?: Record<string, unknown>;
  now?: Record<string, unknown>;
}

export const FILE_TYPES: Record<string, VaultObjectType> = {
  "connections.json": "connection",
  "identities.json": "identity",
  "ssh_keys.json": "key",
  "folders.json": "folder",
  "snippets.json": "snippet",
  "snippet_folders.json": "snippetFolder",
  "port_forwarding_rules.json": "portForward",
  "favorite_commands.json": "favoriteCommand",
  "synced_plugins.json": "plugin",
};

const META_FIELDS = new Set(["clocks", "updated_at", "deleted_at"]);
const KIND_ORDER = { removed: 0, modified: 1, added: 2 } as const;

export type SecretIndex = Map<string, string[]>;

export function indexSecrets(secrets: Record<string, string>): SecretIndex {
  const index: SecretIndex = new Map();
  for (const k of Object.keys(secrets)) {
    const id = secretObjectId(k);
    if (id === null) continue;
    const list = index.get(id);
    if (list) list.push(k);
    else index.set(id, [k]);
  }
  return index;
}

export function secretKeysFor(id: string, secrets: Record<string, string>): string[] {
  return indexSecrets(secrets).get(id) ?? [];
}

export interface DiffOptions {
  capturedAt: string;
  excludedIds: ReadonlySet<string>;
  isPersonalVault?: (vaultId: string | undefined) => boolean;
}

export function entityContent(e: TimestampedEntity): Record<string, unknown> {
  return Object.fromEntries(Object.entries(e).filter(([k]) => !META_FIELDS.has(k)));
}

function earliestClock(e: TimestampedEntity): number {
  const clocks = Object.values(e.clocks ?? {});
  return Math.min(...(clocks.length ? clocks : [e.updated_at]).map(Date.parse));
}

export function vaultIdOf(e: TimestampedEntity): string | undefined {
  const v = (e as unknown as { vault_id?: unknown }).vault_id;
  return typeof v === "string" ? v : undefined;
}

export function displayName(e: Record<string, unknown>, id: string): string {
  for (const k of ["name", "label", "title"]) {
    const v = e[k];
    if (typeof v === "string" && v) return v;
  }
  return id;
}

function changedFieldsOf(a: Record<string, unknown>, b: Record<string, unknown>): string[] {
  return [...unionKeys(a, b)]
    .filter((k) => canonical(a[k]) !== canonical(b[k]))
    .sort();
}

function changedSecretsOf(
  id: string,
  past: SecretIndex,
  a: Record<string, string>,
  now: SecretIndex,
  b: Record<string, string>,
): string[] {
  const keys = new Set([...(past.get(id) ?? []), ...(now.get(id) ?? [])]);
  return [...keys].filter((k) => a[k] !== b[k]).sort();
}

export function diffVaultStates(
  version: BlobPayload,
  current: BlobPayload,
  opts: DiffOptions,
): VaultChange[] {
  const out: VaultChange[] = [];
  const capturedAt = Date.parse(opts.capturedAt);
  const personal = opts.isPersonalVault;
  const pastSecrets = indexSecrets(version.secrets);
  const nowSecrets = indexSecrets(current.secrets);
  for (const file of ENTITY_FILES) {
    if (file === LAN_GROUP_FILE) continue;
    const type = FILE_TYPES[file];
    const past = new Map(parseEntities(version.files[file]).map((e) => [e.id, e]));
    const now = new Map(parseEntities(current.files[file]).map((e) => [e.id, e]));
    for (const id of new Set([...past.keys(), ...now.keys()])) {
      if (opts.excludedIds.has(id)) continue;
      const before = past.get(id);
      const after = now.get(id);
      if (personal && [before, after].some((e) => e && !personal(vaultIdOf(e)))) continue;
      const beforeAlive = !!before && isAlive(before);
      const afterAlive = !!after && isAlive(after);
      const base = { id, type, file } as const;
      const vaultOf = (e: TimestampedEntity) => {
        const vaultId = vaultIdOf(e);
        return vaultId === undefined ? {} : { vaultId };
      };
      if (beforeAlive && after && !afterAlive) {
        const c = entityContent(before);
        out.push({ ...base, kind: "removed", name: displayName(c, id), ...vaultOf(before), changedFields: [],
          changedSecrets: pastSecrets.get(id) ?? [], before: c });
      } else if (beforeAlive && afterAlive) {
        const b = entityContent(before);
        const n = entityContent(after);
        const changedFields = changedFieldsOf(b, n);
        const changedSecrets = changedSecretsOf(id, pastSecrets, version.secrets, nowSecrets, current.secrets);
        if (!changedFields.length && !changedSecrets.length) continue;
        out.push({ ...base, kind: "modified", name: displayName(n, id), ...vaultOf(after), changedFields,
          changedSecrets, before: b, now: n });
      } else if (!before && afterAlive && earliestClock(after) > capturedAt) {
        const n = entityContent(after);
        out.push({ ...base, kind: "added", name: displayName(n, id), ...vaultOf(after), changedFields: [],
          changedSecrets: nowSecrets.get(id) ?? [], now: n });
      }
    }
  }
  return out.sort((a, b) => KIND_ORDER[a.kind] - KIND_ORDER[b.kind] || a.name.localeCompare(b.name));
}
