import i18n from "@/i18n";
import type {
  Connection, ConnectionFormData,
  Folder, FolderFormData,
  Identity, IdentityFormData,
  PortForwardingRule, PortForwardingRuleFormData,
  Snippet, SnippetFormData,
  SshKey, SshKeyFormData,
} from "@/types";
import { publicKeyBlob } from "@/services/sshPublicKey";
import { groupBy } from "@/utils/groupBy";
import type { ConnectionExport, ExportBundle, IdentityExport, KeyExport, KeyRefExport, PortForwardingRuleExport, SnippetExport } from "./formats";

// ─── Store slices ─────────────────────────────────────────────────────────────
// All data the export/import system reads from Zustand, passed as plain objects
// so handlers don't need to import individual stores.

export interface StoreSlices {
  connections: Connection[];
  identities: Identity[];
  keys: SshKey[];
  folders: Folder[];
  snippets: Snippet[];
  snippetFolders: Folder[];
  pfRules: PortForwardingRule[];
}

// Store methods needed during import, grouped into one object instead of N params.
export interface ImportStores {
  saveFolder(data: FolderFormData): Promise<Folder>;
  saveSnippetFolder(data: FolderFormData): Promise<Folder>;
  saveKey(data: SshKeyFormData): Promise<SshKey>;
  saveIdentity(data: IdentityFormData): Promise<Identity>;
  saveConnection(data: ConnectionFormData): Promise<Connection>;
  createSnippet(data: SnippetFormData): Promise<Snippet>;
  updateSnippet(id: string, data: SnippetFormData): Promise<void>;
  createPfRule(data: PortForwardingRuleFormData): Promise<PortForwardingRule>;
}

// Store reload methods called after a successful import.
export interface ReloadFns {
  loadConnections(): Promise<void>;
  loadIdentities(): Promise<void>;
  loadKeys(): Promise<void>;
  loadFolders(): Promise<void>;
  loadSnippets(): Promise<void>;
  loadSnippetFolders(): Promise<void>;
  loadPfRules(): Promise<void>;
}

// ─── Selection props ──────────────────────────────────────────────────────────
// Generic over handler keys ("connections", "keys", "snippets", …) so every
// entity type flows through one path. Handlers read it only via the helpers below.

export interface SelectionProps {
  single?: { key: string; id: string };
  bulk?: Partial<Record<string, string[]>>;
}

// The handler keys the selection targets, or null for a full export. An empty
// bulk list does not count, so keys-only (passed with `identities: []`) → {keys}.
export function selectionTargets(s: SelectionProps): Set<string> | null {
  if (s.single) return new Set([s.single.key]);
  if (s.bulk) {
    const keys = Object.keys(s.bulk).filter((k) => (s.bulk![k]?.length ?? 0) > 0);
    if (keys.length > 0) return new Set(keys);
  }
  return null;
}

export function handlerActive(key: string, s: SelectionProps): boolean {
  const targets = selectionTargets(s);
  return targets === null || targets.has(key);
}

// The ids `key` should restrict its export to, or null for "all in vault".
export function selectedIds(key: string, s: SelectionProps): string[] | null {
  if (s.single?.key === key) return [s.single.id];
  const bulk = s.bulk?.[key];
  return bulk && bulk.length > 0 ? bulk : null;
}

export function isSingleSelection(key: string, s: SelectionProps): boolean {
  return s.single?.key === key;
}

export function hasSelection(s: SelectionProps): boolean {
  return selectionTargets(s) !== null;
}

// ─── Export context ───────────────────────────────────────────────────────────
// Shared mutable state threaded through all export handlers.
// Handlers read allFolders/allIdentities/allKeys for cascade resolution
// and write into the eid maps so later handlers can cross-reference.

export type SecretGate = (object: { id: string; vault_id?: string }) => boolean;

export interface ExportCtx {
  /** Resolves null when the caller may not both view and copy this object's secrets. */
  readSecret: (object: { id: string; vault_id?: string }) => (key: string) => Promise<string | null>;
  folderEidMap: Map<string, string>;
  snippetFolderEidMap: Map<string, string>;
  keyEidMap: Map<string, string>;
  identityEidMap: Map<string, string>;
  connectionEidMap: Map<string, string>;
  snippetEidMap: Map<string, string>;
  allFolders: Folder[];
  allSnippetFolders: Folder[];
  allIdentities: Identity[];
  allKeys: SshKey[];
  keyRefs: SshKey[];
  identityRefs: Identity[];
  publicKey: (key: SshKey) => Promise<string | null>;
}

