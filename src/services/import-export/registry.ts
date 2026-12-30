import i18n from "@/i18n";
import { clientVersion } from "@/services/clientHeaders";
import { getSecret } from "@/services/vault";
import { ensurePublicKey } from "@/services/publicKeyStore";
import type { Connection, Folder, Identity, PortForwardingRule, Snippet, SshKey } from "@/types";
import { EXPORT_SCHEMA_VERSION } from "./formats";
import type { ExportBundle, FolderExport } from "./formats";
import type { ExportCtx, ImportCtx, ImportTally, ReloadFns, SecretGate, SelectionProps, StoreSlices } from "./context";
import { dupeItems, dupesOf, hasSelection, namedList } from "./context";
import type { DataTypeHandler } from "./handler";
import { keysHandler } from "./handlers/keys";
import { identitiesHandler } from "./handlers/identities";
import { assignConnectionEids, connectionsHandler } from "./handlers/connections";
import { snippetsHandler } from "./handlers/snippets";
import { portForwardingHandler } from "./handlers/portForwarding";

// ─── Handler registry ─────────────────────────────────────────────────────────
// Run in dependency order on export and import: a handler's eid map must be filled
// before any later handler references it. Folders go first, in the orchestrators.

export const HANDLERS: DataTypeHandler[] = [
  keysHandler,
  identitiesHandler,
  snippetsHandler,
  connectionsHandler,
  portForwardingHandler,
];

// ─── Folder utilities ─────────────────────────────────────────────────────────

function collectJumpHostConnectionIds(connections: Connection[], allConnections: Connection[], out: Set<string>): void {
  for (const c of connections) {
    for (const jh of c.jump_hosts ?? []) {
      if (jh.connection_id && !out.has(jh.connection_id)) {
        out.add(jh.connection_id);
        const jhConn = allConnections.find(x => x.id === jh.connection_id);
        if (jhConn) collectJumpHostConnectionIds([jhConn], allConnections, out);
      }
    }
  }
}

function collectSnippetCalls(ids: (string | undefined)[], all: Snippet[], out: Set<string>): void {
  for (const id of ids) {
    const snippet = id && !out.has(id) ? all.find(s => s.id === id) : undefined;
    if (!snippet) continue;
    out.add(snippet.id);
    collectSnippetCalls(snippet.steps.map(st => st.kind === "snippet" ? st.snippet_id : undefined), all, out);
  }
}

function notSelected<T extends { id: string }>(all: T[], selected: T[], ids: (string | undefined)[]): T[] {
  const wanted = new Set(ids);
  const have = new Set(selected.map(i => i.id));
  return all.filter(i => wanted.has(i.id) && !have.has(i.id));
}

function walkParentChain(startId: string, all: Folder[], out: Set<string>) {
  let cur = all.find(f => f.id === startId);
  while (cur && !out.has(cur.id)) {
    out.add(cur.id);
    cur = cur.parent_folder_id ? all.find(f => f.id === cur!.parent_folder_id) : undefined;
  }
}

function buildFolderEidMap(ids: Set<string>, all: Folder[], prefix: string, offset: number): Map<string, string> {
  const needed = all.filter(f => ids.has(f.id));
  return new Map(needed.map((f, i) => [f.id, `${prefix}${offset + i}`]));
}

function toFolderExports(all: Folder[], eidMap: Map<string, string>): FolderExport[] {
  return all
    .filter(f => eidMap.has(f.id))
    .map(f => ({
      _eid: eidMap.get(f.id)!,
      name: f.name,
      object_type: f.object_type,
      parent_folder_eid: f.parent_folder_id ? eidMap.get(f.parent_folder_id) : undefined,
      color: f.color,
      icon: f.icon,
    }));
}

// ─── Export orchestrator ──────────────────────────────────────────────────────

async function appVersionField(): Promise<{ app_version?: string }> {
  const version = await clientVersion();
  return version ? { app_version: version } : {};
}

