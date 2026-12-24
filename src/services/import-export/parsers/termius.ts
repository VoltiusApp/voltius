import { invoke } from "@/lib/invoke";
import i18n from "@/i18n";
import type {
  ConnectionExport,
  ExportBundle,
  FolderExport,
  IdentityExport,
  ImportNotice,
  JumpHostExport,
  KeyExport,
  PortForwardingRuleExport,
  SnippetExport,
} from "../formats";

// Termius stores its data in Chromium IndexedDB. The Rust extractor
// (`termius_extract` Tauri command) reads its IndexedDB store, decodes the V8
// Structured-Clone envelope, decrypts every per-field encrypted blob with
// XSalsa20-Poly1305, and returns one TermiusRecord per IndexedDB row. Each
// record carries:
//   - db_name           : which Termius store ("hosts", "ssh_identities", …)
//   - termius_id        : primary key
//   - foreign_keys      : envelope nested-object FKs (ssh_config, group, …)
//   - foreign_key_arrays: array FKs (host_chains.hosts_chain → [host_id, …])
//   - decrypted         : merged body (envelope plaintext + decrypted blobs)
//
// We classify by `db_name` and resolve relations across the graph:
//   host ──(ssh_config.id)──► sshConfig  (1:1)
//   host ──(group.id)──► group
//   ssh_config_identity (ssh_config.id, identity.id)  — host↔identity bridge
//   ssh_identity ──(ssh_key.id, when is_visible:false)──► ssh_key
//   host_chains (ssh_config.id → [host_id, …])  — jump hosts
//   pf_rules (host.id)  — port forwarding rules per host

// ─── Rust-side record shape (Tauri command output) ────────────────────────────

interface TermiusRecord {
  db_name: string;
  termius_id: number;
  local_id?: number;
  updated_at?: string;
  status?: string;
  foreign_keys?: Record<string, number>;
  foreign_key_arrays?: Record<string, number[]>;
  decrypted: Record<string, unknown>;
}

interface TermiusSnapshot {
  version: 2;
  records: TermiusRecord[];
  /** Per store, the records the extractor left out because they had no `id` nor `local_id`. */
  unreadable?: Record<string, number>;
}

// ─── Helpers ──────────────────────────────────────────────────────────────────

function str(v: unknown): string | undefined {
  return typeof v === "string" && v.length > 0 ? v : undefined;
}

function bool(v: unknown): boolean | undefined {
  return typeof v === "boolean" ? v : undefined;
}

function num(v: unknown): number | undefined {
  return typeof v === "number" && Number.isFinite(v) ? v : undefined;
}

function parseEnvVars(raw?: string): { id: string; key: string; value: string }[] {
  if (!raw || raw === "{}") return [];
  try {
    const obj = JSON.parse(raw) as Record<string, unknown>;
    return Object.entries(obj).map(([key, value]) => ({
      id: crypto.randomUUID(),
      key,
      value: String(value),
    }));
  } catch {
    return [];
  }
}

function tunnelTypeOf(pfType?: string): "local" | "remote" | "dynamic" {
  const t = (pfType ?? "").toLowerCase();
  if (t.startsWith("remote")) return "remote";
  if (t.startsWith("dynamic")) return "dynamic";
  return "local";
}

// ─── Index by db_name + id ────────────────────────────────────────────────────

interface Indexed {
  hosts: Map<number, TermiusRecord>;
  sshConfigs: Map<number, TermiusRecord>;
  sshConfigSettings: Map<number, TermiusRecord>; // settings sibling (env_vars, port, agent_forwarding)
  groups: Map<number, TermiusRecord>;
  sshIdentities: Map<number, TermiusRecord>;
  identitySettings: Map<number, TermiusRecord>; // settings sibling for identities
  sshKeys: Map<number, TermiusRecord>;
  sshKeyAuth: Map<number, TermiusRecord>; // username/password sibling of a key
  sshConfigIdentities: TermiusRecord[];
  hostChains: TermiusRecord[];
  pfRules: TermiusRecord[];
  snippets: TermiusRecord[];
  snippetPackages: TermiusRecord[];
  hostSnippets: TermiusRecord[];
  tags: Map<number, TermiusRecord>;
  tagHosts: TermiusRecord[];
}

interface KeyBuildResult {
  keys: KeyExport[];
  keyEidByTermiusId: Map<number, string>;
}