// ─── Import context ───────────────────────────────────────────────────────────
// Shared mutable state threaded through all import handlers.
// Eid maps are populated by each handler so later handlers can resolve refs.

export interface ImportCtx {
  vault_id: string;
  tag: string;
  skipDupes: boolean;
  // Bundle items the caller chose to leave out; overrides `skipDupes`.
  skipped?: ReadonlySet<object>;
  existingConnections: Connection[];
  existingKeys: SshKey[];
  // Public halves of `existingKeys` by id; without it keys match by name alone.
  existingPublicKeys?: ReadonlyMap<string, string>;
  existingIdentities: Identity[];
  existingSnippets: Snippet[];
  existingPfRules: PortForwardingRule[];
  existingFolders: Folder[];
  folderEidMap: Map<string, string>;
  snippetFolderEidMap: Map<string, string>;
  keyEidMap: Map<string, string>;
  identityEidMap: Map<string, string>;
  connectionEidMap: Map<string, string>;
  snippetEidMap: Map<string, string>;
  stores: ImportStores;
  // Links the import could not restore, so the summary can name them.
  unresolved: UnresolvedLink[];
  // Bundle items saved in full; an overwrite deletes the original only for these.
  saved: Set<object>;
  // Links to objects a later handler creates, run once every handler is done.
  deferred: (() => Promise<void>)[];
}

export type LinkKind = "key" | "identity" | "folder" | "snippet" | "connection";

export interface UnresolvedLink {
  item: string;
  kind: LinkKind;
}

type FreshKey = "folderEidMap" | "snippetFolderEidMap" | "keyEidMap" | "identityEidMap" | "connectionEidMap" | "snippetEidMap" | "unresolved" | "saved" | "deferred";

export function newImportCtx(base: Omit<ImportCtx, FreshKey>): ImportCtx {
  return {
    ...base,
    folderEidMap: new Map(),
    snippetFolderEidMap: new Map(),
    keyEidMap: new Map(),
    identityEidMap: new Map(),
    connectionEidMap: new Map(),
    snippetEidMap: new Map(),
    unresolved: [],
    saved: new Set(),
    deferred: [],
  };
}

// A ref that resolves to nothing is recorded against `item`. `rawId` (pre-v0.43.0
// source-vault id) never maps here, so without a resolvable `_eid` it is a lost link.
export function linkTo(
  ctx: ImportCtx,
  eidMap: ReadonlyMap<string, string>,
  eid: string | undefined,
  item: string | undefined,
  kind: LinkKind,
  rawId?: string,
): string | undefined {
  const id = eid ? eidMap.get(eid) : undefined;
  if (id === undefined && (eid || rawId)) ctx.unresolved.push({ item: item ?? "", kind });
  return id;
}

export interface ImportTally {
  imported: number;
  errors: number;
}

// `linkTo` for one item: every lost link is reported under `item`.
export function linker(ctx: ImportCtx, item: string | undefined) {
  return (eidMap: ReadonlyMap<string, string>, eid: string | undefined, kind: LinkKind, rawId?: string) =>
    linkTo(ctx, eidMap, eid, item, kind, rawId);
}

// Only an item that kept all its links is `saved`, so an overwrite never trades a
// working original for a copy missing one. A failed save reports no links.
export async function importItem(ctx: ImportCtx, tally: ImportTally, item: object, save: () => Promise<void>): Promise<void> {
  const before = ctx.unresolved.length;
  try {
    await save();
    tally.imported++;
    if (ctx.unresolved.length === before) ctx.saved.add(item);
  } catch {
    ctx.unresolved.length = before;
    tally.errors++;
  }
}

const MAX_NAMED = 5;

export function namedList(names: string[]): string {
  const shown = names.slice(0, MAX_NAMED).join(", ");
  return names.length > MAX_NAMED ? `${shown} (+${names.length - MAX_NAMED})` : shown;
}

export interface Replacement {
  item: object;
  originalId: string;
  remove: (id: string) => Promise<void>;
}

// Deletes the originals whose bundle copy was saved in full, each once.
// `kept` counts the originals left in place because no copy of them came in whole.
export async function removeReplaced(replacements: Replacement[], saved: ReadonlySet<object>): Promise<{ failed: number; kept: number }> {
  const due = new Map<string, Replacement>();
  for (const r of replacements) if (saved.has(r.item)) due.set(r.originalId, r);
  const kept = new Set(replacements.map((r) => r.originalId).filter((id) => !due.has(id))).size;
  const results = await Promise.allSettled([...due.values()].map((r) => r.remove(r.originalId)));
  return { failed: results.filter((r) => r.status === "rejected").length, kept };
}