export async function buildBundle(
  enabled: Record<string, boolean>,
  stores: StoreSlices,
  vaultIds: string[],
  selection: SelectionProps,
  mayExportSecrets: SecretGate,
  { includeRelatedCredentials = false }: { includeRelatedCredentials?: boolean } = {},
): Promise<ExportBundle> {
  // 1. Resolve cascade for identities/keys (connections pull in their identities, etc.)
  const selectedByKey: Record<string, unknown[]> = {};
  for (const h of HANDLERS) {
    if (!enabled[h.key]) { selectedByKey[h.key] = []; continue; }
    selectedByKey[h.key] = h.selectItems(stores, vaultIds, selection);
  }

  // Cascade: port forwarding rules → referenced connections.
  const allLiveConnections = stores.connections.filter(c => !c.deleted_at);
  const pfConnectionIds = new Set(
    (selectedByKey["portForwardingRules"] as PortForwardingRule[]).flatMap((r) => r.connection_ids),
  );
  if (pfConnectionIds.size > 0) {
    const existingConnIds = new Set((selectedByKey["connections"] as Connection[]).map(c => c.id));
    const toAdd = allLiveConnections.filter(c => pfConnectionIds.has(c.id) && !existingConnIds.has(c.id));
    if (toAdd.length > 0) selectedByKey["connections"] = [...(selectedByKey["connections"] as Connection[]), ...toAdd];
  }

  // Cascade: connections → jump host connections (recursive)
  const jumpHostConnIds = new Set<string>();
  collectJumpHostConnectionIds(selectedByKey["connections"] as Connection[], allLiveConnections, jumpHostConnIds);
  if (jumpHostConnIds.size > 0) {
    const existingConnIds = new Set((selectedByKey["connections"] as Connection[]).map(c => c.id));
    const toAdd = allLiveConnections.filter(c => jumpHostConnIds.has(c.id) && !existingConnIds.has(c.id));
    if (toAdd.length > 0) selectedByKey["connections"] = [...(selectedByKey["connections"] as Connection[]), ...toAdd];
  }

  // Cascade: connections → their pre/post-connect snippets and the snippets those call
  const liveSnippets = stores.snippets.filter(s => !s.deleted_at);
  const hookSnippetIds = new Set<string>();
  collectSnippetCalls((selectedByKey["connections"] as Connection[]).flatMap(c => [c.pre_snippet_id, c.post_snippet_id]), liveSnippets, hookSnippetIds);
  const hookSnippets = notSelected(liveSnippets, selectedByKey["snippets"] as Snippet[], [...hookSnippetIds]);
  if (hookSnippets.length > 0) selectedByKey["snippets"] = [...selectedByKey["snippets"], ...hookSnippets];

  // Cascade: connections → identities → keys (including jump host identities).
  // Left out unless asked for, the linked ones travel as refs the importer can relink.
  const connItems = selectedByKey["connections"] as Connection[];
  const linkedIdentities = notSelected(stores.identities, selectedByKey["identities"] as Identity[], [
    ...connItems.map(c => c.identity_id),
    ...connItems.flatMap(c => (c.jump_hosts ?? []).map(jh => jh.identity_id)),
    ...connItems.map(c => c.rdp_gateway?.identity_id),
  ]);
  if (includeRelatedCredentials) selectedByKey["identities"] = [...selectedByKey["identities"], ...linkedIdentities];
  const keyUsers: { key_id?: string }[] = [...(selectedByKey["identities"] as Identity[]), ...connItems];
  const linkedKeys = notSelected(stores.keys, selectedByKey["keys"] as SshKey[], keyUsers.map(u => u.key_id));
  if (includeRelatedCredentials) selectedByKey["keys"] = [...selectedByKey["keys"], ...linkedKeys];

  // 2. Collect folder IDs from all handlers
  const mainFolderIds = new Set<string>();
  const snippetFolderIds = new Set<string>();
  for (const h of HANDLERS) {
    h.accumulateFolderIds(selectedByKey[h.key], mainFolderIds, snippetFolderIds);
    if (enabled[h.key] && !hasSelection(selection)) h.accumulateVaultFolderIds(stores, vaultIds, mainFolderIds, snippetFolderIds);
  }

  // 3. Walk parent chains
  const neededMain = new Set<string>();
  for (const id of mainFolderIds) walkParentChain(id, stores.folders, neededMain);
  const neededSnippet = new Set<string>();
  for (const id of snippetFolderIds) walkParentChain(id, stores.snippetFolders, neededSnippet);

  // 4. Build eid maps (snippet folders offset past main folders so eids stay unique)
  const folderEidMap = buildFolderEidMap(neededMain, stores.folders, "f", 0);
  const snippetFolderEidMap = buildFolderEidMap(neededSnippet, stores.snippetFolders, "f", folderEidMap.size);

  // A secret the gate holds back is left out on purpose; one that fails to read
  // would leave the file looking complete without it, so the export stops instead.
  const unreadable = new Set<string>();
  const ctx: ExportCtx = {
    readSecret: (object) =>
      mayExportSecrets(object)
        ? (key) => getSecret(key).catch(() => { unreadable.add(object.id); return null; })
        : async () => null,
    folderEidMap,
    snippetFolderEidMap,
    keyEidMap: new Map(),
    identityEidMap: new Map(),
    connectionEidMap: new Map(),
    snippetEidMap: new Map(),
    allFolders: stores.folders,
    allSnippetFolders: stores.snippetFolders,
    allIdentities: stores.identities,
    allKeys: stores.keys,
    keyRefs: includeRelatedCredentials ? [] : linkedKeys,
    identityRefs: includeRelatedCredentials ? [] : linkedIdentities,
    publicKey: (key) => mayExportSecrets(key) ? ensurePublicKey(key).catch(() => null) : Promise.resolve(null),
  };

  // 5. Build bundle — handlers run in registry order so eid maps are ready for deps
  const bundle: ExportBundle = {
    version: EXPORT_SCHEMA_VERSION,
    exported_at: new Date().toISOString(),
    ...await appVersionField(),
    folders: [
      ...toFolderExports(stores.folders, folderEidMap),
      ...toFolderExports(stores.snippetFolders, snippetFolderEidMap),
    ],
    connections: [],
    identities: [],
    keys: [],
    snippets: [],
    portForwardingRules: [],
  };

  // Snippets name the hosts they run on, which are written after them.
  assignConnectionEids(selectedByKey["connections"] as Connection[], ctx);
  for (const h of HANDLERS) {
    await h.buildExports(selectedByKey[h.key], ctx, bundle);
  }

  if (unreadable.size > 0) {
    const named: { id: string; name?: string; username?: string }[] = [...stores.keys, ...stores.identities, ...stores.connections];
    const names = [...unreadable].map((id) => {
      const o = named.find((n) => n.id === id);
      return o?.name || o?.username || id;
    });
    throw new Error(i18n.t("common.error.exportSecretsUnreadable", { names: namedList(names) }));
  }

  return bundle;
}