interface FolderBuildResult {
  folders: FolderExport[];
  folderEidById: Map<number, string>;
}

interface IdentityBuildResult {
  identities: IdentityExport[];
  identityBySshConfigId: Map<number, TermiusRecord>;
  /** Keyed by `recordKey`: identities come from two stores, whose local ids can coincide. */
  identityEidByRecord: Map<string, string>;
}

interface ConnectionBuildInput {
  keyEidByTermiusId: Map<number, string>;
  folderEidByGroupId: Map<number, string>;
  identityBySshConfigId: Map<number, TermiusRecord>;
  identityEidByRecord: Map<string, string>;
}

// ─── Stores and references ───────────────────────────────────────────────────

/** The stores the import reads. A record kept in any other store is never imported anyway. */
const IMPORTED_STORES = [
  "hosts", "ssh_configs", "settings", "groups", "ssh_identities", "ssh_config_identities", "keys",
  "host_chains", "pf_rules", "snippets", "snippets_packages", "host_snippets", "tags", "tag_hosts",
] as const;
type ImportedStore = (typeof IMPORTED_STORES)[number];

function isImportedStore(name: string): name is ImportedStore {
  return (IMPORTED_STORES as readonly string[]).includes(name);
}

/** Which store a reference field points into. */
const REFERENCE_TARGETS: Record<string, ImportedStore> = {
  ssh_config: "ssh_configs",
  group: "groups",
  parent_group: "groups",
  ssh_key: "keys",
  identity: "ssh_identities",
  host: "hosts",
  hosts_chain: "hosts",
};

// The package reference's field name isn't pinned down ("package" in the snapshots seen so
// far), so any field naming a package counts.
function targetStore(field: string): ImportedStore | undefined {
  return REFERENCE_TARGETS[field] ?? (field.includes("package") ? "snippets_packages" : undefined);
}

/** A record's identity across stores: the extractor's keys are unique only within one. */
function recordKey(r: TermiusRecord): string {
  return `${r.db_name}:${r.termius_id}`;
}

/** The number a label-less record is named by: its local id while it has no cloud id. */
function shownId(r: TermiusRecord): number {
  return r.termius_id < 0 ? (r.local_id ?? -r.termius_id) : r.termius_id;
}

/**
 * A record Termius never synced points at its targets by negated local id. Once a target
 * has synced it is keyed by its cloud id instead, so such a reference is moved over to it,
 * looked up in the store the field points into (local ids repeat across stores).
 */
function withSyncedTargets(records: TermiusRecord[]): TermiusRecord[] {
  const cloudIdByLocal = new Map<string, Map<number, number>>();
  for (const r of records) {
    if (r.termius_id <= 0 || r.local_id == null) continue;
    const byLocal = cloudIdByLocal.get(r.db_name) ?? new Map<number, number>();
    byLocal.set(-r.local_id, r.termius_id);
    cloudIdByLocal.set(r.db_name, byLocal);
  }
  const resolve = (field: string, id: number) => {
    const store = id < 0 ? targetStore(field) : undefined;
    return (store && cloudIdByLocal.get(store)?.get(id)) ?? id;
  };
  return records.map((r) => ({
    ...r,
    foreign_keys: r.foreign_keys && Object.fromEntries(
      Object.entries(r.foreign_keys).map(([field, id]) => [field, resolve(field, id)]),
    ),
    foreign_key_arrays: r.foreign_key_arrays && Object.fromEntries(
      Object.entries(r.foreign_key_arrays).map(([field, ids]) => [field, ids.map((id) => resolve(field, id))]),
    ),
  }));
}

interface ConnectionBuildResult {
  connections: ConnectionExport[];
  connectionEidByHostId: Map<number, string>;
}