export function existingConnectionsForVault<T extends { vault_id?: string }>(connections: T[], vault_id: string): T[] {
  return connections.filter((connection) => (connection.vault_id ?? "personal") === vault_id);
}

// A skipped item the vault already has still resolves references to that existing copy.
export function skipItem(
  ctx: ImportCtx,
  item: { _eid?: string },
  matchId: string | undefined,
  eidMap?: Map<string, string>,
): boolean {
  const skip = ctx.skipped ? ctx.skipped.has(item) : ctx.skipDupes && matchId !== undefined;
  if (skip && item._eid && matchId) eidMap?.set(item._eid, matchId);
  return skip;
}

export function resolveRefs<T extends { _eid: string }>(
  refs: T[] | undefined,
  match: (ref: T) => string | undefined,
  eidMap: Map<string, string>,
): void {
  for (const ref of refs ?? []) {
    const id = match(ref);
    if (id) eidMap.set(ref._eid, id);
  }
}

// ─── Shared handler methods ───────────────────────────────────────────────────

interface VaultItem {
  id: string;
  deleted_at?: string | null;
  vault_id?: string;
  folder_id?: string;
}

export function inVaults<T extends VaultItem>(items: T[], vaultIds: string[]): T[] {
  return items.filter((i) => !i.deleted_at && vaultIds.includes(i.vault_id ?? "personal"));
}

// The five selection/count methods every DataTypeHandler spells identically.
// `labelKey` is the i18n suffix (only portForwarding differs from the handler
// key) and `folderType` is the `object_type` of the folders this type lives in.
export function selectionMethods<T extends VaultItem>(
  key: string,
  labelKey: string,
  slice: (stores: StoreSlices) => T[],
  folderType: "connection" | "keychain" | "port_forwarding" | "snippet",
) {
  const isSnippet = folderType === "snippet";
  return {
    isActive(s: SelectionProps) {
      return handlerActive(key, s);
    },
    checkboxLabel(s: SelectionProps, count: number) {
      const ids = selectedIds(key, s);
      return i18n.t(`importExport.export.checkboxLabel.${labelKey}`, { count: ids ? ids.length : count });
    },
    countAvailable(stores: StoreSlices, vaultIds: string[]) {
      return inVaults(slice(stores), vaultIds).length;
    },
    selectItems(stores: StoreSlices, vaultIds: string[], s: SelectionProps) {
      const ids = selectedIds(key, s);
      return inVaults(slice(stores), vaultIds).filter((i) => ids === null || ids.includes(i.id));
    },
    accumulateFolderIds(items: unknown[], main: Set<string>, snippet: Set<string>) {
      const target = isSnippet ? snippet : main;
      for (const i of items as T[]) if (i.folder_id) target.add(i.folder_id);
    },
    accumulateVaultFolderIds(stores: StoreSlices, vaultIds: string[], main: Set<string>, snippet: Set<string>) {
      const target = isSnippet ? snippet : main;
      for (const f of inVaults(isSnippet ? stores.snippetFolders : stores.folders, vaultIds)) {
        if (f.object_type === folderType) target.add(f.id);
      }
    },
  };
}

// The live (non-tombstoned) items of one vault, for the import duplicate check.
export function liveInVault<T extends { deleted_at?: string | null; vault_id?: string }>(
  items: T[],
  vault_id: string,
): T[] {
  return items.filter((i) => !i.deleted_at && (i.vault_id ?? "personal") === vault_id);
}

type ExistingItems = Pick<ImportCtx, "existingConnections" | "existingKeys" | "existingPublicKeys" | "existingIdentities" | "existingSnippets" | "existingPfRules">;

type ConnectionAddress = { name?: string; host?: string; port?: number | string; username?: string; connection_type?: string; serial_port?: string; local?: { shell?: string; cwd?: string; startup_command?: string } };

const connectionKey = (c: ConnectionAddress) =>
  c.connection_type === "serial" ? `serial:${c.serial_port ?? ""}`
    : c.connection_type === "local"
      ? `local:${c.name ?? ""}:${c.local?.shell ?? ""}:${c.local?.cwd ?? ""}:${c.local?.startup_command ?? ""}`
      : `${c.connection_type === "telnet" ? "telnet:" : ""}${c.host}:${Number(c.port)}:${c.username ?? ""}`;