// ─── Import helpers ───────────────────────────────────────────────────────────

function withAncestors(eids: Set<string>, folders: FolderExport[]): Set<string> {
  let changed = true;
  while (changed) {
    changed = false;
    for (const f of folders) {
      if (eids.has(f._eid) && f.parent_folder_eid && !eids.has(f.parent_folder_eid)) {
        eids.add(f.parent_folder_eid);
        changed = true;
      }
    }
  }
  return eids;
}

function itemFolderEids(bundle: ExportBundle, skipped: ReadonlySet<object> = new Set()): Set<string> {
  const items = [...bundle.connections, ...bundle.keys, ...bundle.identities, ...bundle.snippets, ...bundle.portForwardingRules];
  return new Set(items.flatMap(i => i._folder_eid && !skipped.has(i) ? [i._folder_eid] : []));
}

// Folders of `bundle` worth importing once `skipped` items are left out:
// ancestors of a kept item, and empty leaf folders with their ancestors.
export function importableFolders(bundle: ExportBundle, skipped: ReadonlySet<object>): FolderExport[] {
  const holding = itemFolderEids(bundle);
  const keptHolding = itemFolderEids(bundle, skipped);
  const parents = new Set(bundle.folders.map(f => f.parent_folder_eid));
  const seeds = bundle.folders
    .filter(f => keptHolding.has(f._eid) || (!holding.has(f._eid) && !parents.has(f._eid)))
    .map(f => f._eid);
  const keep = withAncestors(new Set(seeds), bundle.folders);
  return bundle.folders.filter(f => keep.has(f._eid));
}