function indexRecords(records: TermiusRecord[]): Indexed {
  const out: Indexed = {
    hosts: new Map(),
    sshConfigs: new Map(),
    sshConfigSettings: new Map(),
    groups: new Map(),
    sshIdentities: new Map(),
    identitySettings: new Map(),
    sshKeys: new Map(),
    sshKeyAuth: new Map(),
    sshConfigIdentities: [],
    hostChains: [],
    pfRules: [],
    snippets: [],
    snippetPackages: [],
    hostSnippets: [],
    tags: new Map(),
    tagHosts: [],
  };
  for (const r of records) {
    if (!isImportedStore(r.db_name)) continue;
    switch (r.db_name) {
      case "hosts":
        out.hosts.set(r.termius_id, r);
        break;
      case "ssh_configs":
        out.sshConfigs.set(r.termius_id, r);
        break;
      case "settings": {
        // A synced settings row shares its ssh_config's id. A never-synced one counts local
        // ids in its own store, so only a reference can tie it to its ssh_config.
        const sshConfigId = r.foreign_keys?.ssh_config ?? (r.termius_id > 0 ? r.termius_id : undefined);
        if (sshConfigId !== undefined) out.sshConfigSettings.set(sshConfigId, r);
        break;
      }
      case "groups":
        out.groups.set(r.termius_id, r);
        break;
      case "ssh_identities":
        out.sshIdentities.set(r.termius_id, r);
        break;
      case "ssh_config_identities":
        out.sshConfigIdentities.push(r);
        break;
      case "keys":
        out.sshKeys.set(r.termius_id, r);
        break;
      case "host_chains":
        out.hostChains.push(r);
        break;
      case "pf_rules":
        out.pfRules.push(r);
        break;
      case "snippets":
        out.snippets.push(r);
        break;
      case "snippets_packages":
        out.snippetPackages.push(r);
        break;
      case "host_snippets":
        out.hostSnippets.push(r);
        break;
      case "tags":
        out.tags.set(r.termius_id, r);
        break;
      case "tag_hosts":
        out.tagHosts.push(r);
        break;
      default: {
        const unhandled: never = r.db_name;
        void unhandled;
      }
    }
  }
  return out;
}

// ─── Bundle builder ───────────────────────────────────────────────────────────

function parseSnapshot(text: string): TermiusSnapshot {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new Error(i18n.t("common.error.termiusDumpInvalidJson"));
  }
  if (Array.isArray(raw)) {
    throw new Error(i18n.t("common.error.legacyTermiusUnsupported"));
  }
  const snapshot = raw as Partial<TermiusSnapshot>;
  if (snapshot?.version !== 2 || !Array.isArray(snapshot.records)) {
    throw new Error(i18n.t("common.error.termiusExtractionFormat"));
  }
  return snapshot as TermiusSnapshot;
}

function buildKeys(idx: Indexed): KeyBuildResult {
  const keys: KeyExport[] = [];
  const keyEidByTermiusId = new Map<number, string>();
  for (const k of idx.sshKeys.values()) {
    const label = str(k.decrypted.label);
    const privateKey = str(k.decrypted.private_key);
    if (!privateKey) continue; // key with no private material — skip
    const eid = `tk${keys.length}`;
    keyEidByTermiusId.set(k.termius_id, eid);
    keys.push({
      _eid: eid,
      name: label,
      private_key: privateKey,
      public_key: str(k.decrypted.public_key),
      passphrase: str(k.decrypted.passphrase),
      tags: [],
    });
  }

  return { keys, keyEidByTermiusId };
}

/** One Voltius folder per record: groups become host folders, snippet packages snippet folders. */
function foldersFrom(
  records: TermiusRecord[],
  { prefix, objectType, fallback, parentField }: { prefix: string; objectType: string; fallback: string; parentField?: string },
): FolderBuildResult {
  const folderEidById = new Map(records.map((r, i) => [r.termius_id, `${prefix}${i}`]));
  const folders = records.map((r, i) => {
    const parentId = parentField ? r.foreign_keys?.[parentField] : undefined;
    return {
      _eid: `${prefix}${i}`,
      name: str(r.decrypted.label) ?? `${fallback} ${shownId(r)}`,
      object_type: objectType,
      parent_folder_eid: parentId != null ? folderEidById.get(parentId) : undefined,
    };
  });
  return { folders, folderEidById };
}

