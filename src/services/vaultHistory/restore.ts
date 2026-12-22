import i18n from "@/i18n";
import { canonical, isAlive, stamped, tombstoned, unionKeys, type TimestampedEntity } from "@/services/crdt";
import {
  ENTITY_FILES,
  importMergedPayload,
  isSyncPaused,
  mergeBlobPayload,
  parseEntities,
  pullOtherDevices,
  push,
  readLocalState,
  reloadAllStores,
  runExclusiveSync,
  scheduleSync,
  serialMerge,
  syncInBackground,
  type BlobPayload,
} from "@/services/sync";
import { secretObjectId } from "@/services/syncExclusion";
import { useHistoryStore } from "@/stores/historyStore";
import { logFailure } from "@/lib/logger";
import { diffVaultStates, entityContent, type DiffOptions, type VaultChange } from "./diff";

export type RestoreItem = Pick<VaultChange, "file" | "id">;
type Item = RestoreItem;

function fieldsOf(e: TimestampedEntity | undefined): string[] {
  return e ? Object.keys(entityContent(e)).filter((k) => k !== "id") : [];
}

// Every field either side knows gets `at`, so a field added since the version is cleared too.
function revived(source: TimestampedEntity, target: TimestampedEntity | undefined, at: string): TimestampedEntity {
  const src = source as unknown as Record<string, unknown>;
  const fields = Object.fromEntries([...fieldsOf(target), ...fieldsOf(source)].map((k) => [k, src[k]]));
  const e = stamped(fields, at);
  return { ...e, id: source.id, clocks: { ...e.clocks, __deleted__: at } };
}

/** `target` with each item set back to its state in `source`, stamped `at` so it wins every merge. */
function writeBack(source: BlobPayload, target: BlobPayload, items: Item[], at: string): BlobPayload {
  const files = { ...target.files };
  const secrets = { ...target.secrets };
  const secret_clocks = { ...(target.secret_clocks ?? {}) };
  const inSource = new Set<string>();
  for (const file of new Set(items.map((i) => i.file))) {
    const past = new Map(parseEntities(source.files[file]).map((e) => [e.id, e]));
    const list = parseEntities(target.files[file]);
    for (const { id } of items.filter((i) => i.file === file)) {
      const before = past.get(id);
      const index = list.findIndex((e) => e.id === id);
      const now = index < 0 ? undefined : list[index];
      const next = before && isAlive(before) ? revived(before, now, at) : now && tombstoned(now, at);
      if (before) inSource.add(id);
      if (!next) continue;
      if (index < 0) list.push(next);
      else list[index] = next;
    }
    files[file] = JSON.stringify(list);
  }
  const ids = new Set(items.map((i) => i.id));
  for (const key of unionKeys(source.secrets, target.secrets)) {
    const id = secretObjectId(key);
    if (id === null || !ids.has(id)) continue;
    // A tombstone keeps its secrets, so putting one back must not erase them.
    const value = inSource.has(id) ? source.secrets[key] : undefined;
    if (value === undefined && !(key in secrets)) continue;
    if (value === undefined) delete secrets[key];
    else secrets[key] = value;
    secret_clocks[key] = at;
  }
  return { files, secrets, secret_clocks };
}

export function restoreItems(version: BlobPayload, current: BlobPayload, changes: RestoreItem[], at: string): BlobPayload {
  return writeBack(version, current, changes, at);
}

export function restoreAll(version: BlobPayload, current: BlobPayload, opts: DiffOptions, at: string): BlobPayload {
  return restoreItems(version, current, diffVaultStates(version, current, opts), at);
}

export async function mergeIntoLocal(next: BlobPayload): Promise<{ before: BlobPayload; after: BlobPayload }> {
  const result = await serialMerge(async () => {
    const before = await readLocalState();
    const after = mergeBlobPayload(before, next).payload;
    await importMergedPayload(after, before);
    return { before, after };
  });
  await reloadAllStores();
  return result;
}

// Compared by content and liveness: a merge may recompute `updated_at` on rows it didn't change.
function touchedItems(before: BlobPayload, after: BlobPayload): Item[] {
  const secretOwners = new Set(
    [...unionKeys(before.secrets, after.secrets)]
      .filter((k) => before.secrets[k] !== after.secrets[k])
      .map(secretObjectId),
  );
  const state = (e: TimestampedEntity) => canonical([entityContent(e), isAlive(e)]);
  const items: Item[] = [];
  for (const file of ENTITY_FILES) {
    const prev = new Map(parseEntities(before.files[file]).map((e) => [e.id, state(e)]));
    for (const e of parseEntities(after.files[file])) {
      if (prev.get(e.id) !== state(e) || secretOwners.has(e.id)) items.push({ file, id: e.id });
    }
  }
  return items;
}

/** The restore is applied on this device; the push carrying it (and its undo point) is retried by sync. */
export class RestoreNotPushedError extends Error {
  constructor(readonly reason: unknown) {
    super("Vault restored on this device but not yet sent to your other devices");
    this.name = "RestoreNotPushedError";
  }
}

export class SyncPausedError extends Error {
  constructor() {
    super(i18n.t("shared.vaultHistory.syncPaused"));
    this.name = "SyncPausedError";
  }
}

/**
 * Sets the whole vault back to `version` as a sync of its own: other devices' edits are pulled first so
 * the restore reverts them too, and the vault is pushed before (the undo point) and after.
 */
export async function restoreWholeVault(version: BlobPayload, opts: DiffOptions): Promise<void> {
  if (isSyncPaused()) throw new SyncPausedError();
  const failure = await runExclusiveSync(async () => {
    if (isSyncPaused()) throw new SyncPausedError();
    await pullOtherDevices();
    const next = restoreAll(version, await readLocalState(), opts, new Date().toISOString());
    await push();
    await mergeIntoLocal(next);
    try {
      await push({ snapshotBefore: true });
      return null;
    } catch (e) {
      return { e };
    }
  });
  if (failure) {
    syncInBackground(true).catch(logFailure("push after a vault history restore"));
    throw new RestoreNotPushedError(failure.e);
  }
}

/** Restores single items on this device, undoable from the history store; the normal sync carries them. */
export async function applyRestore(next: BlobPayload, label: string): Promise<void> {
  const { before, after } = await mergeIntoLocal(next);
  const items = touchedItems(before, after);
  // Re-stamped rather than re-imported: other devices already hold the restore's newer clocks.
  const rewriteTo = (source: BlobPayload) => async () => {
    await mergeIntoLocal(writeBack(source, await readLocalState(), items, new Date().toISOString()));
    scheduleSync();
  };
  useHistoryStore.getState().push({ label, undo: rewriteTo(before), redo: rewriteTo(after) });
  scheduleSync();
}