function matchingFolder(ctx: ImportCtx, folder: FolderExport, parentId: string | undefined): Folder | undefined {
  return ctx.existingFolders.find(e =>
    !e.deleted_at && (e.vault_id ?? "personal") === ctx.vault_id && e.object_type === folder.object_type &&
    e.name === folder.name && (e.parent_folder_id ?? undefined) === parentId);
}

// ─── Import orchestrator ──────────────────────────────────────────────────────

export async function runImport(
  bundle: ExportBundle,
  ctx: ImportCtx,
): Promise<ImportTally> {
  let imported = 0;
  let errors = 0;

  // 1. Folders — reused when the vault already has one of the same name, type and parent
  ctx.skipped ??= ctx.skipDupes ? dupeItems(bundle, dupesOf(ctx)) : new Set();
  const pending = importableFolders(bundle, ctx.skipped);
  let maxPasses = pending.length + 1;
  while (pending.length > 0 && maxPasses-- > 0) {
    const remaining: FolderExport[] = [];
    for (const folder of pending) {
      const isSnippet = folder.object_type === "snippet";
      const parentMap = isSnippet ? ctx.snippetFolderEidMap : ctx.folderEidMap;
      if (!folder.parent_folder_eid || parentMap.has(folder.parent_folder_eid)) {
        try {
          const parentId = folder.parent_folder_eid ? parentMap.get(folder.parent_folder_eid) : undefined;
          const existing = matchingFolder(ctx, folder, parentId);
          if (existing) {
            parentMap.set(folder._eid, existing.id);
            continue;
          }
          const saveFn = isSnippet ? ctx.stores.saveSnippetFolder : ctx.stores.saveFolder;
          const saved = await saveFn({ name: folder.name, object_type: folder.object_type, parent_folder_id: parentId, vault_id: ctx.vault_id, color: folder.color, icon: folder.icon });
          parentMap.set(folder._eid, saved.id);
          imported++;
        } catch { errors++; }
      } else {
        remaining.push(folder);
      }
    }
    pending.splice(0, pending.length, ...remaining);
  }
  // Whatever is still pending points at a parent that never came: not imported.
  errors += pending.length;

  // 2. Run handlers in dependency order (keys → identities → connections → ...)
  for (const h of HANDLERS) {
    const result = await h.importItems(bundle, ctx);
    imported += result.imported;
    errors += result.errors;
  }
  for (const link of ctx.deferred) await link().catch(() => { errors++; });

  return { imported, errors };
}

// ─── Reload all stores ────────────────────────────────────────────────────────

export async function reloadAll(reloaders: ReloadFns): Promise<void> {
  await Promise.all([
    reloaders.loadConnections(),
    reloaders.loadIdentities(),
    reloaders.loadKeys(),
    reloaders.loadFolders(),
    reloaders.loadSnippets(),
    reloaders.loadSnippetFolders(),
    reloaders.loadPfRules(),
  ]);
}
