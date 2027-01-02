import { sessionWindowScope } from "@/stores/terminalWindowStore";
import { inEveryWindow, runInWindow, type WindowScope } from "@/stores/workspaceWindowScope";
import { invoke } from "@/lib/invoke";
import { openUrl } from "@tauri-apps/plugin-opener";
import { closePfTunnel, getPfState, openPfTunnel } from "@/services/portForwardingTunnels";
import { whenLoginSyncSettled } from "@/services/loginSyncGate";
import { resolvePort } from "@/plugins/domains/ports";
import { runSnippetSequence, previewSnippetSequence } from "@/services/snippetSequence";
import type { RunTarget } from "@/services/sftpTarget";
import { readSyncProviderInputs, type LoadedPluginSource } from "@/services/syncProviderInputs";
import { buildSyncProviders, toSyncProviderSummary } from "@/services/syncProviders";
import { writeClipboard } from "@/utils/clipboard";
import { createTextDecoder, encodeTerminalInput } from "@/utils/terminalEncoding";
import { log as appLog } from "@/lib/logger";
import i18n from "@/i18n";
import { describeError } from "@/services/backendErrors";
import { useConnectionStore, connectionToFormData, findAnyConnection } from "@/stores/connectionStore";
import { useIdentityStore } from "@/stores/identityStore";
import { useKeyStore } from "@/stores/keyStore";
import { localSendInput } from "@/services/local";
import { openLocalCommandTab as openLocalCommandTabApi } from "@/services/localCommandTab";
import { toPluginSession, pluginConnectionView } from "./projection";
import { applyConnectionSettings, misfit, PLUGIN_CONNECTION_TYPES, settingPermissions, TYPE_DEFAULTS } from "./connectionSettings";
import { onSessionOutput, sendSessionInput } from "@/services/sessionInput";
import { readTerminalSnapshot, readTerminalSelection, getAppCursorMode } from "@/hooks/useTerminal";
import { usePluginStore } from "@/stores/pluginStore";
import { useUIStore, type NavItem } from "@/stores/uiStore";
import { useMobileNavStore } from "@/stores/mobileNavStore";
import type { MobileScreen as MobileNavScreen } from "@/stores/mobileNavCore";
import { useUIContributionStore } from "@/stores/uiContributionStore";
import { usePluginStateStore } from "@/stores/pluginStateStore";
import { useNotificationStore } from "@/stores/notificationStore";
import type { NotificationSource } from "@/stores/notificationStore";
import { catalogIcon } from "@/plugins/catalogIcon";
import { useSessionStore, mainSessionStore, addSession, localSessionDraft, revealMobileSession, settleLocalSpawn, spawnLocalSession } from "@/stores/sessionStore";
import { useTeamStore } from "@/stores/teamStore";
import { useSnippetStore } from "@/stores/snippetStore";
import { useFolderStore } from "@/stores/folderStore";
import { useSnippetFolderStore } from "@/stores/snippetFolderStore";
import { useVaultStore } from "@/stores/vaultStore";
import { vaultOptionsFrom } from "@/hooks/useVaultOptions";
import { usePortForwardingStore } from "@/stores/portForwardingStore";
import { useSyncedPluginStore } from "@/stores/syncedPluginStore";
import { useTransferQueueStore } from "@/stores/transferQueueStore";
import { useHostPingStore } from "@/stores/hostPingStore";
import { getSyncState, onSyncStateChange, getExcludedObjectIds, getPluginSkippedSyncFiles, writeFilteredSettings, openRemoteBlob, forEachRemoteBlob, mergeRemotesInto, updateLocalState, blobDeviceId, notifyRemotePayloadMerged, reconcilePluginsAfterMerge, type BlobPayload } from "@/services/sync";
import { useThemeStore } from "@/stores/themeStore";
import { useSyncPrefsStore } from "@/stores/syncPrefsStore";
import { useShortcutStore, matchShortcutAlias, parseShortcutAlias, pluginShortcutAlias } from "@/stores/shortcutStore";
import type {
  UISlot,
  ContributedAction,
  UIStatusBarContributionFactory,
  UIStatusBarSlot,
} from "@/plugins/api";
import * as connectionService from "@/services/connections";
import { assertLoginsStayPut } from "@/services/identityGuard";
import * as keyService from "@/services/keys";
import * as identityService from "@/services/identities";
import { addKeyToHost } from "@/services/keyExport";
import { isValidSshPublicKey } from "@/services/sshPublicKey";
import type { Connection, ConnectionFormData, TerminalTransport } from "@/types";
import { storePluginSecret, getPluginSecret, deletePluginSecret, storeSecret, deleteLocalSecret, getSecret } from "@/services/vault";
import { knockSequenceKey } from "@/services/teamVaultSecretKeys";
import { isCertificateText } from "@/services/credentialLogic";
import { reportUploadFailure } from "@/services/secretRouting";
import { appFetch } from "@/services/http";
import { sseFetch } from "@/services/sseFetch";
import { dockerExecLabel, kubernetesExecLabel } from "@/services/containerExec";
import { openKubernetesExec } from "@/services/execSession";
import { kubectlShellLine } from "@/utils/kubernetesNames";
import { PLUGIN_AUDIT_ACTIONS } from "@/services/auditContext";
import { auditContextForVaultId } from "@/services/auditContextResolver";
import { reportPluginAuditEvent } from "@/services/auditReporter";
import { fetchLocalAuditLogs } from "@/services/localAuditService";
import { fetchAuditLogs } from "@/services/auditService";
import { registerContributions, clearContributions } from "@/mcp/contributions";
import { getSetting, listSettings, setSetting, settingConsequence } from "./domains/settings";
import { subscription as subscriptionRead } from "./domains/account";
import {
  listPlugins, installPlugin, uninstallPlugin, setPluginEnabled, updatePlugin,
  readPluginConfig, writePluginConfig, listSources, searchCatalog, addSource, removeSource,
  type PluginView, type SourceView,
} from "./domains/plugins";
import { exportObjects, importObjects } from "./domains/importexport";
import { sshConfigSyncNow } from "@/services/sshConfig/sync";
import { ownedFieldsChanged } from "@/services/sshConfig/hostFields";
import { managedOwnedOf } from "@/stores/sshConfigStore";
import type { MarketplacePlugin } from "@/stores/marketplaceStore";
import type { DomainResult } from "./domains/result";
import type { AuditLog } from "@/services/auditService";
import type {
  PluginAPI,
  PluginManifest,
  PluginRegisterFn,
  PluginConnection,
  PluginConnectionInput,
  PluginFolderKind,
  PluginNewConnection,
  PluginObjectPlacement,
  PluginKey,
  PluginIdentity,
  PluginSession,
  PluginConfigField,
  StreamKind,
  PluginMobileNavEntry,
  GlobalPanelHandle,
  PluginAuditRow,
  PluginSnippetInput,
  LocalCommandTabSpec,
} from "./api";
import { createStreamsAPI } from "./domains/streams";
import { createMetricsAPI } from "./domains/metrics";
import { createProcessesAPI } from "./domains/processes";
import { createCryptoAPI } from "./domains/crypto";
import { createI18nAPI } from "./domains/i18n";
import { createProxmoxAPI } from "./domains/proxmox";
import { createSftpAPI } from "./domains/sftp";
import { createHostAPI, type HostSessionTarget } from "./domains/host";
import { createDockerAPI } from "./domains/docker";
import { createVaultsAPI } from "./domains/vaults";
import { isTeamVaultId, hydrateVaultObjectStores, storeObjectPorts, vaultPorts } from "@/services/vaultObjectStores";
import { createFoldersAPI, placeNew, type FolderPorts } from "./domains/folders";
import { createObjectsAPI, type ObjectPorts } from "./domains/objects";
import { createSnippetsAPI, type SnippetPorts } from "./domains/snippets";
import { IDENTITY, KEY } from "./objectTables";
import { createPortForwardsAPI, type PortForwardPorts } from "./domains/portForwarding";
import { createKnownHostsAPI, type KnownHostPorts } from "./domains/knownHosts";
import { createDatabasesAPI, type DatabasePorts } from "./domains/databases";
import { dbDatabases, dbSchema, dbSplit } from "@/services/database";
import { listKnownHosts, deleteKnownHost, trustKnownHost } from "@/services/knownHosts";
import { createHistoryAPI, type HistoryPorts } from "./domains/history";
import { useCommandHistoryStore } from "@/stores/commandHistoryStore";
import { useDatabaseWorkbenchStore } from "@/stores/databaseWorkbenchStore";
import { withoutSavedQueries } from "@/lib/database/savedQueries";
import {
  detach as detachPaneOf,
  focus as focusPaneOf,
  listTabs,
  moveToPane,
  renamePane,
  renameTab,
  splitWith,
  type PanePorts,
} from "./domains/panes";
import {
  keyStatus,
  inviteMember,
  listMembers,
  listTeams,
  removeMember,
  setMemberRole,
  type TeamPorts,
} from "./domains/team";
import {
  handoffControl,
  listSharedSessions,
  shareRefusalReason,
  shareSession,
  unshareSession,
  type SharingPorts,
} from "./domains/sharing";
import { broadcastActiveForSession, useLayoutStore } from "@/stores/layoutStore";
import { hasInputControl } from "@/services/broadcast";
import { useTeamSessionStore } from "@/stores/teamSessionStore";
import { useTeamVaultStateStore } from "@/stores/teamVaultStateStore";
import { highestOwnerTier, membersOfTeams } from "@/services/teamSharing";
import { getPlatform, isMobileShell } from "@/utils/platform";
import { type Permission } from "@/services/permissions";
import { canFromStores } from "@/services/permissionsFromStores";
import { getMyUserId, getVaultKeyHolders } from "@/services/teamService";
import { fetchTeamData } from "@/services/teamVaultSync";
import { injectPluginStyle, removePluginStyle } from "./importPluginModule";
import { assertValidPluginId, isValidPluginId } from "./pluginId";
import { isRetiredPlugin } from "./retired";
import { base64ToBytes, bytesToBase64, hexToBytes } from "@/utils/base64";
import { base64ToByteArray } from "@/services/teamVaultSyncCore";
import { closeSessionTabs } from "@/services/closeSession";
import { addQuitHook } from "@/services/appQuit";
import { primaryModifierLabel, primaryOnly } from "@/utils/primaryModifier";
import { hostAndPort, isShellHost } from "@/utils/connectionType";

function pluginSource(manifest: PluginManifest): NotificationSource {
  return { kind: "plugin", id: manifest.id, name: manifest.name.slice(0, 20), icon: catalogIcon(manifest.icon, "lucide:puzzle") };
}

const STREAM_PERM: Record<StreamKind, string> = {
  metrics: "metrics:read",
  processes: "processes:read",
  "docker-logs": "docker:read",
  "docker-stack-logs": "docker:read",
};

// ─── Inter-plugin exposed APIs ────────────────────────────────────────────

const _exposedApis = new Map<string, unknown>();

// Unloading a plugin closes the file handles it opened and stops the commands it started.
const _resourceDisposers = new Map<string, () => void>();

// ─── Per-plugin settings-change listeners ─────────────────────────────────

const _settingsListeners = new Map<string, Set<(key: string, value: unknown) => void>>();

// ─── Lifecycle (module-level, shared across all plugins) ──────────────────

interface SessionSnapshot {
  status: string;
  connectionId: string;
  connectionName: string;
  type: string;
  localShell?: string;
}

function requireFit(type: Connection["connection_type"], input: Partial<PluginConnectionInput>) {
  const reason = misfit(type, input);
  if (reason) throw new Error(reason);
}

function connectionInputToFormData(data: PluginConnectionInput): ConnectionFormData {
  const type = data.connection_type ?? "ssh";
  if (!PLUGIN_CONNECTION_TYPES.includes(type)) throw new Error(`A plugin cannot create ${type} hosts`);
  if (type === "database" && !data.database) throw new Error("A database host needs its database settings");
  requireFit(type, data);
  const database = type === "database" ? data.database : undefined;
  return applyConnectionSettings({
    ...TYPE_DEFAULTS[type],
    name: data.name,
    host: data.host,
    port: data.port,
    username: data.username,
    auth_type: data.auth_type,
    tags: data.tags ?? [],
    identity_id: data.identity_id,
    jump_hosts: data.jump_hosts,
    ...(type !== "ssh" ? { connection_type: type } : {}),
    ...(database ? { database } : {}),
  }, data.settings);
}

/** In-memory team connections, keyed off the teams the user is actually in so a
 * stale cache for a team they left cannot resurface. Mirrors `useAllConnections`. */
function teamConnectionList() {
  const { teamConnections } = useConnectionStore.getState();
  return useTeamStore.getState().teams.flatMap((t) => teamConnections[t.id] ?? []);
}

/**
 * Personal + team connections, the single list every plugin-facing read
 * resolves against.
 *
 * The tool surface's connection guard and `deriveScope` both resolve ids
 * through `connections.list()`, so a team connection missing here is not a
 * display bug: the guard rejects its id and no grant can be minted for it,
 * which made team hosts unaddressable (#77). `team` is the authoritative flag —
 * a *personal* connection can also carry a `vault_id` (a local, non-team
 * vault), so the presence of one says nothing about ownership.
 */
async function listAllConnections(): Promise<PluginConnection[]> {
  const merged = new Map<string, PluginConnection>();
  for (const c of await connectionService.listConnections()) {
    merged.set(c.id, pluginConnectionView(c));
  }
  for (const c of teamConnectionList()) {
    merged.set(c.id, { ...pluginConnectionView(c), team: true });
  }
  return [...merged.values()];
}

