import { isAlive, justAfter, type TimestampedEntity } from "@/services/crdt";
import { ENTITY_FILES, parseEntities, readLocalState, scheduleSync, type BlobPayload } from "@/services/sync";
import { secretObjectId } from "@/services/syncExclusion";
import { displayName, entityContent, FILE_TYPES, indexSecrets, vaultIdOf, type SecretIndex, type VaultChange } from "./diff";
import { applyRestore, mergeIntoLocal, restoreItems, type RestoreItem } from "./restore";

export const RECENTLY_DELETED_DAYS = 30;
const DAY = 86_400_000;
const KEYS = "ssh_keys.json";

export interface DeletedItem extends VaultChange {
  kind: "removed";
  deletedAt: string;
  dependencies: VaultChange[];
  missingSecret: boolean;
}

export interface DeletedListOptions {
  now: Date;
  isPersonalVault: (vaultId: string | undefined) => boolean;
  days?: number;
}

type Row = TimestampedEntity & Record<string, unknown>;
type Dead = Map<string, Map<string, Row>>;

const one = (v: unknown) => [v];
const REFERENCES: Record<string, [file: string, ids: (e: Row) => unknown[]][]> = {
  "connections.json": [
    [KEYS, (e) => one(e.key_id)],
    ["identities.json", (e) => one(e.identity_id)],
    ["folders.json", (e) => one(e.folder_id)],
    ["connections.json", (e) => (Array.isArray(e.jump_hosts) ? e.jump_hosts.map((j) => (j as { connection_id?: unknown } | null)?.connection_id) : [])],
  ],
  "identities.json": [[KEYS, (e) => one(e.key_id)]],
  "folders.json": [["folders.json", (e) => one(e.parent_folder_id)]],
  "snippets.json": [["snippet_folders.json", (e) => one(e.folder_id)]],
};

const erasedMarker = (id: string) => `erased:${id}`;

function isErased(state: BlobPayload, id: string, deletedAt: string): boolean {
  const marker = state.secret_clocks?.[erasedMarker(id)];
  return !!marker && Date.parse(marker) >= Date.parse(deletedAt);
}

function deadRows(state: BlobPayload, isPersonalVault: DeletedListOptions["isPersonalVault"]): Dead {
  const dead: Dead = new Map();
  for (const file of ENTITY_FILES) {
    const type = FILE_TYPES[file];
    if (!type || type === "plugin") continue;
    const rows = new Map<string, Row>();
    for (const e of parseEntities(state.files[file]) as Row[]) {
      if (!e.deleted_at || isAlive(e) || !isPersonalVault(vaultIdOf(e)) || isErased(state, e.id, e.deleted_at)) continue;
      rows.set(e.id, e);
    }
    dead.set(file, rows);
  }
  return dead;
}

function toChange(file: string, e: Row, secrets: SecretIndex): VaultChange | null {
  const before = entityContent(e);
  const name = displayName(before, "") || (typeof before.host === "string" ? before.host : "");
  if (!name) return null;
  const vaultId = vaultIdOf(e);
  return {
    id: e.id, type: FILE_TYPES[file], file, kind: "removed", name, ...(vaultId === undefined ? {} : { vaultId }),
    changedFields: [], changedSecrets: secrets.get(e.id) ?? [], before,
  };
}

const missingSecret = (file: string, id: string, secrets: SecretIndex) =>
  file === KEYS && !(secrets.get(id) ?? []).includes(`key:${id}:private`);

function dependenciesOf(file: string, e: Row, dead: Dead, secrets: SecretIndex): VaultChange[] {
  const seen = new Set([`${file}:${e.id}`]);
  const out: VaultChange[] = [];
  const queue: [string, Row][] = [[file, e]];
  for (let next = queue.shift(); next; next = queue.shift()) {
    const [from, row] = next;
    for (const [target, ids] of REFERENCES[from] ?? []) {
      for (const id of ids(row)) {
        if (typeof id !== "string" || seen.has(`${target}:${id}`)) continue;
        seen.add(`${target}:${id}`);
        const dep = dead.get(target)?.get(id);
        const change = dep && !missingSecret(target, id, secrets) ? toChange(target, dep, secrets) : null;
        if (!change) continue;
        out.push(change);
        queue.push([target, dep!]);
      }
    }
  }
  return out;
}