const addressKey = (c: ConnectionAddress) => {
  if (c.connection_type === "local") return undefined;
  if (c.connection_type === "serial") return c.serial_port && connectionKey(c);
  return `${c.connection_type ?? "ssh"}:${c.host}:${Number(c.port)}`;
};
const identityKey = (i: { name?: string; username: string }) => i.name ? `${i.name}\0${i.username}` : undefined;

function idsByKey<T extends { id: string }>(items: T[], key: (item: T) => string | undefined): Map<string, string> {
  const ids = new Map<string, string>();
  for (const item of items) {
    const k = key(item);
    if (k !== undefined && !ids.has(k)) ids.set(k, item.id);
  }
  return ids;
}

function uniqueIdsByKey<T extends { id: string }>(items: T[], key: (item: T) => string | undefined): Map<string, string> {
  const ids = idsByKey(items, key);
  const seen = new Set<string>();
  for (const item of items) {
    const k = key(item);
    if (k === undefined) continue;
    if (seen.has(k)) ids.delete(k);
    seen.add(k);
  }
  return ids;
}

// The existing item each bundle item duplicates, if any: the one definition of a duplicate.
export function findDupes(existing: ExistingItems, vault_id: string) {
  const connections = idsByKey(existingConnectionsForVault(existing.existingConnections, vault_id), connectionKey);
  const atAddress = groupBy(liveInVault(existing.existingConnections, vault_id), addressKey);
  // One side without a user name can still be the same login; two different names can't.
  const hostsAt = (c: ConnectionExport) => {
    const key = c._match_address ? addressKey(c) : undefined;
    return key ? (atAddress.get(key) ?? []).filter((h) => !h.username || !c.username || h.username === c.username) : [];
  };
  // No id when several hosts fit: nothing may replace or link to a guessed one.
  const connection = (c: ConnectionExport) => {
    const hosts = hostsAt(c);
    return lookup(connections, connectionKey(c)) ?? (hosts.length === 1 ? hosts[0].id : undefined);
  };
  const liveKeys = liveInVault(existing.existingKeys, vault_id);
  const blobOf = (id: string) => publicKeyBlob(existing.existingPublicKeys?.get(id));
  const keysByBlob = idsByKey(liveKeys, k => blobOf(k.id));
  const keysByName = idsByKey(liveKeys, k => k.name || undefined);
  const keysByUniqueName = uniqueIdsByKey(liveKeys, k => k.name || undefined);
  const identities = idsByKey(liveInVault(existing.existingIdentities, vault_id), identityKey);
  const snippets = idsByKey(liveInVault(existing.existingSnippets, vault_id), s => s.name);
  const pfRules = idsByKey(liveInVault(existing.existingPfRules, vault_id), r => r.name);
  const lookup = (ids: Map<string, string>, k: string | undefined) => k === undefined ? undefined : ids.get(k);
  return {
    connection,
    hostsAt,
    hasConnection: (c: ConnectionExport) => connection(c) !== undefined || hostsAt(c).length > 0,
    key: (k: KeyExport) => {
      const blob = publicKeyBlob(k.public_key);
      const same = lookup(keysByBlob, blob);
      if (same) return same;
      const named = lookup(keysByName, k.name || undefined);
      // A vault key with a known public half is that key only; no other key takes its name.
      return named && blobOf(named) ? undefined : named;
    },
    keyRef: (r: KeyRefExport) => {
      const blob = publicKeyBlob(r.public_key);
      return blob ? lookup(keysByBlob, blob) : lookup(keysByUniqueName, r.name || undefined);
    },
    identity: (i: IdentityExport) => lookup(identities, identityKey(i)),
    snippet: (s: SnippetExport) => lookup(snippets, s.name),
    pfRule: (r: PortForwardingRuleExport) => lookup(pfRules, r.name),
  };
}

export type Dupes = ReturnType<typeof findDupes>;

const dupesByCtx = new WeakMap<ImportCtx, Dupes>();

export function dupesOf(ctx: ImportCtx): Dupes {
  let dupes = dupesByCtx.get(ctx);
  if (!dupes) dupesByCtx.set(ctx, dupes = findDupes(ctx, ctx.vault_id));
  return dupes;
}

export function dupeItems(bundle: ExportBundle, dupes: Dupes): Set<object> {
  return new Set<object>([
    ...bundle.connections.filter(dupes.hasConnection),
    ...bundle.keys.filter(k => dupes.key(k)),
    ...bundle.identities.filter(i => dupes.identity(i)),
    ...bundle.snippets.filter(s => dupes.snippet(s)),
    ...bundle.portForwardingRules.filter(r => dupes.pfRule(r)),
  ]);
}