/** A host that knocks without a saved sequence refuses every connection. */
async function requireKnockSequence(settings: PluginConnectionInput["settings"], connectionId?: string) {
  if (!settings?.port_knock?.enabled) return;
  if (connectionId) {
    const saved = await getSecret(knockSequenceKey(connectionId)).catch((e) => {
      throw new Error(`The host's knock sequence could not be read, so port knocking was not turned on: ${describeError(e, i18n.t)}`);
    });
    if (saved) return;
  }
  throw new Error("Port knocking needs a knock sequence, which can only be set in the host's settings in Voltius");
}

function requireCertificateText(certificate?: string | null) {
  if (certificate && !isCertificateText(certificate)) throw new Error("certificate is not an OpenSSH certificate");
}

async function saveNewConnections(inputs: PluginNewConnection[]): Promise<PluginConnection[]> {
  const places = await placeNew(folderPorts, "connection", inputs);
  const rows = inputs.map((input, i) => ({ ...connectionInputToFormData(input), ...places[i] }));
  for (const { settings } of inputs) await requireKnockSequence(settings);
  for (const row of rows) await assertLoginsStayPut(undefined, row);
  const saved: PluginConnection[] = [];
  for (const row of rows) saved.push(pluginConnectionView(await connectionService.saveConnection(row)));
  await useConnectionStore.getState().loadConnections();
  return saved;
}

/** Team connections are owned by a team vault, not the personal store that
 * `connectionService` writes to. Sending one through that path would write to a
 * record the server never sees, so plugin writes fail loudly instead. */
function refuseTeamWrite(connectionId: string, verb: string) {
  if (teamConnectionList().some((c) => c.id === connectionId)) {
    throw new Error(`Connection ${connectionId} belongs to a team vault and cannot be ${verb} by a plugin`);
  }
}

/** Full personal-or-team Connection record for a read-only remote op (unlike
 *  listAllConnections, keeps key_id/identity_id so credentials can resolve). */
async function resolveConnectionRecord(connectionId: string): Promise<Connection | undefined> {
  const personal = await connectionService.listConnections();
  return personal.find((c) => c.id === connectionId) ?? teamConnectionList().find((c) => c.id === connectionId);
}

const _onConnectionEstablished = new Set<(conn: PluginConnection) => void>();
const _onConnectionClosed = new Set<(conn: PluginConnection) => void>();
const _onSessionActivated = new Set<(session: PluginSession) => void>();
// sessions namespace listeners (separate from lifecycle so sessions:read permission can gate them)
const _onSessionConnected = new Set<(session: PluginSession) => void>();
const _onSessionDisconnected = new Set<(session: PluginSession) => void>();
const _onSessionTabActivated = new Set<(session: PluginSession) => void>();

let _lifecycleUnsubscribe: (() => void) | null = null;

function safeCall<T>(cb: (arg: T) => unknown, arg: T) {
  try { cb(arg); } catch (e) { console.warn("[plugin-runtime] lifecycle callback error", e); }
}

function ensureLifecycleSetup() {
  if (_lifecycleUnsubscribe) return;

  let prevSessions = new Map<string, SessionSnapshot>();
  let prevActiveId: string | null = null;

  _lifecycleUnsubscribe = useSessionStore.subscribe((state) => {
    const { sessions, activeSessionId } = state;
    const currentMap = new Map<string, SessionSnapshot>(
      sessions.map((s) => [s.id, {
        status: s.status,
        connectionId: s.connectionId,
        connectionName: s.connectionName,
        type: s.type,
        localShell: s.localShell,
      }]),
    );

    for (const [sid, snap] of currentMap) {
      const prev = prevSessions.get(sid);
      if (snap.status === "connected" && prev?.status !== "connected") {
        const conn = findAnyConnection(snap.connectionId);
        if (conn) _onConnectionEstablished.forEach((cb) => safeCall(cb, pluginConnectionView(conn)));
        const session: PluginSession = { id: sid, ...snap };
        _onSessionConnected.forEach((cb) => safeCall(cb, session));
      }
    }

    for (const [sid, snap] of prevSessions) {
      if (snap.status !== "connected") continue;
      const curr = currentMap.get(sid);
      if (!curr || curr.status === "disconnected") {
        const conn = findAnyConnection(snap.connectionId);
        if (conn) _onConnectionClosed.forEach((cb) => safeCall(cb, pluginConnectionView(conn)));
        const session: PluginSession = { id: sid, ...snap };
        _onSessionDisconnected.forEach((cb) => safeCall(cb, session));
      }
    }

    if (activeSessionId !== prevActiveId && activeSessionId) {
      const snap = currentMap.get(activeSessionId);
      if (snap) {
        const session: PluginSession = { id: activeSessionId, ...snap };
        _onSessionActivated.forEach((cb) => safeCall(cb, session));
        _onSessionTabActivated.forEach((cb) => safeCall(cb, session));
      }
    }

    prevSessions = currentMap;
    prevActiveId = activeSessionId;
  });
}

// ─── Plugin keybinding registry ───────────────────────────────────────────

interface PluginKeybinding {
  pluginId: string;
  key: string;
  ctrl: boolean;
  shift: boolean;
  meta: boolean;
  execute: () => void;
}

const _pluginKeybindings = new Map<string, PluginKeybinding>(); // omni command id → binding

/**
 * pluginId → every contribution id that plugin has registered — the authorization
 * record for the id-taking unregister verbs, which otherwise take a bare id into a
 * single global namespace. A ledger rather than an id-prefix test because omni
 * commands are stored unprefixed, so `startsWith(pluginId + ":")` would reject a
 * plugin's own command.
 */
const _contributedIds = new Map<string, Set<string>>();

function trackContribution(pluginId: string, itemId: string): void {
  let ids = _contributedIds.get(pluginId);
  if (!ids) _contributedIds.set(pluginId, (ids = new Set()));
  ids.add(itemId);
}

/** Whether `itemId` was registered by `pluginId`. */
function ownsContribution(pluginId: string, itemId: string): boolean {
  return _contributedIds.get(pluginId)?.has(itemId) ?? false;
}

/**
 * Remove every keybinding a plugin has registered, keyed by pluginId rather than
 * relying on each command's individual disposer having run. Used by every teardown
 * path (register()-throw rollback, unloadPlugin, setPluginActive(false)) so a
 * keybinding can never outlive the plugin that registered it — including when
 * register() throws partway through and its aggregated cleanup was never produced.
 */
function clearPluginKeybindings(pluginId: string): void {
  for (const [commandId, kb] of _pluginKeybindings) {
    if (kb.pluginId === pluginId) _pluginKeybindings.delete(commandId);
  }
  useShortcutStore.getState().clearPluginShortcuts(pluginId);
}

let _keybindHandlerInstalled = false;

/**
 * Panel id → the docked width that panel last reserved. dockedPanelWidth is one
 * global slot, not per-panel, so a release only zeroes it while the current value
 * is still the one this panel put there.
 */
const _dockedPanelWidths = new Map<string, { pluginId: string; width: number }>();

function releaseDockedWidth(panelId: string): void {
  const reserved = _dockedPanelWidths.get(panelId);
  if (!reserved) return;
  _dockedPanelWidths.delete(panelId);
  const ui = useUIStore.getState();
  if (reserved.width !== 0 && ui.dockedPanelWidth === reserved.width) ui.setDockedPanelWidth(0);
}

/**
 * Release every docked width a plugin reserved. Keyed by pluginId rather than
 * relying on each panel handle's disposer having run: the plugin's own cleanup is
 * whatever register() returned, so an unloaded plugin would otherwise leave the
 * shell permanently reserving a blank gutter with no panel in it.
 */
function clearPluginDockedWidths(pluginId: string): void {
  for (const [panelId, reserved] of _dockedPanelWidths) {
    if (reserved.pluginId === pluginId) releaseDockedWidth(panelId);
  }
}

function parseKeybinding(raw: string): Omit<PluginKeybinding, "execute" | "pluginId"> | null {
  const parts = raw.toLowerCase().split("+");
  const key = parts[parts.length - 1];
  if (!key) return null;
  const displayKey = key.length === 1 ? key.toUpperCase() : key;
  return {
    key: displayKey,
    ctrl: parts.includes("ctrl"),
    shift: parts.includes("shift"),
    meta: parts.includes("meta"),
  };
}

function formatPluginKeybinding(kb: Omit<PluginKeybinding, "execute" | "pluginId">): string {
  const parts: string[] = [];
  if (kb.ctrl) parts.push(primaryModifierLabel(kb.key));
  if (kb.meta) parts.push("Meta");
  if (kb.shift) parts.push("Shift");
  parts.push(kb.key === " " ? "Space" : kb.key);
  return parts.join("+");
}

function runPluginKeybinding(e: KeyboardEvent, scope?: WindowScope) {
  // Before omni keybindings: these are the chords Settings → Shortcuts shows as bound.
  const shortcutState = useShortcutStore.getState();
  const shortcut = shortcutState.pluginShortcuts.find((s) => matchShortcutAlias(pluginShortcutAlias(shortcutState, s), e));
  if (shortcut) {
    e.preventDefault();
    e.stopPropagation();
    if (!e.repeat) runInWindow(scope, () => { void shortcut.execute(); });
    return;
  }
  const primary = primaryOnly(e);
  for (const kb of _pluginKeybindings.values()) {
    const modsMatch = kb.ctrl ? primary : kb.meta ? e.metaKey : !e.ctrlKey && !e.metaKey;
    if (
      modsMatch &&
      e.shiftKey === kb.shift &&
      (e.key === kb.key || e.key.toUpperCase() === kb.key)
    ) {
      e.preventDefault();
      e.stopPropagation();
      runInWindow(scope, kb.execute);
      return;
    }
  }
}

function ensureKeybindHandler() {
  if (_keybindHandlerInstalled) return;
  _keybindHandlerInstalled = true;
  inEveryWindow((doc, scope) => {
    const onKey = (e: KeyboardEvent) => runPluginKeybinding(e, scope);
    doc.addEventListener("keydown", onKey, true);
    return () => doc.removeEventListener("keydown", onKey, true);
  });
}

function registerKeybinding(pluginId: string, commandId: string, raw: string, execute: () => void): string | null {
  const parsed = parseKeybinding(raw);
  if (!parsed) return null;

  for (const [existingId, kb] of _pluginKeybindings) {
    if (kb.key === parsed.key && kb.ctrl === parsed.ctrl && kb.shift === parsed.shift) {
      console.warn(`[plugin-runtime] Keybinding "${raw}" already registered by "${existingId}", ignoring "${commandId}"`);
      return null;
    }
  }

  ensureKeybindHandler();
  _pluginKeybindings.set(commandId, { ...parsed, execute, pluginId });
  return formatPluginKeybinding(parsed);
}

// ─── Vault ports ──────────────────────────────────────────────────────────

/**
 * Both folder stores keep team folders in a separate map keyed by team id, so a
 * plain `folders` read would miss them and `list()` would claim a team vault has
 * none. Reads span both; the write verbs refuse a team vault anyway.
 */
const folderPorts: FolderPorts = {
  hydrate: async () => {
    await Promise.all([useFolderStore.getState().loadFolders(), useSnippetFolderStore.getState().loadFolders()]);
  },
  general: {
    list: () => {
      const s = useFolderStore.getState();
      return [...s.folders, ...Object.values(s.teamFolders).flat()];
    },
    save: (data) => useFolderStore.getState().saveFolder(data),
    update: (folderId, data) => useFolderStore.getState().updateFolder(folderId, data),
    remove: (folderId, cascade) => useFolderStore.getState().deleteFolder(folderId, { cascade }),
  },
  snippet: {
    list: () => {
      const s = useSnippetFolderStore.getState();
      return [...s.folders, ...Object.values(s.teamSnippetFolders).flat()];
    },
    save: (data) => useSnippetFolderStore.getState().saveFolder(data),
    update: (folderId, data) => useSnippetFolderStore.getState().updateFolder(folderId, data),
    remove: (folderId) => useSnippetFolderStore.getState().deleteFolder(folderId),
  },
  isTeamVault: isTeamVaultId,
  vaultExists: (vaultId) =>
    useVaultStore.getState().vaults.some((v) => v.id === vaultId) || isTeamVaultId(vaultId),
};

const placeIn = (kind: PluginFolderKind) => async (input: PluginObjectPlacement) =>
  (await placeNew(folderPorts, kind, [input]))[0];

// ─── Object ports ─────────────────────────────────────────────────────────

/**
 * `can` is synchronous, so the user id it resolves against is read once by
 * `hydrate` — which every objects verb runs before anything else — rather than
 * awaited inside the permission check. Empty means "not signed in", and
 * `resolveCan` is pessimistic about team vaults in that state.
 */
let _myUserId = "";

const objectPorts: ObjectPorts = {
  hydrate: async () => {
    await hydrateVaultObjectStores();
    _myUserId = (await getMyUserId().catch(() => null)) ?? "";
    // Team roles and members decide `can` for a team-vault source; unloaded, the
    // pessimistic branch refuses a move the user is actually allowed to make.
    const team = useTeamStore.getState();
    await team.loadTeams().catch(() => {});
    await Promise.all(
      useTeamStore.getState().teams.flatMap((t) => [
        team.loadMembers(t.id).catch(() => {}),
        team.loadRoles(t.id).catch(() => {}),
        // The team maps every object read spans are filled by fetchTeamData
        // alone, which the UI drives. Without this a session that never opened
        // a team vault reports its objects as "not found" — and, worse, cannot
        // see a team-vault key a personal host points at, so a cross-vault move
        // completes with no cascade and no dangling refusal.
        fetchTeamData(t.id, { background: true }).catch(() => {}),
      ]),
    );
  },
  can: (permission, vaultId, objectId) => canFromStores(_myUserId)(permission as Permission, vaultId, objectId),
  isTeamVault: isTeamVaultId,
  vaults: () => vaultOptionsFrom(useVaultStore.getState().vaults, useTeamStore.getState().teams),
  /**
   * Every vault the user has, not the page's current filter: there is no view
   * here, so nothing is off-screen. Only `rootVaultIds` reads this, to tell a
   * root paste that silently dropped an object from one that was a no-op.
   */
  accessibleVaultIds: () => [
    "personal",
    ...useVaultStore.getState().vaults.map((v) => v.id),
    ...useTeamStore.getState().teams.map((t) => t.id),
  ],
  ...storeObjectPorts,
};