function buildIdentities(idx: Indexed, keyEidByTermiusId: Map<number, string>): IdentityBuildResult {
  // For each host (via ssh_config.id), find the bound ssh_identity, then walk
  // identity → ssh_key (when is_visible:false) or use the identity directly
  // (when is_visible:true).
  const identityBySshConfigId = new Map<number, TermiusRecord>();
  for (const rel of idx.sshConfigIdentities) {
    const sshConfigId = rel.foreign_keys?.ssh_config;
    const identityId = rel.foreign_keys?.identity;
    if (sshConfigId == null || identityId == null) continue;
    const identity = idx.sshIdentities.get(identityId);
    if (identity) identityBySshConfigId.set(sshConfigId, identity);
  }

  // Only visible identities become Voltius Identity rows.
  const identities: IdentityExport[] = [];
  const identityEidByRecord = new Map<string, string>();
  const pushIdentity = (source: TermiusRecord, identity: Omit<IdentityExport, "_eid" | "tags"> & { tags?: string[] }) => {
    if (identityEidByRecord.has(recordKey(source))) return;
    const eid = `ti${identities.length}`;
    identityEidByRecord.set(recordKey(source), eid);
    identities.push({
      _eid: eid,
      tags: [],
      ...identity,
    });
  };

  for (const auth of idx.sshKeys.values()) {
    if (!bool(auth.decrypted.is_visible)) continue;
    const username = str(auth.decrypted.username) ?? "";
    const password = str(auth.decrypted.password);
    if (!username || !password) continue;
    pushIdentity(auth, {
      name: str(auth.decrypted.label) ?? username,
      username,
      password,
    });
  }

  for (const identity of idx.sshIdentities.values()) {
    if (!bool(identity.decrypted.is_visible)) continue; // invisible identities are inlined into connections
    const linkedAuth = identity.foreign_keys?.ssh_key != null ? idx.sshKeys.get(identity.foreign_keys.ssh_key) : undefined;
    const username = str(identity.decrypted.username) ?? str(linkedAuth?.decrypted.username) ?? "";
    if (!username) continue;
    const keyId = linkedAuth && str(linkedAuth.decrypted.private_key) ? linkedAuth.termius_id : undefined;
    pushIdentity(identity, {
      name: str(identity.decrypted.label) ?? username,
      username,
      password: str(identity.decrypted.password) ?? str(linkedAuth?.decrypted.password),
      _key_eid: keyId != null ? keyEidByTermiusId.get(keyId) : undefined,
    });
  }

  return { identities, identityBySshConfigId, identityEidByRecord };
}

function buildChainBySshConfigId(idx: Indexed): Map<number, number[]> {
  // Map ssh_config_id -> list of host_ids (in jump order, host[0] is the
  // first jump, the host whose ssh_config matched is the final target).
  const chainBySshConfigId = new Map<number, number[]>();
  for (const chain of idx.hostChains) {
    const sshConfigId = chain.foreign_keys?.ssh_config ?? num(chain.decrypted.ssh_config);
    // 0 is a placeholder; a negative id is a host Termius has not synced yet.
    const hops = (chain.foreign_key_arrays?.hosts_chain ?? []).filter(id => id !== 0);
    if (sshConfigId != null && hops.length > 0) {
      chainBySshConfigId.set(sshConfigId, hops);
    }
  }

  return chainBySshConfigId;
}