export function listRecentlyDeleted(state: BlobPayload, opts: DeletedListOptions): DeletedItem[] {
  const since = opts.now.getTime() - (opts.days ?? RECENTLY_DELETED_DAYS) * DAY;
  const dead = deadRows(state, opts.isPersonalVault);
  const secrets = indexSecrets(state.secrets);
  const items: DeletedItem[] = [];
  for (const [file, rows] of dead) {
    for (const e of rows.values()) {
      const deletedAt = e.deleted_at!;
      if (Date.parse(deletedAt) < since) continue;
      const change = toChange(file, e, secrets);
      if (!change) continue;
      items.push({
        ...change, kind: "removed", deletedAt,
        dependencies: dependenciesOf(file, e, dead, secrets),
        missingSecret: missingSecret(file, e.id, secrets),
      });
    }
  }
  return items.sort((a, b) => Date.parse(b.deletedAt) - Date.parse(a.deletedAt));
}

function latest(stamps: (string | undefined)[]): string | undefined {
  return stamps.reduce<string | undefined>((max, s) => (s && (!max || Date.parse(s) > Date.parse(max)) ? s : max), undefined);
}

// Past every clock given, so a tombstone stamped by a device whose clock runs ahead still loses.
const stampAfter = (now: Date, clocks: (string | undefined)[]) => latest([now.toISOString(), ...clocks.map(justAfter)])!;

function withoutTombstone(e: TimestampedEntity): TimestampedEntity {
  const clocks = { ...e.clocks };
  delete clocks.__deleted__;
  const live = { ...e, clocks };
  delete live.deleted_at;
  return live;
}

function rowsOf(state: BlobPayload, items: RestoreItem[]): TimestampedEntity[] {
  return [...new Set(items.map((i) => i.file))].flatMap((file) => {
    const ids = new Set(items.filter((i) => i.file === file).map((i) => i.id));
    return parseEntities(state.files[file]).filter((e) => ids.has(e.id));
  });
}

const clocksOf = (e: TimestampedEntity) => [e.updated_at, e.deleted_at, ...Object.values(e.clocks ?? {})];

export function undeletePayload(state: BlobPayload, items: RestoreItem[], now: Date): BlobPayload {
  const files = { ...state.files };
  for (const file of new Set(items.map((i) => i.file))) {
    const ids = new Set(items.filter((i) => i.file === file).map((i) => i.id));
    files[file] = JSON.stringify(parseEntities(state.files[file]).map((e) => (ids.has(e.id) ? withoutTombstone(e) : e)));
  }
  const at = stampAfter(now, rowsOf(state, items).flatMap(clocksOf));
  return restoreItems({ ...state, files }, state, items, at);
}

export async function recoverDeleted(item: DeletedItem, label: string): Promise<void> {
  const items = [item, ...item.dependencies];
  await applyRestore(undeletePayload(await readLocalState(), items, new Date()), label);
}

/** Drops every secret of `ids` with a deletion clock that syncs, and marks each id erased so it leaves the list. */
export function erasePayload(state: BlobPayload, ids: string[], now: Date): BlobPayload {
  const rows = ENTITY_FILES.flatMap((file) => parseEntities(state.files[file])).filter((e) => ids.includes(e.id));
  const wanted = new Set(ids.filter((id) => !rows.some((e) => e.id === id && isAlive(e))));
  const secrets = { ...state.secrets };
  const secret_clocks = { ...(state.secret_clocks ?? {}) };
  const owned = Object.keys(secrets).filter((k) => wanted.has(secretObjectId(k) ?? ""));
  // Dated just after the deletion, not now: a recovery another device made since still wins the merge.
  const at = justAfter(latest([...owned.map((k) => secret_clocks[k]), ...rows.map((e) => e.deleted_at)])) ?? now.toISOString();
  for (const k of owned) {
    delete secrets[k];
    secret_clocks[k] = at;
  }
  for (const id of wanted) secret_clocks[erasedMarker(id)] = at;
  return { files: state.files, secrets, secret_clocks };
}

export function expiredDeletions(state: BlobPayload, opts: DeletedListOptions): string[] {
  const before = opts.now.getTime() - (opts.days ?? RECENTLY_DELETED_DAYS) * DAY;
  const secrets = indexSecrets(state.secrets);
  return [...deadRows(state, opts.isPersonalVault).values()]
    .flatMap((rows) => [...rows.values()])
    .filter((e) => Date.parse(e.deleted_at!) < before && secrets.has(e.id))
    .map((e) => e.id);
}

export async function eraseDeleted(ids: string[], now = new Date()): Promise<void> {
  await mergeIntoLocal(erasePayload(await readLocalState(), ids, now));
  scheduleSync();
}

export async function purgeExpiredDeletions(
  isPersonalVault: DeletedListOptions["isPersonalVault"],
  now = new Date(),
): Promise<number> {
  const ids = expiredDeletions(await readLocalState(), { now, isPersonalVault });
  if (ids.length) await eraseDeleted(ids, now);
  return ids.length;
}