// ─── Snippet and port-forwarding ports ────────────────────────────────────

/**
 * Reads span the team maps, same as the object ports above: a team-vault snippet
 * or rule the user can see in the app must not read as missing here. The write
 * verbs refuse a team vault anyway.
 */
const snippetPorts: SnippetPorts = {
  hydrate: () => useSnippetStore.getState().loadSnippets(),
  list: () => {
    const s = useSnippetStore.getState();
    return withoutSavedQueries([...s.snippets, ...Object.values(s.teamSnippets).flat()]);
  },
  create: (data) => useSnippetStore.getState().createSnippet(data),
  update: (id, data) => useSnippetStore.getState().updateSnippet(id, data),
  remove: (id) => useSnippetStore.getState().deleteSnippet(id),
  isTeamVault: isTeamVaultId,
  place: placeIn("snippet"),
  isShellHost: (id) => {
    const c = findAnyConnection(id);
    return !!c && isShellHost(c);
  },
  resolveTargets: (refs) => {
    const targets: RunTarget[] = [];
    const unknown: string[] = [];
    for (const ref of refs) {
      if (ref.session_id) {
        const s = useSessionStore.getState().sessions.find((x) => x.id === ref.session_id);
        if (s) targets.push({ kind: "session", sessionId: s.id, sessionType: s.type, label: s.connectionName });
        else unknown.push(ref.session_id);
      } else if (ref.connection_id) {
        const c = findAnyConnection(ref.connection_id);
        if (c) targets.push({ kind: "connection", connection: c });
        else unknown.push(ref.connection_id);
      }
    }
    return { targets, unknown };
  },
  run: (snippet, targets, onPrompt, variables) =>
    runSnippetSequence(snippet, targets, onPrompt, variables),
  preview: (snippet, targets, variables) => previewSnippetSequence(snippet, targets, variables),
};

const portForwardPorts: PortForwardPorts = {
  hydrate: () => usePortForwardingStore.getState().loadRules(),
  list: () => {
    const s = usePortForwardingStore.getState();
    return [...s.rules, ...Object.values(s.teamRules).flat()];
  },
  create: (data) => usePortForwardingStore.getState().createRule(data),
  update: (id, data) => usePortForwardingStore.getState().updateRule(id, data),
  remove: (id) => usePortForwardingStore.getState().deleteRule(id),
  isTeamVault: isTeamVaultId,
  place: placeIn("port_forwarding"),
  sessionExists: (sessionId) =>
    useSessionStore.getState().sessions.some((s) => s.id === sessionId),
  tunnels: async (sessionId) => (await getPfState(sessionId)).tunnels,
  open: (opts) => openPfTunnel(opts),
  close: (sessionId, tunnelId) => closePfTunnel(sessionId, tunnelId),
};

const knownHostPorts: KnownHostPorts = {
  list: () => listKnownHosts(),
  remove: (id) => deleteKnownHost(id),
  trust: (input) => trustKnownHost(input),
  isTeamVault: isTeamVaultId,
};

const databaseModule = () => import("@/stores/databaseStore");
const databaseStore = () => databaseModule().then((m) => m.useDatabaseStore.getState());

const databasePorts: DatabasePorts = {
  sessions: () => useSessionStore.getState().sessions,
  subscribe: (listener) => useSessionStore.subscribe(listener),
  connection: (id) => findAnyConnection(id),
  schema: (sessionId, database) => dbSchema(sessionId, database),
  databases: dbDatabases,
  split: dbSplit,
  run: async (sessionId, engine, sql, rowLimit, database) => (await databaseStore()).runAgent(sessionId, engine, sql, rowLimit, database),
  cancel: async (sessionId) => (await databaseStore()).cancelAgentRun(sessionId),
  draft: async (sessionId, engine, sql, mode, options) => (await databaseStore()).draft(sessionId, engine, sql, mode, options),
  stage: async (sessionId, changes, readOnly) => (await databaseStore()).stageRequested(sessionId, changes, readOnly),
  tabs: async (sessionId) => {
    const { tabSummaries, useDatabaseStore } = await databaseModule();
    return tabSummaries(useDatabaseStore.getState().sessions[sessionId]);
  },
  record: (entry) => useDatabaseWorkbenchStore.getState().record(entry),
  focus: (sessionId) => {
    if (isMobileShell()) revealMobileSession(sessionId);
    else focusPaneOf(panePorts, sessionId);
  },
};

const historyPorts: HistoryPorts = {
  list: () => useCommandHistoryStore.getState().entries,
};

// Mirrors the titlebar's own click handlers (TitleBar.tsx:130 and :162): a
// focused pane that leaves the SFTP panel open or the nav on Vaults is focused
// in the store and invisible on screen.
const panePorts: PanePorts = {
  splitTabs: () => useLayoutStore.getState().splitTabs,
  activeSplitTabId: () => useLayoutStore.getState().activeSplitTabId,
  splitTabActive: () => useLayoutStore.getState().splitTabActive,
  sessions: () => useSessionStore.getState().sessions.map(toPluginSession),
  activeSessionId: () => useSessionStore.getState().activeSessionId,
  activateSplitTab: (tabId) => useLayoutStore.getState().activateSplitTab(tabId),
  createSplitTab: (target, incoming, position) => useLayoutStore.getState().createSplitTab(target, incoming, position),
  splitPane: (paneId, sessionId, position) => useLayoutStore.getState().splitPane(paneId, sessionId, position),
  movePane: (source, target, position) => useLayoutStore.getState().movePane(source, target, position),
  detachPane: (paneId) => useLayoutStore.getState().detachPane(paneId),
  setActivePane: (paneId) => useLayoutStore.getState().setActivePane(paneId),
  setMaximized: (paneId) => useLayoutStore.getState().setMaximized(paneId),
  toggleBroadcast: () => useLayoutStore.getState().toggleBroadcast(),
  focusStandaloneTab: (sessionId) => {
    useUIStore.getState().setSftpPanelOpen(false);
    useLayoutStore.getState().setSplitTabActive(false);
    useSessionStore.getState().setActive(sessionId);
    useUIStore.getState().setActiveNav("terminal");
  },
  revealActiveTab: (sessionId) => {
    useUIStore.getState().setSftpPanelOpen(false);
    useSessionStore.getState().setActive(sessionId);
    useUIStore.getState().setActiveNav("terminal");
  },
  renameSession: (sessionId, title) => useSessionStore.getState().renameSession(sessionId, title),
  renameSplitTab: (tabId, name) => useLayoutStore.getState().renameSplitTab(tabId, name),
  isMobile: () => isMobileShell(),
};

const teamPorts: TeamPorts = {
  teams: () => useTeamStore.getState().teams,
  loadTeams: () => useTeamStore.getState().loadTeams(),
  members: (teamId) => useTeamStore.getState().membersByTeam[teamId] ?? [],
  loadMembers: (teamId) => useTeamStore.getState().loadMembers(teamId),
  pendingInvitations: (teamId) => useTeamStore.getState().pendingInvitationsByTeam[teamId] ?? [],
  loadPendingInvitations: (teamId) => useTeamStore.getState().loadPendingInvitations(teamId),
  roles: (teamId) => useTeamStore.getState().rolesByTeam[teamId] ?? [],
  loadRoles: (teamId) => useTeamStore.getState().loadRoles(teamId),
  vaultStatus: (teamId) => useTeamVaultStateStore.getState().statusByTeamId[teamId] ?? "idle",
  keyHolders: (teamId) => getVaultKeyHolders(teamId),
  myUserId: () => getMyUserId(),
  addMember: (teamId, email, role) => useTeamStore.getState().addMember(teamId, email, role),
  addMemberById: (teamId, userId, role) => useTeamStore.getState().addMemberById(teamId, userId, role),
  removeMember: (teamId, userId) => useTeamStore.getState().removeMember(teamId, userId),
  assignMemberRole: (t, u, r) => useTeamStore.getState().assignMemberRole(t, u, r),
  removeMemberRole: (t, u, r) => useTeamStore.getState().removeMemberRole(t, u, r),
};

const sharingPorts: SharingPorts = {
  activeSessions: () => useTeamSessionStore.getState().activeSessions,
  fetchActiveSessions: () => useTeamSessionStore.getState().fetchActiveSessions(),
  localSessions: () => Object.keys(useTeamSessionStore.getState().connections),
  state: (id) => useTeamSessionStore.getState().getState(id),
  startSharing: (id, vaultIds, roles, name, members, tier) =>
    useTeamSessionStore.getState().startSharing(id, vaultIds, roles, name, members, tier),
  stopSharing: (id) => useTeamSessionStore.getState().stopSharing(id),
  grantControl: (id, userId) => useTeamSessionStore.getState().grantControl(id, userId),
  broadcastActiveForSession,
  connectionName: (id) => useSessionStore.getState().sessions.find((s) => s.id === id)?.connectionName,
  teamMembers: (teamIds) => membersOfTeams(teamIds),
  ownerTier: (teamIds) => highestOwnerTier(teamIds),
  myUserId: () => getMyUserId(),
};

// ─── Store reload map ─────────────────────────────────────────────────────

const RELOADABLE_STORES: Record<string, () => Promise<void>> = {
  connections: () => useConnectionStore.getState().loadConnections(),
  identities: () => useIdentityStore.getState().loadIdentities(),
  keys: () => useKeyStore.getState().loadKeys(),
  snippets: () => useSnippetStore.getState().loadSnippets(),
  folders: () => useFolderStore.getState().loadFolders(),
  syncedPlugins: () => useSyncedPluginStore.getState().load(),
};

// ─── Settings schema validation ───────────────────────────────────────────

class PluginTypeError extends Error {
  constructor(key: string, expected: string, got: unknown) {
    super(`PluginTypeError: "${key}" expects ${expected}, got ${typeof got}`);
  }
}

function validateField(key: string, value: unknown, field: PluginConfigField) {
  switch (field.type) {
    case "string":
    case "select":
      if (typeof value !== "string") throw new PluginTypeError(key, "string", value);
      if (field.type === "select" && field.options && !field.options.includes(value as string)) {
        throw new Error(`PluginTypeError: "${key}" must be one of [${field.options.join(", ")}]`);
      }
      break;
    case "number":
      if (typeof value !== "number") throw new PluginTypeError(key, "number", value);
      break;
    case "boolean":
      if (typeof value !== "boolean") throw new PluginTypeError(key, "boolean", value);
      break;
  }
}

async function populateDefaults(pluginId: string, config: Record<string, PluginConfigField>) {
  for (const [key, field] of Object.entries(config)) {
    const existing = await storageGet(pluginId, key);
    if (existing === null) {
      await storageSet(pluginId, key, field.default);
    }
  }
}

// ─── Shared event bus ─────────────────────────────────────────────────────

const _eventHandlers = new Map<string, Set<(data: unknown) => void>>();

function busOn(event: string, handler: (data: unknown) => void): () => void {
  if (!_eventHandlers.has(event)) _eventHandlers.set(event, new Set());
  _eventHandlers.get(event)!.add(handler);
  return () => _eventHandlers.get(event)?.delete(handler);
}

function busEmit(pluginId: string, event: string, data?: unknown): void {
  const prefixed = `${pluginId}:${event}`;
  _eventHandlers.get(prefixed)?.forEach((h) => h(data));
  // also emit unprefixed for intra-plugin listeners
  _eventHandlers.get(event)?.forEach((h) => h(data));
}

// ─── Plugin storage (JSON in app data) ───────────────────────────────────

async function storageRead<T>(command: string, pluginId: string, key: string): Promise<T | null> {
  const raw = await invoke<string | null>(command, { pluginId, key });
  return raw ? (JSON.parse(raw) as T) : null;
}

const storageGetStrict = <T>(pluginId: string, key: string) => storageRead<T>("plugin_storage_read_strict", pluginId, key);

async function storageGet<T>(pluginId: string, key: string): Promise<T | null> {
  try {
    return await storageRead<T>("plugin_storage_get", pluginId, key);
  } catch {
    return null;
  }
}

async function storageSet<T>(pluginId: string, key: string, value: T): Promise<void> {
  await invoke("plugin_storage_set", { pluginId, key, value: JSON.stringify(value) });
}

async function storageDelete(pluginId: string, key: string): Promise<void> {
  await invoke("plugin_storage_delete", { pluginId, key });
}

async function openLocalShellLineTab(localShell: string | undefined, label: string, line: string): Promise<string> {
  const id = crypto.randomUUID();
  addSession(useSessionStore.setState, localSessionDraft(id, localShell, label));
  await settleLocalSpawn(
    id,
    spawnLocalSession(id, { shell: localShell }).then(() => localSendInput(id, new TextEncoder().encode(`${line}\r`))),
  );
  return id;
}

// ─── Mobile nav-stack translation ─────────────────────────────────────────
// Translates a plugin's PluginMobileNavEntry into mobileNavCore's real stack
// shape ("panel-<kind>", plus that variant's exact fields). No `default` case
// and no `any`: tsc statically proves the switch covers every member of
// PluginMobileNavEntry's kind (it errors "not all code paths return a value"
// otherwise), and each case's return literal is structurally checked against
// MobileNavScreen. Growing PluginMobileNavEntry to a second kind without a
// matching case here, or with a case whose shape doesn't match a real
// MobileNavScreen variant, fails `tsc` — not silently at runtime the way the
// previous `as any` cast did.