function buildConnections(idx: Indexed, input: ConnectionBuildInput): ConnectionBuildResult {
  const connections: ConnectionExport[] = [];
  const connectionEidByHostId = new Map<number, string>();
  const chainBySshConfigId = buildChainBySshConfigId(idx);

  for (const host of idx.hosts.values()) {
    if (host.status && host.status.toLowerCase() === "deleted") continue;
    connectionEidByHostId.set(host.termius_id, `tc${connectionEidByHostId.size}`);
  }

  for (const host of idx.hosts.values()) {
    if (host.status && host.status.toLowerCase() === "deleted") continue;
    const sshConfigId = host.foreign_keys?.ssh_config;
    const sshConfig = sshConfigId != null ? idx.sshConfigs.get(sshConfigId) : undefined;
    // Settings live in the `settings` collection (id-matched to ssh_config).
    const settings = sshConfigId != null ? idx.sshConfigSettings.get(sshConfigId) : undefined;
    const settingsBody = settings?.decrypted ?? sshConfig?.decrypted ?? {};

    const address = str(host.decrypted.address) ?? "";
    const label = str(host.decrypted.label) ?? address;
    const port = num(settingsBody.port) ?? 22;
    const envVars = parseEnvVars(str(settingsBody.env_variables));
    const agentForwarding = bool(settingsBody.agent_forwarding);
    const charset = str(settingsBody.charset);
    const startupCommand = str(settingsBody.startup_command);
    const distro = str(host.decrypted.os_name);

    // Resolve credentials via ssh_config_identities.
    let authType: "key" | "password" = "password";
    let username = "";
    let password: string | undefined;
    let privateKey: string | undefined;
    let identityEid: string | undefined;
    let keyEid: string | undefined;

    if (sshConfigId != null) {
      const identity = input.identityBySshConfigId.get(sshConfigId);
      if (identity) {
        const idBody = identity.decrypted;
        const keyTermiusId = identity.foreign_keys?.ssh_key;
        const linkedKey = keyTermiusId != null ? idx.sshKeys.get(keyTermiusId) : undefined;
        const idUsername = str(idBody.username) ?? str(linkedKey?.decrypted.username) ?? "";
        const idPassword = str(idBody.password) ?? str(linkedKey?.decrypted.password);
        const isVisible = bool(idBody.is_visible) === true;

        username = idUsername;
        if (linkedKey && str(linkedKey.decrypted.private_key)) {
          authType = "key";
          privateKey = str(linkedKey.decrypted.private_key);
          keyEid = input.keyEidByTermiusId.get(linkedKey.termius_id);
        } else if (idPassword) {
          authType = "password";
          password = idPassword;
        }
        if (isVisible) {
          identityEid = input.identityEidByRecord.get(recordKey(identity));
        }
      }
    }

    // Build jump hosts. Chain is stored on the TARGET ssh_config; the
    // hosts_chain array lists intermediate hosts in order.
    const hops = sshConfigId != null ? chainBySshConfigId.get(sshConfigId) ?? [] : [];
    const jumpHosts: JumpHostExport[] | undefined = hops.length > 0
      ? hops.map(hopHostId => {
          const hopHost = idx.hosts.get(hopHostId);
          const hopSshConfigId = hopHost?.foreign_keys?.ssh_config;
          const hopSettings = hopSshConfigId != null ? idx.sshConfigSettings.get(hopSshConfigId) : undefined;
          const hopIdentity = hopSshConfigId != null ? input.identityBySshConfigId.get(hopSshConfigId) : undefined;
          return {
            id: crypto.randomUUID(),
            host: str(hopHost?.decrypted.address) ?? "",
            port: num(hopSettings?.decrypted.port ?? hopHost?.decrypted.port) ?? 22,
            username: str(hopIdentity?.decrypted.username) ?? "",
            _connection_eid: connectionEidByHostId.get(hopHostId),
            _identity_eid: hopIdentity && bool(hopIdentity.decrypted.is_visible)
              ? input.identityEidByRecord.get(recordKey(hopIdentity))
              : undefined,
          };
        })
      : undefined;

    // Folder via group FK on host.
    const groupId = host.foreign_keys?.group;
    const folderEid = groupId != null ? input.folderEidByGroupId.get(groupId) : undefined;

    const eid = connectionEidByHostId.get(host.termius_id) ?? `tc${connections.length}`;
    connections.push({
      _eid: eid,
      name: label,
      host: address,
      port,
      username,
      auth_type: authType,
      password,
      private_key: privateKey,
      _key_eid: keyEid,
      _identity_eid: identityEid,
      _folder_eid: folderEid,
      tags: [],
      connection_type: "ssh",
      ...(envVars.length && { env_vars: envVars }),
      ...(distro && { distro }),
      ...(charset && { terminal_encoding: charset }),
      ...(startupCommand && { pre_command: startupCommand }),
      ...(agentForwarding != null && { agent_forwarding: agentForwarding }),
      ...(jumpHosts && { jump_hosts: jumpHosts }),
    });
  }

  return { connections, connectionEidByHostId };
}

function packageOf(s: TermiusRecord): number | undefined {
  return Object.entries(s.foreign_keys ?? {}).find(([field]) => targetStore(field) === "snippets_packages")?.[1];
}

function buildSnippets(idx: Indexed, folderEidByPackageId: Map<number, string>): SnippetExport[] {
  return idx.snippets.map((s, i) => {
    const packageId = packageOf(s);
    const folderEid = packageId === undefined ? undefined : folderEidByPackageId.get(packageId);
    return {
      _eid: `ts${i}`,
      name: str(s.decrypted.label) ?? `Snippet ${shownId(s)}`,
      content: str(s.decrypted.script) ?? "",
      tags: [],
      favorite: false,
      only_for_connection_tags: [],
      only_for_distros: [],
      ...(folderEid && { _folder_eid: folderEid }),
    };
  });
}

const CONNECTIONS_LABEL = "importExport.import.groupConnections";
const FOLDERS_LABEL = "hosts.page.folders";
const IDENTITIES_LABEL = "importExport.import.groupIdentities";