export function toMobileNavScreen(entry: PluginMobileNavEntry): MobileNavScreen {
  switch (entry.kind) {
    case "docker-logs":
      return {
        kind: "panel-docker-logs",
        sessionId: entry.sessionId,
        containerId: entry.containerId,
        containerName: entry.containerName,
      };
    case "kubernetes-logs":
      return { kind: "panel-kubernetes-logs", sessionId: entry.sessionId, pod: entry.pod, previous: entry.previous };
  }
}

// ─── Permission checks ───────────────────────────────────────────────────

function requirePerm(manifest: PluginManifest, perm: string): void {
  if (!manifest.permissions.includes(perm)) {
    throw new Error(`Plugin "${manifest.id}" requires permission "${perm}"`);
  }
}

/** Saved hosts decide where the user's next click runs the snippet; removing them only makes it ask again. */
function requireSnippetWrite(manifest: PluginManifest, input: Partial<PluginSnippetInput>): void {
  requirePerm(manifest, "snippets:write");
  if (input.targets) requirePerm(manifest, "snippets:run");
}

/**
 * Metadata keys that reach the local sink through `localMetadata`, which is
 * defined as never leaving the device: `command` (run_command's shell text),
 * `args` (makeFileOp's stringified arguments, i.e. every path touched) and
 * `keys` (send_keys' key tokens, which can carry a password typed at a prompt
 * the terminal never echoes), plus the markers boundLocalMetadata adds for them.
 * api.audit.query is a second wire, so they are stripped here too.
 *
 * `keys` rides as a JSON string, so boundLocalMetadata's per-field
 * truncation applies and can add `keys_truncated`; both are stripped here.
 */
const LOCAL_ONLY_METADATA_KEYS = [
  "command",
  "command_truncated",
  "args",
  "args_truncated",
  "keys",
  "keys_truncated",
  "localMetadata_dropped",
];

function projectAuditMetadata(
  metadata: Record<string, unknown> | null,
): Record<string, unknown> | null {
  if (!metadata) return metadata;
  const out = { ...metadata };
  for (const key of LOCAL_ONLY_METADATA_KEYS) delete out[key];
  return out;
}

const toPluginAuditRow = (l: AuditLog): PluginAuditRow => ({
  action: l.action,
  actor_name: l.actor_name,
  source: l.source,
  target_type: l.target_type,
  target_id: l.target_id,
  target_name: l.target_name,
  metadata: projectAuditMetadata(l.metadata),
  created_at: l.created_at,
});

// ─── Scoped plugin API ────────────────────────────────────────────────────

/** Ids belonging to host APIs rather than plugins. See `whileActive`. */
const _hostApiIds = new Set<string>();

/** What a `whileActive` refusal tells a caller that has no empty value to fall back on. */
const inactiveError = (id: string): string => `Plugin "${id}" is disabled or unloaded`;

function sessionOrThrow(sessionId: string) {
  const session = useSessionStore.getState().sessions.find((s) => s.id === sessionId);
  if (!session) throw new Error(`Session "${sessionId}" not found`);
  return session;
}

function hostTargetOf(sessionId: string): HostSessionTarget {
  const session = sessionOrThrow(sessionId);
  if (session.type !== "ssh" && session.type !== "local") {
    throw new Error(`Session "${sessionId}" cannot run commands (${session.type})`);
  }
  return { isRemote: session.type === "ssh", localShell: session.localShell ?? null };
}

/** Resolve a session and write text to its transport. Throws on an unknown id,
 *  so a caller never mistakes "no such session" for a successful write. */
async function writeSessionBytes(sessionId: string, text: string): Promise<void> {
  const session = sessionOrThrow(sessionId);
  if (!hasInputControl(sessionId)) throw new Error(`Session "${sessionId}" is controlled by another participant`);
  await sendSessionInput(sessionId, session.type as TerminalTransport, encodeTerminalInput(text, session.encoding));
}

function createPluginAPI(manifest: PluginManifest): PluginAPI {
  const id = manifest.id;
  const store = usePluginStore.getState;

  // Gated permissions are honored for any plugin whose manifest declares the perm.
  // The consent gate lives upstream at install (describePermissions + the danger
  // consent dialog); this only verifies the manifest declared it. Kept as a named
  // seam so a future catastrophic tier can re-add a provenance wall here.
  const requireGated = (perm: string): void => {
    requirePerm(manifest, perm);
  };

  /** Gated per kind, not wholesale: a plugin allowed to file snippets has no
   *  business moving the user's keys. See objectPermissionsFor for the set. */
  const requireEachGated = (perms: string[]): void => {
    for (const perm of perms) requireGated(perm);
  };

  /** Copy before checking: the plugin still holds the input and could change it past the check. */
  const checkedConnectionInput = <T extends Partial<PluginConnectionInput>>(data: T): T => {
    const input = structuredClone(data);
    requireEachGated(settingPermissions(input.settings));
    return input;
  };

  // Reserved prefix "plugin:<id>:" namespaces keychain keys per plugin. The id
  // is percent-encoded so a plugin id containing the ":" delimiter (e.g. "foo:x")
  // cannot forge a prefix that collides with another plugin's namespace.
  const kcKey = (key: string): string => `plugin:${encodeURIComponent(id)}:${key}`;

  // Teardown is one-shot, so an async continuation would re-publish after it. False
  // for an unloaded plugin too, since its registry entry is gone. Not applied to
  // ui.register* — those are meant to outlive a disable.
  //
  // A host API has no registry entry and never will, so the registry lookup would
  // reject every call it makes; it lives as long as the page, like `isActive`'s
  // own `?? true` already assumes.
  const whileActive = (verb: string): boolean => {
    if (_hostApiIds.has(id)) return true;
    if (_registry.get(id)?.active) return true;
    console.warn(`[plugin-runtime] "${id}" called ${verb} while disabled or unloaded — ignoring`);
    return false;
  };

  /** Guards a `plugins.*` domain call with "plugins:manage" and the lifecycle
   *  check, then delegates. `fallback` is the value the disabled/unloaded case
   *  returns instead — an empty list for reads, a refusal DomainResult for
   *  writes — computed once since neither depends on the call's arguments. */
  const guardedPluginCall = <Args extends unknown[], T>(
    verb: string, fallback: T, fn: (...args: Args) => Promise<T>,
  ): ((...args: Args) => Promise<T>) => {
    return async (...args: Args) => {
      requireGated("plugins:manage");
      if (!whileActive(`plugins.${verb}`)) return fallback;
      return fn(...args);
    };
  };

  const streamsApi = createStreamsAPI();
  const metricsApi = createMetricsAPI(streamsApi);
  const processesApi = createProcessesAPI(streamsApi);
  const cryptoApi = createCryptoAPI();
  const i18nApi = createI18nAPI();
  const proxmoxApi = createProxmoxAPI();
  const sftpApi = createSftpAPI(findAnyConnection);
  const hostApi = createHostAPI(hostTargetOf);
  _resourceDisposers.set(id, () => {
    sftpApi.dispose();
    hostApi.dispose();
  });
  const dockerApi = createDockerAPI(streamsApi);
  const vaultsApi = createVaultsAPI(vaultPorts);
  const foldersApi = createFoldersAPI(folderPorts);
  const objectsApi = createObjectsAPI(objectPorts);
  const snippetsApi = createSnippetsAPI(snippetPorts);
  const portForwardsApi = createPortForwardsAPI(portForwardPorts);
  const knownHostsApi = createKnownHostsAPI(knownHostPorts);
  const historyApi = createHistoryAPI(historyPorts);
  const databasesApi = createDatabasesAPI(databasePorts);

  const ownId = (raw: string) => raw.startsWith(`${id}:`) ? raw : `${id}:${raw}`;

  const api: PluginAPI = {
    pluginId: id,
    isActive: () => _registry.get(id)?.active ?? true,
    platform: () => getPlatform(),

    keys: {
      async list() {
        requirePerm(manifest, "keys:read");
        return keyService.listKeys() as Promise<PluginKey[]>;
      },
      async create(data, privateKey, publicKey) {
        requirePerm(manifest, "keys:write");
        // addToHost writes this half to a remote file verbatim, so an unvalidated
        // value stored here is attacker-chosen remote file content later.
        if (publicKey && !isValidSshPublicKey(publicKey)) {
          throw new Error("publicKey is not a valid SSH public key");
        }
        requireCertificateText(data.certificate);
        const form = KEY.merge(null, data);
        const key = await keyService.saveKey({ ...form, ...(await placeIn("keychain")(data)) });
        await storeSecret(`key:${key.id}:private`, privateKey).catch(reportUploadFailure("plugin: keys.create"));
        if (publicKey) await storeSecret(`key:${key.id}:public`, publicKey).catch(reportUploadFailure("plugin: keys.create"));
        return key as PluginKey;
      },
      async update(keyId, data) {
        requirePerm(manifest, "keys:write");
        requireCertificateText(data.certificate);
        const key = (await keyService.listKeys()).find((k) => k.id === keyId);
        if (!key) throw new Error(`Key ${keyId} not found in your own vaults`);
        await useKeyStore.getState().updateKey(keyId, KEY.merge(key, { ...data, key_type: undefined }));
      },
      async delete(keyId) {
        requirePerm(manifest, "keys:write");
        await deleteLocalSecret(`key:${keyId}:private`).catch(() => {});
        await deleteLocalSecret(`key:${keyId}:public`).catch(() => {});
        await keyService.deleteKey(keyId);
      },
      async addToHost({ keyId, connectionId, location, filename }) {
        requirePerm(manifest, "keys:read");
        requirePerm(manifest, "connections:read");
        const sshKey = (await keyService.listKeys()).find((k) => k.id === keyId);
        if (!sshKey) throw new Error(`Key ${keyId} not found`);
        const connection = await resolveConnectionRecord(connectionId);
        if (!connection) throw new Error(`Connection ${connectionId} not found`);
        await addKeyToHost({ sshKey, connection, location, filename });
      },
    },

    identities: {
      async list() {
        requirePerm(manifest, "identities:read");
        return identityService.listIdentities() as Promise<PluginIdentity[]>;
      },
      async create(data) {
        requirePerm(manifest, "identities:write");
        const form = IDENTITY.merge(null, data);
        return identityService.saveIdentity({ ...form, ...(await placeIn("keychain")(data)) }) as Promise<PluginIdentity>;
      },
      async update(identityId, data) {
        requirePerm(manifest, "identities:write");
        const identity = (await identityService.listIdentities()).find((i) => i.id === identityId);
        if (!identity) throw new Error(`Identity ${identityId} not found in your own vaults`);
        await useIdentityStore.getState().updateIdentity(identityId, IDENTITY.merge(identity, data));
      },
      async delete(identityId) {
        requirePerm(manifest, "identities:write");
        await identityService.deleteIdentity(identityId);
      },
    },

    connections: {
      async list() {
        requirePerm(manifest, "connections:read");
        return listAllConnections();
      },
      async get(connId) {
        requirePerm(manifest, "connections:read");
        const all = await listAllConnections();
        return all.find((c) => c.id === connId) ?? null;
      },
      async create(data: PluginNewConnection) {
        requirePerm(manifest, "connections:write");
        return (await saveNewConnections([checkedConnectionInput(data)]))[0];
      },
      async update(connId, patch) {
        requirePerm(manifest, "connections:write");
        refuseTeamWrite(connId, "updated");
        const data = checkedConnectionInput(patch);
        const existing = await connectionService.listConnections();
        const conn = existing.find((c) => c.id === connId);
        if (!conn) throw new Error(`Connection ${connId} not found`);
        requireFit(conn.connection_type, data);
        if (ownedFieldsChanged(conn, { ...data, ...data.settings } as Partial<ConnectionFormData>, managedOwnedOf(connId)).length > 0) {
          throw new Error("Managed by ~/.ssh/config; detach it first");
        }
        if (!conn.port_knock?.enabled) await requireKnockSequence(data.settings, connId);
        // connection_update is a near-total replace: every field absent from the
        // payload is wiped, so a partial patch has to ride the full record.
        const base = connectionToFormData(conn);
        const next = applyConnectionSettings({
          ...base,
          name: data.name ?? base.name,
          host: data.host ?? base.host,
          port: data.port ?? base.port,
          username: data.username ?? base.username,
          auth_type: data.auth_type ?? base.auth_type,
          tags: data.tags ?? base.tags,
          identity_id: data.identity_id ?? base.identity_id,
          jump_hosts: data.jump_hosts ?? base.jump_hosts,
          database: base.connection_type === "database" ? data.database ?? base.database : base.database,
        }, data.settings);
        await assertLoginsStayPut(conn, next);
        await connectionService.updateConnection(connId, next);
        await useConnectionStore.getState().loadConnections();
      },
      async delete(connId) {
        requirePerm(manifest, "connections:write");
        refuseTeamWrite(connId, "deleted");
        await connectionService.deleteConnection(connId);
        await useConnectionStore.getState().loadConnections();
      },
      async bulkImport(items) {
        requirePerm(manifest, "connections:write");
        return saveNewConnections(Array.from(items, (item) => checkedConnectionInput(item)));
      },
      subscribe(cb) {
        requirePerm(manifest, "connections:read");
        return useConnectionStore.subscribe((s) => {
          const merged = new Map<string, PluginConnection>();
          for (const c of s.connections) merged.set(c.id, pluginConnectionView(c));
          for (const c of teamConnectionList()) merged.set(c.id, { ...pluginConnectionView(c), team: true });
          cb([...merged.values()]);
        });
      },
    },

    vaults: {
      list() {
        requireGated("vaults:read");
        return vaultsApi.list();
      },
      create(name) {
        requireGated("vaults:write");
        return vaultsApi.create(name);
      },
      rename(vaultId, name) {
        requireGated("vaults:write");
        vaultsApi.rename(vaultId, name);
      },
      async delete(vaultId, opts) {
        requireGated("vaults:write");
        await vaultsApi.delete(vaultId, opts);
      },
    },

    snippets: {
      list() {
        requirePerm(manifest, "snippets:read");
        return snippetsApi.list();
      },
      create(input) {
        requireSnippetWrite(manifest, input);
        return snippetsApi.create(input);
      },
      update(snippetId, patch) {
        requireSnippetWrite(manifest, patch);
        return snippetsApi.update(snippetId, patch);
      },
      delete(snippetId) {
        requirePerm(manifest, "snippets:write");
        return snippetsApi.delete(snippetId);
      },
      run(input) {
        requirePerm(manifest, "snippets:read");
        requirePerm(manifest, "snippets:run");
        return snippetsApi.run(input);
      },
    },

    portForwards: {
      list() {
        requirePerm(manifest, "port_forwarding:read");
        return portForwardsApi.list();
      },
      create(input) {
        requirePerm(manifest, "port_forwarding:write");
        return portForwardsApi.create(input);
      },
      update(ruleId, patch) {
        requirePerm(manifest, "port_forwarding:write");
        return portForwardsApi.update(ruleId, patch);
      },
      delete(ruleId) {
        requirePerm(manifest, "port_forwarding:write");
        return portForwardsApi.delete(ruleId);
      },
      // A tunnel is a listening socket on the user's machine, not a stored
      // object: the gated "ports:forward" grant is what opens one, and
      // sessions:read is what makes a session id nameable at all.
      tunnels(sessionId) {
        requirePerm(manifest, "port_forwarding:read");
        requirePerm(manifest, "sessions:read");
        return portForwardsApi.tunnels(sessionId);
      },
      start(ruleId, sessionId) {
        requireGated("ports:forward");
        requirePerm(manifest, "sessions:read");
        return portForwardsApi.start(ruleId, sessionId);
      },
      stop(sessionId, tunnelId) {
        requireGated("ports:forward");
        requirePerm(manifest, "sessions:read");
        return portForwardsApi.stop(sessionId, tunnelId);
      },
    },

    knownHosts: {
      list(filter) {
        requirePerm(manifest, "known_hosts:read");
        return knownHostsApi.list(filter);
      },
      delete(id) {
        requirePerm(manifest, "known_hosts:write");
        return knownHostsApi.delete(id);
      },
      trust(input) {
        requirePerm(manifest, "known_hosts:write");
        return knownHostsApi.trust(input);
      },
    },

    history: {
      search(filter) {
        requirePerm(manifest, "history:read");
        return historyApi.search(filter);
      },
    },

    transfers: {
      list() {
        requireGated("transfers:read");
        return useTransferQueueStore.getState().transfers.map((t) => ({
          id: t.id, label: t.label, direction: t.direction, status: t.status,
          transferred: t.transferred, total: t.total,
          speed: t.speed, eta: t.eta, error: t.error, skipped: t.skipped,
          owner: t.owner?.clientName || undefined,
        }));
      },
      cancel(id) {
        requireGated("transfers:write");
        return useTransferQueueStore.getState().cancelTransfer(id);
      },
      retry(id) {
        requireGated("transfers:write");
        const store = useTransferQueueStore.getState();
        if (!store.canRetry(id)) return false;
        store.retryTransfer(id);
        return true;
      },
    },

    health: {
      pingStatus() {
        requireGated("health:read");
        const { statuses, latencies } = useHostPingStore.getState();
        return Object.entries(statuses).map(([connectionId, status]) => ({
          connectionId, status: status === "knock" ? "unknown" : status, latencyMs: latencies[connectionId],
        }));
      },
    },

    panes: {
      list() {
        requirePerm(manifest, "panes:read");
        return listTabs(panePorts);
      },
      split(input) {
        requirePerm(manifest, "panes:write");
        return splitWith(panePorts, input);
      },
      move(input) {
        requirePerm(manifest, "panes:write");
        return moveToPane(panePorts, input);
      },
      detach(sessionId) {
        requirePerm(manifest, "panes:write");
        return detachPaneOf(panePorts, sessionId);
      },
      focus(sessionId, maximize) {
        requirePerm(manifest, "panes:write");
        return focusPaneOf(panePorts, sessionId, maximize);
      },
      rename(sessionId, title) {
        requirePerm(manifest, "panes:write");
        return renamePane(panePorts, sessionId, title);
      },
      renameTab(tabId, title) {
        requirePerm(manifest, "panes:write");
        return renameTab(panePorts, tabId, title);
      },
    },

    team: {
      async list() {
        requirePerm(manifest, "team:read");
        return listTeams(teamPorts);
      },
      async members(teamId) {
        requirePerm(manifest, "team:read");
        return listMembers(teamPorts, teamId);
      },
      async keyStatus(teamId) {
        requirePerm(manifest, "team:read");
        return keyStatus(teamPorts, teamId);
      },
      async invite(input) {
        requirePerm(manifest, "team:write");
        return inviteMember(teamPorts, input);
      },
      async removeMember(teamId, userId) {
        requirePerm(manifest, "team:write");
        return removeMember(teamPorts, teamId, userId);
      },
      async setMemberRole(teamId, userId, role) {
        requirePerm(manifest, "team:write");
        return setMemberRole(teamPorts, teamId, userId, role);
      },
    },

    sharing: {
      async list() {
        requirePerm(manifest, "sharing:read");
        return listSharedSessions(sharingPorts);
      },
      shareRefusal(sessionId) {
        requirePerm(manifest, "sharing:read");
        return shareRefusalReason(sharingPorts, sessionId);
      },
      async share(input) {
        requirePerm(manifest, "sharing:write");
        return shareSession(sharingPorts, input);
      },
      async unshare(sessionId) {
        requirePerm(manifest, "sharing:write");
        return unshareSession(sharingPorts, sessionId);
      },
      async handoffControl(sessionId, userId) {
        requirePerm(manifest, "sharing:write");
        return handoffControl(sharingPorts, sessionId, userId);
      },
    },

    appSync: {
      status() {
        requirePerm(manifest, "sync:read");
        const s = getSyncState();
        return {
          status: s.status,
          lastSync: s.lastSync ? s.lastSync.toISOString() : null,
          error: s.error,
          cloudActive: s.cloudActive,
          blobSizeBytes: s.blobSizeBytes,
          providers: buildSyncProviders(readSyncProviderInputs(loadedPluginSource)).map(toSyncProviderSummary),
        };
      },
    },

    folders: {
      list(kind) {
        requireGated("folders:read");
        return foldersApi.list(kind);
      },
      async create(input) {
        requireGated("folders:write");
        return foldersApi.create(input);
      },
      async rename(folderId, name) {
        requireGated("folders:write");
        await foldersApi.rename(folderId, name);
      },
      async update(folderId, data) {
        requireGated("folders:write");
        await foldersApi.update(folderId, data);
      },
      async delete(folderId, opts) {
        requireGated("folders:write");
        await foldersApi.delete(folderId, opts);
      },
    },

    // The gate is handed to the verb rather than run before it: the permissions
    // can only be read off hydrated stores — on a fresh app every id resolves to
    // nothing and a correctly scoped plugin would be refused — and hydration
    // includes a team-vault sync, so gating out here meant doing all of it twice.
    objects: {
      move: (input) => objectsApi.move(input, requireEachGated),
      copy: (input) => objectsApi.copy(input, requireEachGated),
    },

    vault: {
      async get(key) {
        requirePerm(manifest, "vault:read");
        return getPluginSecret(id, key);
      },
      async set(key, value) {
        requirePerm(manifest, "vault:write");
        await storePluginSecret(id, key, value);
      },
      async delete(key) {
        requirePerm(manifest, "vault:write");
        await deletePluginSecret(id, key);
      },
    },

    themes: {
      register(theme) {
        requirePerm(manifest, "themes");
        store().registerPluginTheme(theme);
      },
      unregister(themeId) {
        requirePerm(manifest, "themes");
        store().unregisterPluginTheme(themeId);
      },
    },

    omni: {
      register(command) {
        requirePerm(manifest, "omni-commands");
        let formattedKeybinding: string | null = null;
        // Keybinding only: a disable clears those but leaves store contributions.
        if (command.keybinding && whileActive("omni.register keybinding")) {
          formattedKeybinding = registerKeybinding(id, command.id, command.keybinding, () => {
            void command.execute();
          });
        }
        store().registerOmniCommand({ ...command, keybinding: formattedKeybinding ?? command.keybinding });
        trackContribution(id, command.id);
        return () => {
          store().unregisterOmniCommand(command.id);
          _pluginKeybindings.delete(command.id);
        };
      },
      unregister(cmdId) {
        requirePerm(manifest, "omni-commands");
        if (!ownsContribution(id, cmdId)) {
          console.warn(`[plugin-runtime] "${id}" tried to unregister command "${cmdId}", which it did not register — ignoring`);
          return;
        }
        store().unregisterOmniCommand(cmdId);
        _pluginKeybindings.delete(cmdId);
      },
    },

    shortcuts: {
      register(shortcut) {
        requirePerm(manifest, "ui-contributions");
        if (!whileActive("shortcuts.register")) return () => {};
        if (!shortcut.id) throw new Error(`Plugin "${id}" registered a shortcut without an id`);
        const fullId = ownId(shortcut.id);
        const resolve = (value: string | (() => string)) => typeof value === "function" ? value : () => value;
        const off = useShortcutStore.getState().registerPluginShortcut({
          id: fullId,
          pluginId: id,
          pluginName: manifest.name,
          label: resolve(shortcut.label),
          description: shortcut.description ? resolve(shortcut.description) : () => "",
          defaultAlias: parseShortcutAlias(shortcut.defaultKey),
          execute: () => {
            if (whileActive("shortcuts.execute")) void shortcut.execute();
          },
        });
        ensureKeybindHandler();
        trackContribution(id, fullId);
        return off;
      },
    },

    ui: {
      registerSettingsPage(page) {
        requirePerm(manifest, "settings-page");
        // Ensure page ID is prefixed with plugin ID so unregisterAll and store filters work correctly
        const prefixed = { ...page, id: ownId(page.id) };
        store().registerSettingsPage(prefixed);
        trackContribution(id, prefixed.id);
        return () => store().unregisterSettingsPage(prefixed.id);
      },
      registerRightPanelSection(section) {
        requirePerm(manifest, "right-panel");
        const prefixed = { ...section, id: ownId(section.id) };
        store().registerRightPanelSection(prefixed);
        trackContribution(id, prefixed.id);
        return () => store().unregisterRightPanelSection(prefixed.id);
      },
      registerGlobalPanel(panel) {
        requirePerm(manifest, "global-panel");
        const prefixed = { ...panel, id: ownId(panel.id) };
        store().registerGlobalPanel(prefixed);
        trackContribution(id, prefixed.id);

        const ui = () => useUIStore.getState();

        const handle = (() => {
          store().unregisterGlobalPanel(prefixed.id);
          releaseDockedWidth(prefixed.id);
        }) as GlobalPanelHandle;

        return Object.assign(handle, {
          id: prefixed.id,
          open: () => { if (whileActive("ui.globalPanel.open")) ui().setGlobalPanelOpen(prefixed.id, true); },
          close: () => { if (whileActive("ui.globalPanel.close")) ui().setGlobalPanelOpen(prefixed.id, false); },
          toggle: () => { if (whileActive("ui.globalPanel.toggle")) ui().toggleGlobalPanel(prefixed.id); },
          isOpen: () => Boolean(ui().globalPanelOpen[prefixed.id]),
          setDockedWidth: (width: number) => {
            if (!whileActive("ui.globalPanel.setDockedWidth")) return;
            _dockedPanelWidths.set(prefixed.id, { pluginId: id, width });
            ui().setDockedPanelWidth(width);
          },
        });
      },
      registerMobileScreen(screen) {
        requirePerm(manifest, "right-panel");
        const prefixed = { ...screen, id: ownId(screen.id) };
        store().registerMobileScreen(prefixed);
        trackContribution(id, prefixed.id);
        return () => store().unregisterMobileScreen(prefixed.id);
      },
      pushMobileScreen(entry) {
        requirePerm(manifest, "ui");
        useMobileNavStore.getState().push(toMobileNavScreen(entry));
      },
      focusMobileTerminal() {
        requirePerm(manifest, "ui");
        useMobileNavStore.getState().setTab("terminal");
      },
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      registerContribution(slot: UISlot, fn: (ctx: any) => ContributedAction[]) {
        requirePerm(manifest, "ui-contributions");
        const namespaced = (ctx: unknown) => {
          const actions = fn(ctx);
          if (!Array.isArray(actions)) return actions;
          return actions.map((action) => action?.shortcutId ? { ...action, shortcutId: ownId(action.shortcutId) } : action);
        };
        return useUIContributionStore.getState().registerContribution(id, slot, namespaced);
      },
      registerStatusBarItem(slot: UIStatusBarSlot, fn: UIStatusBarContributionFactory) {
        requirePerm(manifest, "ui-contributions");
        return useUIContributionStore.getState().registerStatusBarContribution(id, slot, fn);
      },
      unregister(itemId) {
        // Scoped to this plugin's own contributions: the store maps are one global
        // namespace, so without this a zero-permission plugin could remove another
        // plugin's UI by guessing an id. No permission check beyond that — an id can
        // only be in the ledger because a permitted register verb put it there.
        if (!ownsContribution(id, itemId)) {
          console.warn(`[plugin-runtime] "${id}" tried to unregister "${itemId}", which it did not register — ignoring`);
          return;
        }
        const s = store();
        s.unregisterOmniCommand(itemId);
        s.unregisterSettingsPage(itemId);
        s.unregisterRightPanelSection(itemId);
        s.unregisterGlobalPanel(itemId);
        s.unregisterMobileScreen(itemId);
      },
      setActiveNav(id, sessionId) {
        requirePerm(manifest, "ui");
        const ui = sessionId ? useUIStore.forWindow(sessionWindowScope(sessionId)).getState() : useUIStore.getState();
        ui.setActiveNav(id as NavItem);
      },
      publishState(key, value) {
        requirePerm(manifest, "ui");
        if (!whileActive("ui.publishState")) return;
        usePluginStateStore.getState().publish(id, key, value);
      },
    },

    storage: {
      get: (key) => storageGet(id, key),
      async set(key, value) {
        const field = manifest.contributes?.configuration?.[key];
        if (field) validateField(key, value, field);
        await storageSet(id, key, value);
        _settingsListeners.get(id)?.forEach((cb) => { try { cb(key, value); } catch {} });
      },
      delete: (key) => storageDelete(id, key),
    },

    audit: {
      record(connectionId, action, metadata, localMetadata) {
        requirePerm(manifest, "audit");
        if (!PLUGIN_AUDIT_ACTIONS.includes(action)) {
          throw new Error(`Plugin "${id}" used an unsupported audit action "${action}"`);
        }
        if (!whileActive("audit.record")) return;

        const conn = connectionId ? findAnyConnection(connectionId) : undefined;
        // A scope matching no connection may still be a team id: the membership
        // verbs scope on the team, and only a team context is forwarded to the
        // team server. Promote ONLY on kind === "team" — for an unknown id
        // auditContextForVaultId returns { kind: "local", vaultId: <id> }, which
        // would file the row outside the "personal" sink audit.query reads.
        const resolved = !conn && connectionId ? auditContextForVaultId(connectionId) : undefined;
        const context = conn
          ? auditContextForVaultId(conn.vault_id)
          : resolved?.kind === "team"
            ? resolved
            : { kind: "local" as const, vaultId: "personal" };
        const teamName = context.kind === "team" && !conn
          ? useTeamStore.getState().teams.find((t) => t.id === context.teamId)?.name?.trim()
          : undefined;
        const targetName = conn
          ? conn.name?.trim() || `${conn.username}@${hostAndPort(conn)}`
          : (teamName || connectionId || "local");

        reportPluginAuditEvent(context, action, {
          target_type: "plugin",
          target_id: connectionId ?? "local",
          target_name: targetName,
          // Stamped last so a plugin cannot claim to be another one.
          metadata: { ...metadata, plugin_id: id },
          localMetadata,
        });
      },
      async query(filters) {
        requireGated("audit:read");
        if (!whileActive("audit.query")) return { logs: [], total: 0 };

        // Two sinks. Local is per-vault and capped; server is the Logs tab's
        // source and the only one team rows ever reach.
        if (filters.teamId) {
          // A team's log is every member's activity, which is what "team:read"
          // already means everywhere else. "audit:read" alone buys the device.
          requireGated("team:read");
          const { logs, total } = await fetchAuditLogs(filters.teamId, filters.vaultId, {
            actions: filters.actions,
            actor_id: filters.actorId,
            from: filters.from,
            to: filters.to,
            page: Math.max(1, filters.page ?? 1),
            per_page: Math.min(100, Math.max(1, filters.perPage ?? 50)),
          });
          return { logs: logs.map(toPluginAuditRow), total };
        }

        // "personal" is the local sink's vault key for every non-team row:
        // auditContextForVaultId returns { kind: "local", vaultId: "personal" }
        // when there is no team vault, and that is the key reportLocalClientEvent
        // writes under.
        const { logs, total } = await fetchLocalAuditLogs(filters.vaultId || "personal", {
          actions: filters.actions,
          actor_id: filters.actorId,
          from: filters.from,
          to: filters.to,
          page: Math.max(1, filters.page ?? 1),
          per_page: Math.min(100, Math.max(1, filters.perPage ?? 50)),
        });
        return { logs: logs.map(toPluginAuditRow), total };
      },
    },

    // Lifecycle-guarded like audit.*: a plugin granted "settings:write" and
    // later disabled must not still be able to disarm the vault auto-lock from
    // a timer it retained.
    settings: {
      list(filter) {
        requireGated("settings:read");
        if (!whileActive("settings.list")) return [];
        return listSettings(filter);
      },
      get(key) {
        requireGated("settings:read");
        if (!whileActive("settings.get")) return undefined;
        return getSetting(key);
      },
      consequenceOf(key, value) {
        requireGated("settings:read");
        if (!whileActive("settings.consequenceOf")) return undefined;
        return settingConsequence(key, value);
      },
      set(key, value) {
        // The global pre-command runs on every host that follows it, so it takes
        // the same gate as writing a host's own pre-command.
        if (key === "connectivity.preCommand") requireGated("host:exec");
        requireGated("settings:write");
        if (!whileActive("settings.set")) return { ok: false, error: inactiveError(id) };
        return setSetting(key, value);
      },
    },

    account: {
      async subscription() {
        requireGated("account:read");
        // No empty projection to return, unlike settings.list: a fabricated
        // plan would read as a real one.
        if (!whileActive("account.subscription")) throw new Error(inactiveError(id));
        return subscriptionRead();
      },
    },

    http: {
      async get<T>(url: string, opts?: RequestInit) {
        requirePerm(manifest, "http");
        const res = await appFetch(url, { ...opts, method: "GET" });
        if (!res.ok) throw new Error(`HTTP ${res.status}: ${url}`);
        return res.json() as Promise<T>;
      },
      async post<T>(url: string, body: unknown, opts?: RequestInit) {
        requirePerm(manifest, "http");
        const res = await appFetch(url, {
          ...opts,
          method: "POST",
          headers: { "Content-Type": "application/json", ...(opts?.headers ?? {}) },
          body: JSON.stringify(body),
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}: ${url}`);
        return res.json() as Promise<T>;
      },
      async stream(url, init) {
        requirePerm(manifest, "http");
        return sseFetch(url, init);
      },
    },

    fs: {
      async readText(path) {
        requirePerm(manifest, "fs");
        return invoke<string>("fs_read_text_home", { path });
      },
      async writeText(path, content) {
        requirePerm(manifest, "fs");
        await invoke("fs_write_text_home", { path, content });
      },
      async exists(path) {
        requirePerm(manifest, "fs");
        return invoke<boolean>("fs_exists_home", { path });
      },
      watch(path, cb, opts) {
        requirePerm(manifest, "fs");
        const intervalMs = opts?.intervalMs ?? 5000;
        let lastContent: string | null = null;
        // Sleep/resume coalesces the missed interval ticks: without this guard
        // two reads race the same `lastContent` and fire `cb` twice per change.
        let reading = false;
        const tick = async () => {
          if (reading) return;
          reading = true;
          try {
            const content = await invoke<string>("fs_read_text_home", { path });
            if (lastContent !== null && content !== lastContent) cb();
            lastContent = content;
          } catch {
            // File might not exist yet — ignore
          } finally {
            reading = false;
          }
        };
        // Initial read to establish baseline (no callback on first tick)
        void tick();
        const id = setInterval(() => void tick(), intervalMs);
        return () => clearInterval(id);
      },
    },

    events: {
      on: (event, handler) => busOn(event, handler),
      emit: (event, data) => busEmit(id, event, data),
    },

    notifications: {
      toast(message, opts = {}) {
        requirePerm(manifest, "notifications");
        if (!whileActive("notifications.toast")) return;
        const { severity = "info", duration = 2500, action } = opts;
        useNotificationStore.getState().addToast({
          source: pluginSource(manifest), type: "toast",
          message, severity, duration, action,
        });
      },

      progress(title, opts = {}) {
        requirePerm(manifest, "notifications");
        if (!whileActive("notifications.progress")) {
          return { update() {}, finish() {}, error() {}, cancel() {} };
        }
        const { indeterminate = true, cancellable = false } = opts;
        let onCancel: (() => void) | undefined;

        const toastId = useNotificationStore.getState().addToast({
          source: pluginSource(manifest), type: "progress",
          message: title, severity: "info", duration: 0,
          progress: indeterminate ? undefined : 0,
          cancellable,
          onCancel: () => onCancel?.(),
          timedOutAt: Date.now() + 5 * 60 * 1000,
        });

        return {
          update(value, msg) {
            useNotificationStore.getState().updateToast(toastId, {
              progress: value, ...(msg && { message: msg }),
            });
          },
          finish(msg) {
            useNotificationStore.getState().updateToast(toastId, {
              finished: true, finishedSeverity: "success",
              ...(msg && { message: msg }),
            });
          },
          error(msg) {
            useNotificationStore.getState().updateToast(toastId, {
              finished: true, finishedSeverity: "error", message: msg, duration: 0,
            });
          },
          cancel() {
            onCancel?.();
            useNotificationStore.getState().dismissToast(toastId);
          },
        };
      },

      banner(message, opts = {}) {
        requirePerm(manifest, "notifications");
        if (!whileActive("notifications.banner")) {
          return { dismiss() {}, update() {} };
        }
        const { severity = "info", actions = [], dismissable = true, flashToast = true } = opts;
        const notifStore = useNotificationStore.getState();
        const source = pluginSource(manifest);
        const bannerId = notifStore.addBanner({
          source, message, severity, actions, dismissable,
        });
        if (flashToast) {
          notifStore.addToast({
            source, type: "toast",
            message, severity, duration: 2000,
          });
        }
        return {
          dismiss() { useNotificationStore.getState().dismissBanner(bannerId); },
          update(msg) { useNotificationStore.getState().updateBanner(bannerId, { message: msg }); },
        };
      },
    },

    log: {
      info: (msg, ...args) => appLog.info(`[plugin:${id}] ${msg}`, ...args),
      warn: (msg, ...args) => appLog.warn(`[plugin:${id}] ${msg}`, ...args),
      error: (msg, ...args) => appLog.error(`[plugin:${id}] ${msg}`, ...args),
    },

    sessions: {
      list() {
        requirePerm(manifest, "sessions:read");
        return mainSessionStore.getState().sessions.map(toPluginSession);
      },
      getActive() {
        requirePerm(manifest, "sessions:read");
        const { sessions, activeSessionId } = useSessionStore.getState();
        if (!activeSessionId) return null;
        const s = sessions.find((x) => x.id === activeSessionId);
        return s ? toPluginSession(s) : null;
      },
      onConnected(cb) {
        requirePerm(manifest, "sessions:read");
        ensureLifecycleSetup();
        _onSessionConnected.add(cb);
        return () => _onSessionConnected.delete(cb);
      },
      onDisconnected(cb) {
        requirePerm(manifest, "sessions:read");
        ensureLifecycleSetup();
        _onSessionDisconnected.add(cb);
        return () => _onSessionDisconnected.delete(cb);
      },
      onActivated(cb) {
        requirePerm(manifest, "sessions:read");
        ensureLifecycleSetup();
        _onSessionTabActivated.add(cb);
        return () => _onSessionTabActivated.delete(cb);
      },
      async sendCommand(sessionId, cmd) {
        requireGated("terminal:write");
        // The newline is this method's contract: sendCommand runs a line,
        // sendInput writes verbatim.
        return writeSessionBytes(sessionId, cmd + "\n");
      },
      async sendInput(sessionId, data) {
        requireGated("terminal:write");
        return writeSessionBytes(sessionId, data);
      },
      async open(connectionId, options) {
        requirePerm(manifest, "sessions:write");
        return useSessionStore.getState().connect(connectionId, options);
      },
      openLocalCommand(spec) {
        // Snapshot before checking permissions: anything awaited later must not
        // let the plugin change the spec past the gated checks.
        const copy: LocalCommandTabSpec = {
          ...spec,
          ...(spec.args ? { args: [...spec.args] } : {}),
          ...(spec.env ? { env: { ...spec.env } } : {}),
        };
        requireGated("local:exec");
        if (copy.keyFromConnectionId) requireGated("local:key");
        if (!whileActive("sessions.openLocalCommand")) throw new Error(inactiveError(id));
        return openLocalCommandTabApi(copy);
      },
      async close(sessionId) {
        requirePerm(manifest, "sessions:write");
        const result = closeSessionTabs([sessionId]);
        if (result.asked.length > 0) throw new Error(`transaction_open: session "${sessionId}" has an open transaction; the user is asked to roll it back`);
        if (result.kept.length > 0) throw new Error(`tab_locked: session "${sessionId}" is locked by the user`);
        await result.settled;
      },
    },

    terminal: {
      readSnapshot(sessionId, maxLines = 200) {
        requireGated("terminal:read");
        return readTerminalSnapshot(sessionId, maxLines);
      },
      readSelection(sessionId) {
        requireGated("terminal:read");
        return readTerminalSelection(sessionId);
      },
      appCursorMode(sessionId) {
        requireGated("terminal:read");
        return getAppCursorMode(sessionId);
      },
      async onOutput(sessionId, cb) {
        requireGated("terminal:stream");
        const session = sessionOrThrow(sessionId);
        const decoder = createTextDecoder(session.encoding);
        return onSessionOutput(sessionId, session.type, (data) => cb(decoder.decode(data, { stream: true })));
      },
    },

    // Keychain — GATED. OS-local, unsynced. Keys are namespaced per plugin
    // (prefix "plugin:<id>:") so keychain:read cannot reach another plugin's secrets.
    keychain: {
      async get(key) {
        requireGated("keychain:read");
        return invoke<string | null>("keychain_get", { key: kcKey(key) });
      },
      async set(key, value) {
        requireGated("keychain:write");
        await invoke("keychain_set", { key: kcKey(key), value });
      },
      async delete(key) {
        requireGated("keychain:write");
        await invoke("keychain_delete", { key: kcKey(key) });
      },
    },

    streams: {
      start: (kind, opts) => {
        requireGated(STREAM_PERM[kind]);
        return streamsApi.start(kind, opts);
      },
      stop: (streamId) => streamsApi.stop(streamId),
      on: (streamId, cb) => streamsApi.on(streamId, cb),
    },

    metrics: {
      start: (sessionId, isRemote) => {
        requireGated("metrics:read");
        return metricsApi.start(sessionId, isRemote);
      },
      stop: (streamId) => metricsApi.stop(streamId),
      onSnapshot: (streamId, cb) => {
        requireGated("metrics:read");
        return metricsApi.onSnapshot(streamId, cb);
      },
      getSystemInfo: (sessionId, sessionType, sessionName) => {
        requireGated("metrics:read");
        return metricsApi.getSystemInfo(sessionId, sessionType, sessionName);
      },
    },

    processes: {
      start: (sessionId, isRemote) => {
        requireGated("processes:read");
        return processesApi.start(sessionId, isRemote);
      },
      stop: (streamId) => {
        requireGated("processes:read");
        return processesApi.stop(streamId);
      },
      onSnapshot: (streamId, cb) => {
        requireGated("processes:read");
        return processesApi.onSnapshot(streamId, cb);
      },
      kill: (sessionId, pid, isRemote, force) => {
        requireGated("processes:manage");
        return processesApi.kill(sessionId, pid, isRemote, force);
      },
    },

    crypto: {
      deriveKey: (passphrase, saltHex) => {
        requirePerm(manifest, "crypto:derive");
        return cryptoApi.deriveKey(passphrase, saltHex);
      },
    },

    i18n: {
      register(catalog) {
        requirePerm(manifest, "ui");
        i18nApi.register(catalog);
      },
      t(key, vars) {
        requirePerm(manifest, "ui");
        return i18nApi.t(key, vars);
      },
      formatRelativeTime(time) {
        requirePerm(manifest, "ui");
        return i18nApi.formatRelativeTime(time);
      },
      getLocale() {
        requirePerm(manifest, "ui");
        return i18nApi.getLocale();
      },
      onLocaleChange(cb) {
        requirePerm(manifest, "ui");
        return i18nApi.onLocaleChange(cb);
      },
    },

    // Every verb is wrapped individually rather than handing the domain over
    // wholesale: without a per-verb requireGated the read tier would grant the
    // write tier too, which is exactly the hole the metrics domain shipped with.
    sftp: {
      list: (target, path) => { requireGated("sftp:read"); return sftpApi.list(target, path); },
      stat: (target, path) => { requireGated("sftp:read"); return sftpApi.stat(target, path); },
      readText: (target, path, maxBytes) => {
        requireGated("sftp:read");
        return sftpApi.readText(target, path, maxBytes);
      },
      writeText: (target, path, content) => {
        requireGated("sftp:write");
        return sftpApi.writeText(target, path, content);
      },
      mkdir: (target, path) => { requireGated("sftp:write"); return sftpApi.mkdir(target, path); },
      rename: (target, from, to) => { requireGated("sftp:write"); return sftpApi.rename(target, from, to); },
      delete: (target, path) => { requireGated("sftp:write"); return sftpApi.delete(target, path); },
      transfer: (src, dst, transferId) => {
        requireGated("sftp:write");
        return sftpApi.transfer(src, dst, transferId);
      },
      // Ungated: releasing a handle this plugin opened cannot expose or change
      // anything, and a plugin must always be able to let go of its own resources.
      disconnect: (target) => sftpApi.disconnect(target),
    },

    host: {
      exec: (sessionId, command, opts) => {
        requireGated("host:exec");
        return hostApi.exec(sessionId, command, opts);
      },
      stream: (sessionId, command, handlers, opts) => {
        requireGated("host:exec");
        return hostApi.stream(sessionId, command, handlers, opts);
      },
    },

    proxmox: {
      lxc: {
        list: (sessionId) => {
          requireGated("proxmox:read");
          return proxmoxApi.lxc.list(sessionId);
        },
        action: (sessionId, vmid, action) => {
          requireGated("proxmox:manage");
          return proxmoxApi.lxc.action(sessionId, vmid, action);
        },
        openShell: async (sessionId, vmid, vmName) => {
          requireGated("proxmox:manage");
          return proxmoxApi.lxc.openShell(sessionId, vmid, vmName);
        },
        snapshots: {
          list: (sessionId, vmid) => {
            requireGated("proxmox:read");
            return proxmoxApi.lxc.snapshots.list(sessionId, vmid);
          },
          create: (sessionId, vmid, name, description) => {
            requireGated("proxmox:manage");
            return proxmoxApi.lxc.snapshots.create(sessionId, vmid, name, description);
          },
          rollback: (sessionId, vmid, name) => {
            requireGated("proxmox:manage");
            return proxmoxApi.lxc.snapshots.rollback(sessionId, vmid, name);
          },
          remove: (sessionId, vmid, name) => {
            requireGated("proxmox:manage");
            return proxmoxApi.lxc.snapshots.remove(sessionId, vmid, name);
          },
        },
      },
    },

    docker: {
      containers: {
        list: (target) => { requireGated("docker:read"); return dockerApi.containers.list(target); },
        action: (target, containerId, action) => {
          requireGated("docker:manage");
          return dockerApi.containers.action(target, containerId, action);
        },
        runCommand: (target, containerId, command) => {
          requireGated("docker:manage");
          return dockerApi.containers.runCommand(target, containerId, command);
        },
      },
      images: {
        list: (target) => { requireGated("docker:read"); return dockerApi.images.list(target); },
        remove: (target, imageId) => { requireGated("docker:manage"); return dockerApi.images.remove(target, imageId); },
        pull: (target, image) => { requireGated("docker:manage"); return dockerApi.images.pull(target, image); },
        checkUpdate: (target, imageId) => {
          requireGated("docker:read");
          return dockerApi.images.checkUpdate(target, imageId);
        },
        update: (target, imageId, recreate) => {
          requireGated("docker:manage");
          return dockerApi.images.update(target, imageId, recreate);
        },
        recreateContainers: (target, imageId) => {
          requireGated("docker:manage");
          return dockerApi.images.recreateContainers(target, imageId);
        },
        prune: (target) => { requireGated("docker:manage"); return dockerApi.images.prune(target); },
      },
      volumes: {
        list: (target) => { requireGated("docker:read"); return dockerApi.volumes.list(target); },
        remove: (target, name) => { requireGated("docker:manage"); return dockerApi.volumes.remove(target, name); },
        prune: (target) => { requireGated("docker:manage"); return dockerApi.volumes.prune(target); },
      },
      networks: {
        list: (target) => { requireGated("docker:read"); return dockerApi.networks.list(target); },
        remove: (target, id) => { requireGated("docker:manage"); return dockerApi.networks.remove(target, id); },
        prune: (target) => { requireGated("docker:manage"); return dockerApi.networks.prune(target); },
      },
      stacks: {
        list: (target) => { requireGated("docker:read"); return dockerApi.stacks.list(target); },
        services: (target, stack) => { requireGated("docker:read"); return dockerApi.stacks.services(target, stack); },
        action: (target, stack, action) => {
          requireGated("docker:manage");
          return dockerApi.stacks.action(target, stack, action);
        },
        update: (target, stack) => { requireGated("docker:manage"); return dockerApi.stacks.update(target, stack); },
      },
      logs: {
        start: (target, containerId, tail) => {
          requireGated("docker:read");
          return dockerApi.logs.start(target, containerId, tail);
        },
        startStack: (target, stack, tail) => {
          requireGated("docker:read");
          return dockerApi.logs.startStack(target, stack, tail);
        },
        stop: (streamId) => { requireGated("docker:read"); return dockerApi.logs.stop(streamId); },
        on: (streamId, cb) => { requireGated("docker:read"); return dockerApi.logs.on(streamId, cb); },
      },
      system: {
        prune: (target) => { requireGated("docker:manage"); return dockerApi.system.prune(target); },
        engine: (target) => { requireGated("docker:read"); return dockerApi.system.engine(target); },
        selectEngine: (target, engine) => { requireGated("docker:read"); dockerApi.system.selectEngine(target, engine); },
      },
      // Nav-switching is the caller's job, not this primitive's.
      exec: {
        open: async (target, containerId, containerName) => {
          requireGated("docker:manage");
          if (target.isRemote) return dockerApi.exec.open(target, containerId, containerName);
          return openLocalShellLineTab(
            target.localShell ?? undefined,
            dockerExecLabel(containerId, containerName),
            `docker exec -it ${containerId} sh`,
          );
        },
      },
    },

    kubernetes: {
      exec: {
        open: async (sessionId, pod) => {
          requireGated("host:exec");
          const session = mainSessionStore.getState().sessions.find((s) => s.id === sessionId);
          if (session?.type === "ssh") return openKubernetesExec(sessionId, pod);
          if (session?.type !== "local") throw new Error(`session "${sessionId}" cannot run kubectl`);
          return openLocalShellLineTab(session.localShell, kubernetesExecLabel(pod), kubectlShellLine(pod));
        },
      },
    },

    ports: {
      reach: async (req) => {
        requireGated("ports:forward");
        const result = await resolvePort(
          {
            getState: (sessionId) => getPfState(sessionId),
            openTunnel: (o) => openPfTunnel(o),
          },
          req,
        );
        if (req.action === "browser") {
          await openUrl(result.address);
        } else {
          await writeClipboard(result.address);
          useNotificationStore.getState().addToast({
            source: pluginSource(manifest),
            type: "toast",
            message: i18n.t("portForwarding.reach.copied", { address: result.address }),
            severity: "info",
            duration: 2500,
          });
        }
        return result;
      },
    },

    lifecycle: {
      onConnectionEstablished(cb) {
        ensureLifecycleSetup();
        _onConnectionEstablished.add(cb);
        return () => _onConnectionEstablished.delete(cb);
      },
      onConnectionClosed(cb) {
        ensureLifecycleSetup();
        _onConnectionClosed.add(cb);
        return () => _onConnectionClosed.delete(cb);
      },
      onSessionActivated(cb) {
        ensureLifecycleSetup();
        _onSessionActivated.add(cb);
        return () => _onSessionActivated.delete(cb);
      },
      onSettingsChanged(cb) {
        if (!_settingsListeners.has(id)) _settingsListeners.set(id, new Set());
        _settingsListeners.get(id)!.add(cb);
        return () => _settingsListeners.get(id)?.delete(cb);
      },
      onBeforeQuit: addQuitHook,
      waitForLoginSync: whenLoginSyncSettled,
    },

    sync: {
      async getBlob(key) {
        requirePerm(manifest, "sync:read");
        const raw = await storageGet<string>(id, `__sync__${key}`);
        return raw ? base64ToBytes(raw) : null;
      },
      async setBlob(key, data) {
        requirePerm(manifest, "sync:write");
        if (data.length > 1024 * 1024) throw new Error("PluginStorageError: blob exceeds 1MB limit");
        await storageSet(id, `__sync__${key}`, bytesToBase64(data));
      },
      onRemoteChange(key, cb) {
        requirePerm(manifest, "sync:read");
        let lastKnownRaw: string | null | undefined;
        storageGet<string>(id, `__sync__${key}`).then((v) => { lastKnownRaw = v; }).catch(() => {});

        const unsub = onSyncStateChange(async () => {
          const { status } = getSyncState();
          if (status !== "success" && status !== "partial") return;
          try {
            const current = await storageGet<string>(id, `__sync__${key}`);
            if (current !== lastKnownRaw) {
              lastKnownRaw = current;
              if (current) cb(base64ToBytes(current));
            }
          } catch {}
        });
        return unsub;
      },
      async triggerReload(storeKey) {
        requirePerm(manifest, "sync:read");
        const reload = RELOADABLE_STORES[storeKey];
        if (reload) {
          await reload();
        } else {
          console.warn(`[plugin:${id}] triggerReload: unknown store key "${storeKey}"`);
        }
      },

      async exportState(encKey, deviceId) {
        requirePerm(manifest, "sync:write");
        await writeFilteredSettings();
        const blob: number[] = await invoke("backup_export", {
          encKey: hexToBytes(encKey),
          accountId: "gist-sync",
          deviceId,
          // Strip cloud-off objects (and their secrets) from third-party sync
          // destinations too, mirroring the built-in server push (issue #47),
          // and withhold the same config files (issue #42) — the plugin path's
          // own theme.json rule, since this destination has no settings-bundle
          // theme route (see importStates below).
          excludedIds: getExcludedObjectIds(),
          skipFiles: getPluginSkippedSyncFiles(),
        });
        return bytesToBase64(blob);
      },

      async importStates(encKey, blobs) {
        requirePerm(manifest, "sync:write");
        const encKeyBytes = hexToBytes(encKey);
        const opened: Array<{ deviceId: string | null; remote: BlobPayload }> = [];

        let bestThemeRaw = null as string | null;
        let bestThemeUpdatedAt = null as string | null;
        const excludedIds = getExcludedObjectIds();
        const failed = await forEachRemoteBlob(blobs.map((b64, i) => ({ b64, i })), ({ i }) => `gist blob ${i + 1}`, async ({ b64 }) => {
          const bytes = base64ToByteArray(b64);
          const remote = await openRemoteBlob([encKeyBytes], bytes, excludedIds);
          opened.push({ deviceId: blobDeviceId(bytes), remote });

          const themeRaw = remote.files["theme.json"];
          if (themeRaw) {
            try {
              const { updatedAt } = JSON.parse(themeRaw) as { updatedAt?: string };
              if (updatedAt && (!bestThemeUpdatedAt || updatedAt > bestThemeUpdatedAt)) {
                bestThemeUpdatedAt = updatedAt;
                bestThemeRaw = themeRaw;
              }
            } catch {}
          }
        });
        if (failed.length > 0) {
          appLog.warn(`[plugin:${id}] sync.importStates: skipped ${failed.length} of ${blobs.length} device blob(s) that could not be read`);
          // Nothing readable is most likely a wrong key: surface it rather than report success.
          if (failed.length === blobs.length) throw failed[0].error;
        }

        await updateLocalState((local) => mergeRemotesInto(local, opened.map(({ remote }) => remote)));
        for (const { deviceId, remote } of opened) if (deviceId) notifyRemotePayloadMerged(deviceId, remote);

        // Inbound half of what getPluginSkippedSyncFiles enforces outbound: a
        // device that opted themes out of sync must not have them overwritten
        // by an incoming blob either. The domain toggle is the whole decision
        // here — theme.json carries no per-key leaf (see themeStore's
        // ThemeDiskState), so `location` cannot arrive through this wire.
        if (bestThemeRaw && useSyncPrefsStore.getState().isDomainSynced("themes")) {
          try {
            const localRaw = await invoke<string | null>("theme_load");
            let apply = true;
            if (localRaw) {
              const { updatedAt: localTs } = JSON.parse(localRaw) as { updatedAt?: string };
              if (localTs && localTs >= bestThemeUpdatedAt!) apply = false;
            }
            if (apply) {
              await invoke("theme_save", { state: bestThemeRaw });
              await useThemeStore.getState().loadFromDisk();
            }
          } catch {}
        }

        for (const reload of Object.values(RELOADABLE_STORES)) {
          await reload();
        }
        reconcilePluginsAfterMerge();
        return { unreadable: failed.map((f) => f.source.i) };
      },
    },

    plugins: {
      expose(publicApi) {
        if (!whileActive("plugins.expose")) return;
        _exposedApis.set(id, publicApi);
      },
      getApi(pluginId) {
        return _exposedApis.get(pluginId) ?? null;
      },

      // Inventory and lifecycle, distinct from expose/getApi above: gated on
      // "plugins:manage" and lifecycle-guarded like settings.* — a plugin
      // granted the permission and later disabled must not still be able to
      // install one from a timer it retained. All eleven share the same
      // guard-then-delegate shape, so they're built off one helper rather
      // than repeating requireGated + whileActive eleven times.
      list: guardedPluginCall("list", [] as PluginView[], listPlugins),
      install: guardedPluginCall("install", { ok: false, error: inactiveError(id) } as DomainResult<PluginView>, installPlugin),
      uninstall: guardedPluginCall("uninstall", { ok: false, error: inactiveError(id) } as DomainResult<{ id: string }>, uninstallPlugin),
      setEnabled: guardedPluginCall("setEnabled", { ok: false, error: inactiveError(id) } as DomainResult<PluginView>, setPluginEnabled),
      update: guardedPluginCall("update", { ok: false, error: inactiveError(id) } as DomainResult<PluginView>, updatePlugin),
      config: guardedPluginCall("config", { ok: false, error: inactiveError(id) } as DomainResult<Record<string, unknown>>, readPluginConfig),
      configure: guardedPluginCall("configure", { ok: false, error: inactiveError(id) } as DomainResult<{ key: string; effective: unknown }>, writePluginConfig),
      sources: guardedPluginCall("sources", [] as SourceView[], listSources),
      search: guardedPluginCall("search", [] as MarketplacePlugin[], searchCatalog),
      addSource: guardedPluginCall("addSource", { ok: false, error: inactiveError(id) } as DomainResult<SourceView>, addSource),
      removeSource: guardedPluginCall("removeSource", { ok: false, error: inactiveError(id) } as DomainResult<{ id: string }>, removeSource),
    },

    importExport: {
      async export(opts) {
        requireGated("importexport:read");
        if (!whileActive("importExport.export")) return { ok: false, error: inactiveError(id) };
        return exportObjects(opts);
      },
      async import(opts) {
        requireGated("importexport:write");
        if (!whileActive("importExport.import")) return { ok: false, error: inactiveError(id) };
        return importObjects(opts);
      },
      async sshConfigSync() {
        requireGated("importexport:write");
        if (!whileActive("importExport.sshConfigSync")) return { ok: false, error: inactiveError(id) };
        return sshConfigSyncNow();
      },
    },

    databases: {
      list() {
        requireGated("database:read");
        return databasesApi.list();
      },
      schema(sessionId, database) {
        requireGated("database:read");
        return databasesApi.schema(sessionId, database);
      },
      databases(sessionId) {
        requireGated("database:read");
        return databasesApi.databases(sessionId);
      },
      query(sessionId, sql, rowLimit, database) {
        requireGated("database:query");
        return databasesApi.query(sessionId, sql, rowLimit, database);
      },
      export(sessionId, source, format, database) {
        requireGated("database:query");
        return databasesApi.export(sessionId, source, format, database);
      },
      whenConnected(sessionId, timeoutMs) {
        requireGated("database:read");
        return databasesApi.whenConnected(sessionId, timeoutMs);
      },
      cancel(sessionId) {
        requireGated("database:query");
        return databasesApi.cancel(sessionId);
      },
      draft(sessionId, sql, mode, options) {
        requireGated("database:query");
        return databasesApi.draft(sessionId, sql, mode, options);
      },
      tabs(sessionId) {
        requireGated("database:read");
        return databasesApi.tabs(sessionId);
      },
      stageChanges(sessionId, changes) {
        requireGated("database:query");
        return databasesApi.stageChanges(sessionId, changes);
      },
    },

    mcp: {
      registerTools(tools) {
        requireGated("mcp:contribute");
        // An async continuation in a disabled plugin would otherwise re-register
        // tools that setPluginActive(false) already cleared, with nothing left
        // to clear them again.
        if (!whileActive("mcp.registerTools")) return () => {};
        return registerContributions(id, tools);
      },
    },
  };

  return api;
}

/** Host-internal consumers (the MCP server) need a PluginAPI without being
 *  plugins. Kept as a named export rather than letting a caller synthesize a
 *  manifest, so every non-plugin consumer is greppable. */
export function createHostPluginAPI(id: string, permissions: string[]): PluginAPI {
  if (isValidPluginId(id)) {
    throw new Error(`createHostPluginAPI id ${JSON.stringify(id)} is a legal plugin id; a real plugin could claim it and inherit the host's whileActive bypass`);
  }
  _hostApiIds.add(id);
  return createPluginAPI({ id, name: id, version: "0.0.0", permissions });
}

// ─── Registry ─────────────────────────────────────────────────────────────

interface PluginEntry {
  manifest: PluginManifest;
  register: PluginRegisterFn;
  cleanup: (() => void) | void;
  active: boolean;
  /** Load provenance, NOT an authorization input — permissions gate on the manifest
   *  plus install-time consent. See requireGated for where a wall would go. */
  trusted: boolean;
  api: ReturnType<typeof createPluginAPI>;
  css?: string;
}

const _registry = new Map<string, PluginEntry>();

/** Ids whose register() is currently running — present in _registry but not yet
 *  loaded. See loadPlugin for why the entry has to exist that early. */
const _loading = new Set<string>();

/** @param css Injected before register() only while active; re-injected on reactivation, removed on every
 *  teardown path. */
export function loadPlugin(
  manifest: PluginManifest,
  register: PluginRegisterFn,
  active = true,
  trusted = false,
  css?: string,
): void {
  // Before anything is keyed by this id — registry entry, storage namespace,
  // keychain prefix, contributed-id prefixes. Every loader wraps this in a
  // try/catch that warns and skips, so a malformed id costs that one plugin.
  assertValidPluginId(manifest.id);
  if (isRetiredPlugin(manifest.id)) throw new Error(`Plugin "${manifest.id}" is retired`);
  if (_registry.has(manifest.id)) {
    console.warn(`[plugin-runtime] Plugin "${manifest.id}" already loaded — skipping`);
    return;
  }
  const api = createPluginAPI(manifest);
  if (manifest.contributes?.configuration) {
    void populateDefaults(manifest.id, manifest.contributes.configuration);
  }
  const entry: PluginEntry = { manifest, register, cleanup: undefined, active, trusted, api, css };
  // The entry has to exist before register() runs — re-entrant API calls resolve
  // through it (api.plugins.isActive() is _registry.get(id).active). But "has an
  // entry" is not "is loaded": until register() returns, the plugin has no cleanup
  // and may still throw and be rolled back. _loading keeps it out of introspection
  // for exactly that window, so nothing can observe it as a loaded plugin.
  _registry.set(manifest.id, entry);
  _loading.add(manifest.id);
  if (active && css) injectPluginStyle(manifest.id, css);
  try {
    entry.cleanup = register(api);
  } catch (e) {
    // register() may have registered several contributions before throwing. Roll
    // every one of them back — same teardown as unloadPlugin — so a plugin that
    // fails partway through never ends up half-loaded: live contributions with no
    // registry entry, or a registry entry reported as loaded with cleanup: undefined.
    entry.cleanup?.();
    usePluginStore.getState().unregisterAll(manifest.id);
    useUIContributionStore.getState().unregisterPlugin(manifest.id);
    useNotificationStore.getState().dismissAllForPlugin(manifest.id);
    usePluginStateStore.getState().clearPlugin(manifest.id);
    clearPluginKeybindings(manifest.id);
    clearPluginDockedWidths(manifest.id);
    clearContributions(manifest.id);
    removePluginStyle(manifest.id);
    _exposedApis.delete(manifest.id);
    _contributedIds.delete(manifest.id);
    _settingsListeners.delete(manifest.id);
    _registry.delete(manifest.id);
    throw e;
  } finally {
    _loading.delete(manifest.id);
  }
  console.info(`[plugin-runtime] Loaded plugin "${manifest.id}" v${manifest.version} (active=${active}, trusted=${trusted})`);
  // register() has to run even when the plugin is disabled — that is how imperative
  // contributions meant to outlive a disable (e.g. a settings page) get registered.
  // Everything else it published is exactly what a disable toggle tears down, so
  // apply that same teardown here: without it a disabled plugin re-leaks its exposed
  // API, stylesheet, right-panel section, published state and keybindings on every
  // boot, since all loaders pass the user's override straight through as `active`.
  if (!active) setPluginActive(manifest.id, false);
}

/**
 * Toggle a plugin's active state without fully unloading it.
 * Tears down the plugin's contributions via its cleanup, then re-runs register()
 * only when activating — so a disabled plugin's UI (right-panel sections, hooks,
 * etc.) actually stays gone. Plugins that need certain contributions to survive
 * while disabled (e.g. a settings page) register those imperatively and leave them
 * out of their cleanup; register() re-fires on activation with isActive() === true.
 */
export function setPluginActive(pluginId: string, active: boolean): void {
  const entry = _registry.get(pluginId);
  if (!entry) return;
  entry.cleanup?.();
  entry.cleanup = undefined;
  clearPluginKeybindings(pluginId);
  entry.active = active;
  if (active) {
    if (entry.css) injectPluginStyle(pluginId, entry.css);
    entry.cleanup = entry.register(entry.api);
  } else {
    useNotificationStore.getState().dismissAllForPlugin(pluginId);
    usePluginStateStore.getState().clearPlugin(pluginId);
    removePluginStyle(pluginId);
    // A disabled plugin's exposed API is a live, side-effecting callable
    // (unlike e.g. a settings page registration) — it must not stay reachable
    // while disabled. register() re-populates it via api.plugins.expose() on
    // reactivation, same as it re-registers other imperative contributions.
    _exposedApis.delete(pluginId);
    // The contribution ledger deliberately survives a disable: contributions meant
    // to outlive it (a settings page registered imperatively and left out of
    // cleanup) are still live, and the plugin must stay able to unregister them.
    // Separate registry from the ledger above: MCP tool contributions do NOT survive a disable.
    clearContributions(pluginId);
  }
  console.info(`[plugin-runtime] Plugin "${pluginId}" set active=${active}`);
}

export function unloadPlugin(pluginId: string): void {
  const entry = _registry.get(pluginId);
  if (!entry) return;
  entry.cleanup?.();
  usePluginStore.getState().unregisterAll(pluginId);
  useUIContributionStore.getState().unregisterPlugin(pluginId);
  useNotificationStore.getState().dismissAllForPlugin(pluginId);
  usePluginStateStore.getState().clearPlugin(pluginId);
  clearPluginKeybindings(pluginId);
  clearPluginDockedWidths(pluginId);
  clearContributions(pluginId);
  removePluginStyle(pluginId);
  _exposedApis.delete(pluginId);
  _resourceDisposers.get(pluginId)?.();
  _resourceDisposers.delete(pluginId);
  _contributedIds.delete(pluginId);
  _settingsListeners.delete(pluginId);
  _registry.delete(pluginId);
  console.info(`[plugin-runtime] Unloaded plugin "${pluginId}"`);
}

export function unloadAll(): void {
  for (const id of _registry.keys()) unloadPlugin(id);
}

export function getLoadedPlugins(): PluginManifest[] {
  return [..._registry.values()]
    .filter((e) => !_loading.has(e.manifest.id))
    .map((e) => e.manifest);
}

export function isPluginActive(pluginId: string): boolean {
  return _registry.get(pluginId)?.active ?? false;
}

export const loadedPluginSource: LoadedPluginSource = {
  loaded: getLoadedPlugins,
  isActive: isPluginActive,
  exposed: getExposedApi,
};

/** Read a plugin's storage value — for use by trusted UI code (e.g. auto-generated settings). */
export function pluginStorageGet<T>(pluginId: string, key: string): Promise<T | null> {
  return storageGet<T>(pluginId, key);
}

/** Write a plugin's storage value — for use by trusted UI code (e.g. auto-generated settings). */
export function pluginStorageSet<T>(pluginId: string, key: string, value: T): Promise<void> {
  return storageSet<T>(pluginId, key, value);
}

export const pluginStorageGetStrict = storageGetStrict;

export function pluginStorageClear(pluginId: string): Promise<void> {
  return invoke("plugin_storage_clear", { pluginId });
}

/** Read a plugin's exposed public API (via `api.plugins.expose`) — for use by
 *  trusted host UI that needs to call into a built-in plugin without importing
 *  its module. Returns null if the plugin hasn't exposed anything. */
export function getExposedApi(pluginId: string): unknown | null {
  return _exposedApis.get(pluginId) ?? null;
}