// Stores missing here (tags, tag_hosts, host_snippets) are indexed but never imported.
const UNREADABLE_LABEL: Partial<Record<ImportedStore, string>> = {
  hosts: CONNECTIONS_LABEL,
  ssh_configs: CONNECTIONS_LABEL,
  settings: CONNECTIONS_LABEL,
  host_chains: CONNECTIONS_LABEL,
  groups: FOLDERS_LABEL,
  snippets_packages: FOLDERS_LABEL,
  ssh_identities: IDENTITIES_LABEL,
  ssh_config_identities: IDENTITIES_LABEL,
  keys: "importExport.import.groupKeys",
  pf_rules: "importExport.import.groupPortForwarding",
  snippets: "common.entity.snippets",
};

function unreadableNotices(snapshot: TermiusSnapshot): ImportNotice[] {
  const countByLabel = new Map<string, number>();
  for (const [store, count] of Object.entries(snapshot.unreadable ?? {})) {
    const label = isImportedStore(store) ? UNREADABLE_LABEL[store] : undefined;
    if (label && count > 0) countByLabel.set(label, (countByLabel.get(label) ?? 0) + count);
  }
  return [...countByLabel].map(([label, count]) => ({ kind: "unreadable", text: `${i18n.t(label)} (${count})` }));
}

function buildPortForwardingRules(
  idx: Indexed,
  connectionEidByHostId: Map<number, string>,
): PortForwardingRuleExport[] {
  return idx.pfRules.map((rule, i) => {
    const pfType = str(rule.decrypted.pf_type) ?? "Local Rule";
    const hostId = rule.foreign_keys?.host;
    const connEid = hostId != null ? connectionEidByHostId.get(hostId) : undefined;
    return {
      _eid: `tp${i}`,
      name: str(rule.decrypted.label) ?? `${pfType} :${num(rule.decrypted.local_port) ?? 0}`,
      local_port: num(rule.decrypted.local_port) ?? 0,
      remote_port: num(rule.decrypted.remote_port) ?? num(rule.decrypted.local_port) ?? 0,
      remote_host: str(rule.decrypted.hostname) ?? "",
      tunnel_type: tunnelTypeOf(pfType),
      bind_host: str(rule.decrypted.bound_address) ?? "127.0.0.1",
      target_host: str(rule.decrypted.hostname) ?? "",
      _connection_eids: connEid ? [connEid] : [],
    };
  });
}

export function bundleFromTermius(text: string): ExportBundle {
  const snapshot = parseSnapshot(text);
  const idx = indexRecords(withSyncedTargets(snapshot.records));
  const { keys: keysOut, keyEidByTermiusId } = buildKeys(idx);
  const { folders: foldersOut, folderEidById: folderEidByGroupId } = foldersFrom([...idx.groups.values()], {
    prefix: "tf", objectType: "connection", fallback: "Group", parentField: "parent_group",
  });
  const {
    identities: identitiesOut,
    identityBySshConfigId,
    identityEidByRecord,
  } = buildIdentities(idx, keyEidByTermiusId);
  const { connections: connectionsOut, connectionEidByHostId } = buildConnections(idx, {
    keyEidByTermiusId,
    folderEidByGroupId,
    identityBySshConfigId,
    identityEidByRecord,
  });
  const { folders: snippetFolders, folderEidById: folderEidByPackageId } = foldersFrom(idx.snippetPackages, {
    prefix: "tsp", objectType: "snippet", fallback: "Package",
  });
  const snippetsOut = buildSnippets(idx, folderEidByPackageId);
  const notices = unreadableNotices(snapshot);
  const pfOut = buildPortForwardingRules(idx, connectionEidByHostId);

  return {
    version: 1,
    exported_at: new Date().toISOString(),
    folders: [...foldersOut, ...snippetFolders],
    connections: connectionsOut,
    identities: identitiesOut,
    keys: keysOut,
    snippets: snippetsOut,
    portForwardingRules: pfOut,
    ...(notices.length && { notices }),
  };
}

/** One-step extraction: decrypt the local Termius DB and return an ExportBundle. */
export async function extractTermiusBundle(): Promise<ExportBundle> {
  const snapshot = await invoke<TermiusSnapshot>("termius_extract");
  return bundleFromTermius(JSON.stringify(snapshot));
}
