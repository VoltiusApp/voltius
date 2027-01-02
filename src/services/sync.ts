import { invoke } from "@/lib/invoke";
import i18n from "@/i18n";
import { logFailure } from "@/lib/logger";
import { createSerialQueue } from "@/lib/serialQueue";
import { forgetMergedRemoteBlobs, settledBlobs } from "@/services/settledBlobs";
import { remoteSources, type RemoteSourceFailure } from "@/services/remoteSources";
import { useSubscriptionStore, type LoadSource } from "@/stores/subscriptionStore";
import { currentJwt, getServerUrl, refreshAccessToken } from "@/services/authTokens";
import { fetchAuthRateLimited } from "@/services/authFetch";
import { getVaultKey, unlockVaultIfNeeded } from "@/services/vault";
import { isServerMode } from "@/services/account";
import { buildUserDataBundle, mergeUserDataBundle, applyUserDataBundle } from "@/services/user-data/registry";
import type { UserDataBundle } from "@/services/user-data/formats";
import { useConnectionStore } from "@/stores/connectionStore";
import { useIdentityStore } from "@/stores/identityStore";
import { useKeyStore } from "@/stores/keyStore";
import { usePluginRegistryStore } from "@/stores/pluginRegistryStore";
import { useFolderStore } from "@/stores/folderStore";
import { useTeamStore, type Team } from "@/stores/teamStore";
import { useEnrollmentStore } from "@/stores/enrollmentStore";
import { setTeamsLoadedHook } from "@/stores/teamsLoadedHook";
import { useTeamVaultStateStore } from "@/stores/teamVaultStateStore";
import { enterExpectedCompany } from "@/services/companySignIn";
import { waitsForCompany } from "@/services/companyStanding";
import { seatTeamName } from "@/services/planDisplay";
import { useSnippetStore } from "@/stores/snippetStore";
import { useSnippetFolderStore } from "@/stores/snippetFolderStore";
import { useFavoriteCommandStore } from "@/stores/favoriteCommandStore";
import { usePortForwardingStore } from "@/stores/portForwardingStore";
import { useSyncedPluginStore } from "@/stores/syncedPluginStore";
import { useSecretsRevisionStore } from "@/stores/secretsRevisionStore";
import { entitiesDiffer, mergeEntities, mergeSecrets, secretsDiffer, type MergeOptions, type TimestampedEntity } from "@/services/crdt";
import { filterRemoteExcluded, filterSecrets, collectExcludedIds, type SecretMaps } from "./syncExclusion";
import { deviceScopedSecretIds } from "@/services/deviceScopedSecrets";
import { LAN_GROUP_FILE, LAN_GROUP_SECRET_PREFIX } from "@/services/lanGroupFiles";
import { filterIncoming, filterOutgoing, restoreLocal } from "@/services/user-data/syncFilter";
import { useSyncPrefsStore } from "@/stores/syncPrefsStore";
import { usePolicyStore } from "@/stores/policyStore";
import { useVaultKeysStore } from "@/stores/vaultKeysStore";
import { buildDecryptKeyCandidates } from "@/services/vaultKeyCandidates";
import { publishMyPublicKey } from "@/services/multiplayerService";
import { initTeamVaultKey, revalidateCachedTeamKeys } from "@/services/teamVaultSync";
import { onTeamLogin } from "@/services/teamDataManager";
import { handleMembershipChangedEvent, parseMembershipChangedEvent } from "@/services/teamMembershipEvents";
import * as teamService from "@/services/teamService";
import { SseDataLineParser } from "@/services/realtimeSseEvents";
import { connectNativeSse } from "@/services/nativeSseStream";
import { cancelTeamVaultCatchUp, catchUpTeamVaults, forgetTeamDataSeen } from "@/services/teamVaultCatchUp";
import { RECONCILE_MS, SSE_RETRY_GATEWAY_MAX_MS, jittered, sseRetryDelay } from "@/services/syncRetry";
import { isProxyAnswer, isUnreachable, reachableFetch } from "@/services/reachability";
import { createWakeableSleeps } from "@/lib/wakeableSleep";
import { onForeground, onNetworkBack } from "@/lib/networkSignals";
import { useCrossDeviceSessionsStore } from "@/stores/crossDeviceSessionsStore";
import { parseUsingEvent } from "@/services/presenceEvent";
import { bytesToBase64, base64ToByteArray } from "@/services/teamVaultSyncCore";
import { applyRemoteSshConfigState } from "@/services/sshConfig/state";
import { getPlatformSync, localSyncContext } from "@/utils/platform";

export interface BlobPayload {
  files: Record<string, string>;
  secrets: Record<string, string>;
  /** Per-secret last-write timestamps; a key here but not in `secrets` is a deletion tombstone. */
  secret_clocks?: Record<string, string>;
}

interface DeviceInfo {
  device_id: string;
  metadata: Record<string, unknown>;
  updated_at: string;
}

/** Must mirror ENTITY_FILES in src-tauri/src/commands/sync.rs. */
export const ENTITY_FILES = [
  "connections.json",
  "identities.json",
  "ssh_keys.json",
  "folders.json",
  "snippets.json",
  "snippet_folders.json",
  "port_forwarding_rules.json",
  LAN_GROUP_FILE,
  "favorite_commands.json",
  "synced_plugins.json",
] as const;

export type SyncStatus = "idle" | "syncing" | "success" | "partial" | "error" | "offline";

// ─── Sync state (module-level, not a store) ──────────────────────────────────

let _status: SyncStatus = "idle";
let _syncInFlight = false;
// A sync stays in flight at least this long, so calls just after it run once more; the status does not wait for it.
const SYNC_HOLD_MS = 600;
let _lastSync: Date | null = null;
let _error: string | null = null;
// Set while the session's local data is being swapped out: a late sync step must not write into the next account's files.
let _halted = false;

function assertNotHalted(): void {
  if (_halted) throw new Error("Sync is halted");
}
let _cloudActive = false;
let _blobSizeBytes: number | null = null;
// A local change, or the launch sync, that an unreachable server left undone.
let _pushOwed = false;
let _loginSyncOwed = false;
// Asked for while a sync ran; runs once that sync succeeds. A failed sync is retried instead.
let _syncOwed = false;
/** A `snapshot_before` push that failed: the next push carries the marker. */
let _snapshotBeforeOwed = false;
const syncIdle = createListeners<[]>();
let _retryTimer: ReturnType<typeof setTimeout> | null = null;
let _failedSyncs = 0;
const _listeners = new Set<() => void>();

export function getSyncState() {
  return { status: _status, lastSync: _lastSync, error: _error, cloudActive: _cloudActive, blobSizeBytes: _blobSizeBytes };
}

export function onSyncStateChange(fn: () => void): () => void {
  _listeners.add(fn);
  return () => { _listeners.delete(fn); };
}

function setState(status: SyncStatus, error?: string) {
  _status = status;
  _error = error ?? null;
  if (status === "success" || status === "partial") _lastSync = new Date();
  _listeners.forEach((fn) => fn());
}

/** A sync that finished: partial while any remote device's latest blob is still unmerged. */
function setSynced(): void {
  const failing = remoteSources.failing().length;
  if (failing === 0) setState("success");
  else setState("partial", i18n.t("layout.sync.status.partialDetail", { count: failing }));
}

function reportFailure(e: unknown): void {
  const msg = e instanceof Error ? e.message : String(e);
  if (!isUnreachable(e)) {
    setState("error", msg);
    return;
  }
  setState("offline", msg);
  _doubtStream?.(e);
}

async function applyRemoteSettings(remotePayload: BlobPayload): Promise<void> {
  try {
    const remoteRaw = remotePayload.files["settings.json"];
    if (!remoteRaw) return;
    const remote = JSON.parse(remoteRaw) as UserDataBundle;
    if (remote.type !== "voltius-user-data") return;
    // Live stores, not settings.json: that file lags until the push that follows this pull.
    const { merged, updatedKeys } = mergeUserDataBundle(outgoingSettings(), filterIncoming(remote));
    if (updatedKeys.length === 0) return;
    assertNotHalted();
    await invoke("settings_save", { state: JSON.stringify(merged) });
    // settings.json keeps the merge result; the stores get this device's
    // held-back values back on top of it. Writing the restored bundle to disk
    // would put held-back values in the file backup_export uploads.
    await applyUserDataBundle(restoreLocal(merged), updatedKeys, { remote: true });
  } catch {}
}

function applyRemoteLiveSessions(remoteDeviceId: string, remotePayload: BlobPayload): void {
  try {
    const raw = remotePayload.files["live_sessions.json"];
    if (!raw) return;
    const doc = JSON.parse(raw) as { deviceId?: string };
    // The manifest names its publisher; a blob restored onto a different
    // device could carry a stale foreign manifest — only trust a match.
    if (doc?.deviceId !== remoteDeviceId) return;
    useCrossDeviceSessionsStore.getState().ingestManifest(doc);
  } catch {}
}

// ─── Helpers ─────────────────────────────────────────────────────────────────

export { getServerUrl };

const SEAT_REFRESH_DEBOUNCE_MS = 1_000;
const PLAN_END_CONFIRM_MS = 2_000;
// Spreads a whole team's refreshes so one office IP stays under the per-IP auth limit.
const SEAT_REFRESH_JITTER_MS = 3_000;
let seatRefreshTimer: ReturnType<typeof setTimeout> | null = null;
let pendingSeatName: string | null = null;

function scheduleSeatRefresh(): void {
  const { seatTeam } = useSubscriptionStore.getState();
  pendingSeatName ??= seatTeamName(useTeamStore.getState().teams, seatTeam);
  if (seatRefreshTimer) clearTimeout(seatRefreshTimer);
  seatRefreshTimer = setTimeout(() => {
    seatRefreshTimer = null;
    tryRefreshJwt().catch(logFailure("seat change: tryRefreshJwt"));
  }, SEAT_REFRESH_DEBOUNCE_MS + Math.floor(Math.random() * SEAT_REFRESH_JITTER_MS));
}

/** Try to refresh the access token using the stored refresh_token. Returns new JWT or null. */
async function tryRefreshJwt(): Promise<string | null> {
  const before = useSubscriptionStore.getState();
  const lostSeatName = seatTeamName(useTeamStore.getState().teams, before.seatTeam) ?? pendingSeatName;
  pendingSeatName = null;
  const outcome = await refreshAccessToken({ fetchImpl: reachableFetch });
  if (typeof outcome === "string") return null;
  const jwt_token = outcome.jwt;

  const wasProBefore = useSubscriptionStore.getState().isPro;
  const wasTeamsBefore = useSubscriptionStore.getState().isTeams;
  const wasTierBefore = useSubscriptionStore.getState().tier;
  const loadSubscription = () =>
    useSubscriptionStore.getState().load().catch((e: unknown): LoadSource => {
      logFailure("subscription load")(e);
      return "cleared";
    });
  let source = await loadSubscription();
  let planEnded = false;
  if (wasProBefore && !useSubscriptionStore.getState().isPro) {
    // A keychain miss right after the refresh reads as free; only a JWT that still says free twice is a real downgrade.
    await new Promise((resolve) => setTimeout(resolve, PLAN_END_CONFIRM_MS));
    const firstFromJwt = source === "jwt";
    source = await loadSubscription();
    planEnded = firstFromJwt && source === "jwt" && !useSubscriptionStore.getState().isPro;
  }
  const isTeamsNow = useSubscriptionStore.getState().isTeams;
  if (useSubscriptionStore.getState().tier !== wasTierBefore) {
    const { useTeamStore } = await import("@/stores/teamStore");
    void useTeamStore.getState().loadTeams().catch(logFailure("teams reload after tier change"));
  }

  if (planEnded) {
    const { APP_SOURCE, useNotificationStore } = await import("@/stores/notificationStore");
    const { useUIStore } = await import("@/stores/uiStore");
    useNotificationStore.getState().addToast({
      source: APP_SOURCE,
      type: "toast",
      message: before.seatTeam && lostSeatName
        ? i18n.t("common.toast.seatEnded", { team: lostSeatName, context: localSyncContext(getPlatformSync()) })
        : i18n.t("common.toast.proSubscriptionEnded", { context: localSyncContext(getPlatformSync()) }),
      severity: "warning",
      duration: 0,
      action: {
        label: i18n.t("common.toast.managePlan"),
        onClick: () => useUIStore.getState().openSettings("account"),
      },
    });
  }

  // Subscription restored to teams — retry any vaults that were blocked on 402
  if (!wasTeamsBefore && isTeamsNow) {
    const { useTeamVaultStateStore } = await import("@/stores/teamVaultStateStore");
    const { useTeamStore } = await import("@/stores/teamStore");
    const { fetchTeamData } = await import("@/services/teamVaultSync");
    const { statusByTeamId } = useTeamVaultStateStore.getState();
    const teams = useTeamStore.getState().teams;
    for (const team of teams) {
      if (statusByTeamId[team.id] === "payment_required") {
        fetchTeamData(team.id).catch(logFailure(`retry payment-blocked vault team=${team.id}`));
      }
    }
  }

  return jwt_token;
}

function isPaymentRequired(error: unknown): boolean {
  return error instanceof Error && (error.message.includes("402") || error.message.includes("Payment Required"));
}

// Free-tier accounts have no personal blob: a login only sets up the teams they belong to.
async function setUpTeamsOnly(): Promise<boolean> {
  if (!(await loadTeamsForCurrentUser())) return false;
  await completeTeamLoginSetup();
  setState("success");
  return true;
}

async function loadTeamsForCurrentUser(): Promise<boolean> {
  await enterExpectedCompany().catch(logFailure("enter the company's team"));
  await useTeamStore.getState().loadTeams().catch(logFailure("loadTeams"));
  return useTeamStore.getState().teams.length > 0;
}

/**
 * fetch() wrapper that proactively refreshes the JWT before expiry and backs off
 * on 429. Re-exported from here because `connectionPresence` imports it by this
 * name; the implementation is the shared one in `authFetch`.
 */
export function fetchWithAuth(url: string, init: RequestInit): Promise<Response> {
  return fetchAuthRateLimited(url, init, reachableFetch);
}

let _deviceId: string | null = null;

/**
 * Returns a stable device ID that persists across app restarts.
 *
 * Uses localStorage so the ID survives process restarts (unlike sessionStorage,
 * which generated a new UUID on every launch and accumulated orphaned blobs on
 * the server). The SSE self-push filter still works correctly for the common
 * single-instance case. In the rare scenario of two simultaneous instances they
 * share the ID, which means one won't receive live SSE nudges from itself — a
 * minor degradation that's acceptable vs. unbounded blob accumulation.
 */
export async function getDeviceId(): Promise<string> {
  if (_deviceId) return _deviceId;
  let id = localStorage.getItem("voltius.device_id");
  if (!id) {
    id = crypto.randomUUID();
    localStorage.setItem("voltius.device_id", id);
  }
  _deviceId = id;
  return id;
}

async function getEncKey(): Promise<number[]> {
  const key = getVaultKey();
  if (!key) throw new Error(i18n.t("common.error.vaultLocked"));
  return key;
}

/** Thrown when a sync blob can't be decrypted with any of the keys tried. */
export class BlobDecryptError extends Error {
  constructor() {
    super("Sync blob could not be decrypted with any available key");
    this.name = "BlobDecryptError";
  }
}

class BlobFetchError extends Error {
  constructor(readonly status: number | null, readonly underlying: unknown) {
    super(status ? `Sync blob download failed: HTTP ${status}` : "Sync blob download failed");
    this.name = "BlobFetchError";
  }
}

function sourceFailure(e: unknown): [RemoteSourceFailure, number | null] {
  if (e instanceof BlobFetchError) return ["unavailable", e.status];
  if (e instanceof BlobDecryptError) return ["undecryptable", null];
  return ["unreadable", null];
}

/**
 * Decrypt a sync blob, trying every vault key the session holds (active vault key,
 * then kek, then dek). Recovers blobs written by devices on the *other* key during
 * the kek/dek split.
 *
 * Coverage is limited to the keys actually present: getVaultKey() always, plus kek
 * and dek when vaultKeysStore is populated (set by interactive login and — once it
 * adopts dek — autoLogin). A bare autoLogin session before that holds only one key.
 */
export function sessionBlobKeys(): number[][] {
  const { kek, dek } = useVaultKeysStore.getState();
  return buildDecryptKeyCandidates(getVaultKey(), kek, dek);
}

/**
 * Throws BlobDecryptError only if no key works.
 *
 * Only an AEAD/wrong-key failure ("Decryption failed …") advances to the next key.
 * A structural error (bad length, malformed blob, or corrupt JSON after a successful
 * decrypt) is re-thrown immediately — that is real corruption, not a key mismatch,
 * and trying other keys would only mask it.
 */
export async function decryptBlob(candidates: number[][], blobBytes: number[]): Promise<BlobPayload> {
  for (const encKey of candidates) {
    try {
      return await invoke<BlobPayload>("backup_decrypt", { encKey, blob: blobBytes });
    } catch (e) {
      // Wrong key for this blob — try the next candidate. Any other failure is
      // structural corruption; re-throw so it isn't silently swallowed.
      if (String(e).includes("Decryption failed")) continue;
      throw e;
    }
  }
  throw new BlobDecryptError();
}

// ─── Team ID helpers ─────────────────────────────────────────────────────────


// ─── Core sync operations ────────────────────────────────────────────────────

/**
 * Ids of every entity object that must not participate in sync — individually
 * excluded, or belonging to a sync-disabled type — plus deviceScopedSecretIds.
 * Used to filter both the outbound blob (`backup_export`) and inbound remote
 * payloads (pull merge).
 *
 * Exported so non-server sync destinations (e.g. the gist-sync plugin export
 * path, issue #47) apply the same exclusion filter as the built-in server sync.
 */
export function getExcludedObjectIds(): string[] {
  const prefs = useSyncPrefsStore.getState();
  const ids = collectExcludedIds(
    [
      { type: "connection", ids: useConnectionStore.getState().connections.map((c) => c.id) },
      { type: "identity", ids: useIdentityStore.getState().identities.map((i) => i.id) },
      { type: "key", ids: useKeyStore.getState().keys.map((k) => k.id) },
      {
        type: "folder",
        // Snippet folders ride the `folder` type deliberately: useFolderSync reads
        // isObjectSynced(id, "folder") for both trees, so one toggle has to
        // govern both or a snippet folder would show as held back while still
        // syncing.
        ids: [...useFolderStore.getState().folders, ...useSnippetFolderStore.getState().folders]
          .map((f) => f.id),
      },
      // Favorite commands have no switch of their own: they follow snippets.
      {
        type: "snippet",
        ids: [...useSnippetStore.getState().snippets, ...useFavoriteCommandStore.getState().favorites].map((s) => s.id),
      },
      { type: "port-forwarding-rule", ids: usePortForwardingStore.getState().rules.map((r) => r.id) },
      { type: "plugin", ids: useSyncedPluginStore.getState().entries.map((e) => e.id) },
    ],
    prefs.isObjectSynced,
    prefs.excludedIds,
  );
  return [...ids, ...deviceScopedSecretIds()];
}

/** `plugin-registry.json` duplicates `appSettings.plugins.overrides`, so every
 *  destination withholds it under the same condition — that part isn't
 *  destination-specific, unlike theme.json below. `isSettingSynced` is false
 *  whenever the whole appSettings domain is off, so this one check covers both
 *  the domain toggle and the per-key one. */
function skippedConfigFilesCore(): string[] {
  const skipped: string[] = [];
  if (!useSyncPrefsStore.getState().isSettingSynced("appSettings.plugins.overrides")) {
    skipped.push("plugin-registry.json");
  }
  return skipped;
}

/**
 * Config files that must not enter the SERVER blob this round.
 *
 * `theme.json` is always withheld here: themes travel in the settings bundle,
 * and `applyRemoteSettings` merges that bundle on pull, so a second wire would
 * be redundant and could fight the domain toggle.
 *
 * Exported for its test; plugin destinations use `getPluginSkippedSyncFiles`.
 */
export function getSkippedSyncFiles(): string[] {
  return ["theme.json", ...skippedConfigFilesCore()];
}

/**
 * Config files that must not enter a PLUGIN (third-party) blob this round.
 *
 * Unlike the server destination, plugin destinations never merge the settings
 * bundle — `theme.json` is their *only* theme route (see `importStates` in
 * runtime.ts). So it must still travel there whenever the themes domain is
 * synced, and is withheld only when the user has switched that domain off.
 * This asymmetry with `getSkippedSyncFiles` is deliberate, not a bug: it
 * exists because the two destinations don't apply the same wire for themes.
 *
 * A file-level rule is the only rule this wire can enforce, which is why
 * `themes.location` no longer rides inside theme.json (issue #163): a per-key
 * decision the plugin path cannot see is a promise it cannot keep.
 */
export function getPluginSkippedSyncFiles(): string[] {
  const skipped = skippedConfigFilesCore();
  if (!useSyncPrefsStore.getState().isDomainSynced("themes")) {
    skipped.push("theme.json");
  }
  return skipped;
}

/**
 * Ensure settings.json is current before ANY `backup_export` caller reads it.
 * Filtered: this file is both the local merge base and part of the uploaded
 * blob, so a switched-off domain has to be absent from it, not merely ignored
 * on arrival. Every `backup_export` caller (server push, plugin export) must
 * call this first — issue #47 was exactly a second caller skipping a step
 * like this one.
 */
export async function writeFilteredSettings(): Promise<void> {
  // Not swallowed: backup_export reads settings.json from disk regardless of
  // this call's outcome, so a hidden failure here would upload the
  // pre-toggle, unfiltered file. A failed sync round is strictly better than
  // uploading held-back data — let this throw and abort the round.
  assertNotHalted();
  await invoke("settings_save", { state: JSON.stringify(outgoingSettings()) });
}

/** The live settings bundle as it may leave this device. */
function outgoingSettings(): UserDataBundle {
  return filterOutgoing(buildUserDataBundle());
}

/** Vault-key-encrypted export of local data, honouring sync exclusions. */
export async function exportLocalBlob({ lanGroup = false }: { lanGroup?: boolean } = {}): Promise<number[]> {
  assertNotHalted();
  const encKey = await getEncKey();
  const [deviceId, accountId] = await Promise.all([
    getDeviceId(),
    invoke<string | null>("keychain_get", { key: "account_id" }),
  ]);
  if (!accountId) throw new Error(i18n.t("common.error.notConnectedToServer"));

  await unlockVaultIfNeeded();
  await writeFilteredSettings();

  const groupState = lanGroup ? { files: [], secretPrefixes: [] } : { files: [LAN_GROUP_FILE], secretPrefixes: [LAN_GROUP_SECRET_PREFIX] };
  return invoke<number[]>("backup_export", {
    encKey,
    accountId,
    deviceId,
    excludedIds: getExcludedObjectIds(),
    skipFiles: [...getSkippedSyncFiles(), ...groupState.files],
    skipSecretPrefixes: groupState.secretPrefixes,
  });
}

/** Export local data and upload to server. */
export async function push({ signal, snapshotBefore }: { signal?: AbortSignal; snapshotBefore?: boolean } = {}): Promise<void> {
  assertNotHalted();
  _snapshotBeforeOwed ||= !!snapshotBefore;
  const [serverUrl, deviceId] = await Promise.all([getServerUrl(), getDeviceId()]);
  if (!serverUrl) throw new Error(i18n.t("common.error.notConnectedToServer"));

  const blob = await exportLocalBlob();
  const snapshot = _snapshotBeforeOwed;

  const res = await fetchWithAuth(`${serverUrl}/v1/sync/blob`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      device_id: deviceId,
      blob: bytesToBase64(blob),
      metadata: { device_id: deviceId, synced_at: new Date().toISOString() },
      ...(snapshot ? { snapshot_before: true } : {}),
    }),
    signal,
  });

  if (!res.ok) throw new Error(i18n.t("common.error.serverError", { status: res.status }));

  if (snapshot) _snapshotBeforeOwed = false;
  _blobSizeBytes = blob.length;
}

/** List all devices that have uploaded a blob for this account. */
async function listDevices(): Promise<DeviceInfo[]> {
  const serverUrl = await getServerUrl();
  if (!serverUrl) return [];
  const res = await fetchWithAuth(`${serverUrl}/v1/sync/devices`, { method: "GET" });
  if (!res.ok) throw new Error(i18n.t("common.error.serverError", { status: res.status }));
  const { devices } = await res.json();
  return devices ?? [];
}

/** Every device's blob, with the other devices tracked for the per-device sync results. */
async function listTrackedDevices(): Promise<{ devices: DeviceInfo[]; localDeviceId: string }> {
  const [devices, localDeviceId] = await Promise.all([listDevices(), getDeviceId()]);
  remoteSources.track(devices.filter((d) => d.device_id !== localDeviceId));
  return { devices, localDeviceId };
}

/** Reload all in-memory stores from disk after a merge. */
export async function reloadAllStores(): Promise<void> {
  await Promise.all([
    useConnectionStore.getState().loadConnections(),
    useIdentityStore.getState().loadIdentities(),
    useKeyStore.getState().loadKeys(),
    usePluginRegistryStore.getState().load(),
    useFolderStore.getState().loadFolders(),
    useTeamStore.getState().loadTeams(),
    useSnippetStore.getState().loadSnippets(),
    useSnippetFolderStore.getState().loadFolders(),
    usePortForwardingStore.getState().loadRules(),
    useFavoriteCommandStore.getState().load(),
    useSyncedPluginStore.getState().load(),
  ]);
  useSecretsRevisionStore.getState().bump();
  reconcilePluginsAfterMerge();
}

export function reconcilePluginsAfterMerge(): void {
  void import("@/services/pluginSync")
    .then((m) => m.reconcileSyncedPlugins())
    .catch(logFailure("reconcile synced plugins"));
}

async function settleVault(): Promise<void> {
  try {
    const { settleVaultOnDek } = await import("@/services/account");
    await settleVaultOnDek();
  } catch (e) {
    logFailure("settle vault on dek")(e);
  }
}

async function completeTeamLoginSetup(): Promise<void> {
  // Register the public key even for users with no linked vaults, so it is
  // already there when they're added to a team. publishMyPublicKey still
  // refuses on an unproven vault key (#228).
  try {
    await publishMyPublicKey();
  } catch { /* best-effort */ }

  // Owners/managers: re-distribute key to ALL current members (idempotent).
  const teamIds = useTeamStore.getState().teams.map((t) => t.id);
  for (const teamId of teamIds) {
    try {
      await useTeamStore.getState().loadRoles(teamId).catch(logFailure(`login: loadRoles team=${teamId}`));
      const { teams, rolesByTeam } = useTeamStore.getState();
      const myTeam = teams.find((t) => t.id === teamId);
      const teamRoles = rolesByTeam[teamId] ?? [];
      const isPrivileged = (myTeam?.role_ids ?? []).some((rid) => {
        const r = teamRoles.find((role) => role.id === rid);
        return r?.is_builtin && (r.name === "owner" || r.name === "manager");
      });
      if (isPrivileged) {
        const members = await teamService.listMembers(teamId);
        await initTeamVaultKey(teamId, members);
      }
    } catch { /* best-effort */ }
  }

  // Migrate stale keychain entries from the old implementation (one-time).
  const migrated = localStorage.getItem("voltius.team_key_migration_v1");
  if (!migrated) {
    const { invoke: inv } = await import("@/lib/invoke");
    const teams = useTeamStore.getState().teams;
    await Promise.allSettled(
      teams.map((t) => inv("keychain_delete", { key: `team_vault_key_${t.id}` }).catch(logFailure(`legacy team key migration team=${t.id}`))),
    );
    localStorage.setItem("voltius.team_key_migration_v1", "1");
  }

  await onTeamLogin();
}

type MergedPayload = Required<BlobPayload>;

export function parseEntities(json: string | undefined): TimestampedEntity[] {
  try {
    const parsed: unknown = JSON.parse(json ?? "[]");
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

/** Merge one remote payload into `base`; `changed` is whether the result differs from `base`. */
export function mergeBlobPayload(
  base: BlobPayload,
  remote: BlobPayload,
  options: MergeOptions = {},
): { payload: MergedPayload; changed: boolean } {
  const files: Record<string, string> = {};
  let changed = false;
  for (const file of ENTITY_FILES) {
    const local = parseEntities(base.files[file]);
    const merged = mergeEntities(local, parseEntities(remote.files[file]), options);
    changed ||= entitiesDiffer(local, merged);
    files[file] = JSON.stringify(merged);
  }
  const baseSecrets = base.secrets ?? {};
  const baseClocks = base.secret_clocks ?? {};
  const { secrets, clocks } = mergeSecrets(
    baseSecrets,
    baseClocks,
    remote.secrets ?? {},
    remote.secret_clocks ?? {},
  );
  // A tombstone for a secret `base` doesn't hold shows only in the clocks.
  changed ||= secretsDiffer(baseSecrets, secrets) || secretsDiffer(baseClocks, clocks);
  return { payload: { files, secrets, secret_clocks: clocks }, changed };
}

/** `revision` names the entity files as they were read; `state_import` refuses to write over any other. */
type LocalState = BlobPayload & { revision: string };

const exportLocalState = (): Promise<LocalState> => invoke<LocalState>("state_export_raw");

export const readLocalState: () => Promise<BlobPayload> = exportLocalState;

/** False, with nothing written, if an edit landed since `basedOn` was read. Without it, everything local is replaced. */
async function importState(payload: BlobPayload, basedOn?: LocalState): Promise<boolean> {
  assertNotHalted();
  return invoke<boolean>("state_import", {
    files: payload.files,
    secrets: payload.secrets,
    secretClocks: payload.secret_clocks ?? {},
    replaceSecrets: !basedOn,
    expectedRevision: basedOn?.revision ?? null,
  });
}

// `state_import` rewrites whole files, so merges run one at a time.
const serialMerge = createSerialQueue();

// Long enough for a bulk import, which saves its objects one by one, to finish.
const MERGE_DEADLINE_MS = 30_000;
const MERGE_RETRY_STEP_MS = 50;
const MERGE_RETRY_MAX_MS = 1_000;

/**
 * The read-merge-write of local state. Edits are saved without waiting for it, so when one
 * lands in between, `merge` runs again on the new state: it must not have side effects.
 */
export function updateLocalState(
  merge: (local: BlobPayload) => { payload: BlobPayload; changed: boolean },
  { onlyIfChanged = false } = {},
): Promise<{ before: BlobPayload; after: BlobPayload; changed: boolean }> {
  return serialMerge(async () => {
    const deadline = Date.now() + MERGE_DEADLINE_MS;
    for (let wait = 0; Date.now() < deadline; wait = Math.min(wait + MERGE_RETRY_STEP_MS, MERGE_RETRY_MAX_MS)) {
      if (wait > 0) await new Promise((r) => setTimeout(r, wait));
      const before = await exportLocalState();
      const { payload: after, changed } = merge(before);
      if ((onlyIfChanged && !changed) || (await importState(after, before))) return { before, after, changed };
    }
    throw new Error(i18n.t("common.error.localDataKeptChanging"));
  });
}

// Drops this device's sync-excluded objects, mirroring what backup_export strips on the way out.
export async function openRemoteBlob(
  candidates: number[][],
  blobBytes: number[],
  excludedIds: string[] = getExcludedObjectIds(),
): Promise<BlobPayload> {
  return filterRemoteExcluded(await decryptBlob(candidates, blobBytes), excludedIds, ENTITY_FILES);
}

async function fetchRemoteBlob(serverUrl: string, remoteDeviceId: string): Promise<string | null> {
  let res: Response;
  try {
    res = await fetchWithAuth(`${serverUrl}/v1/sync/blob?device_id=${encodeURIComponent(remoteDeviceId)}`, { method: "GET" });
  } catch (e) {
    throw new BlobFetchError(isUnreachable(e) ? e.status ?? null : null, e);
  }
  if (res.status === 404) return null;
  if (!res.ok) throw new BlobFetchError(res.status, null);
  try {
    return (await res.json()).blob;
  } catch (e) {
    throw new BlobFetchError(null, e);
  }
}

async function pullRemotePayload(serverUrl: string, remoteDeviceId: string): Promise<BlobPayload | null> {
  const blobB64 = await fetchRemoteBlob(serverUrl, remoteDeviceId);
  if (blobB64 === null) return null;
  return openRemoteBlob(sessionBlobKeys(), base64ToByteArray(blobB64));
}

async function applyRemoteExtras(remoteDeviceId: string, remotePayload: BlobPayload): Promise<void> {
  await applyRemoteSettings(remotePayload);
  applyRemoteLiveSessions(remoteDeviceId, remotePayload);
}

const applyRemoteSshConfig = (payload: BlobPayload) => applyRemoteSshConfigState(payload.files["ssh-config.json"]).catch(() => {});

/** Run `step` per remote blob source, up to `concurrency` at once; a failing source is skipped and returned, never thrown. */
export async function forEachRemoteBlob<T>(
  sources: T[],
  label: (source: T) => string,
  step: (source: T) => Promise<void>,
  concurrency = 1,
): Promise<Array<{ source: T; error: unknown }>> {
  const failed: Array<{ source: T; error: unknown }> = [];
  let next = 0;
  const worker = async () => {
    while (next < sources.length) {
      const source = sources[next++];
      try {
        await step(source);
      } catch (error) {
        failed.push({ source, error });
        const kind = error instanceof BlobDecryptError ? "undecryptable blob" : "non-decrypt error";
        console.debug(`[sync] ${kind} from ${label(source)}:`, error);
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, sources.length) }, worker));
  return failed;
}

const deviceLabel = (device: DeviceInfo) => `device ${device.device_id}`;

const PULL_CONCURRENCY = 4;

/** Download and decrypt each device's blob, a few at once, in `devices` order; a device that fails is skipped and recorded. */
async function pullRemotePayloads(devices: DeviceInfo[]): Promise<Array<[DeviceInfo, BlobPayload]>> {
  if (devices.length === 0) return [];
  const serverUrl = await getServerUrl();
  if (!serverUrl) throw new Error(i18n.t("common.error.notConnectedToServer"));
  const pulled = new Array<BlobPayload | null>(devices.length).fill(null);
  const indexed = devices.map((device, i) => ({ device, i }));
  await forEachRemoteBlob(indexed, ({ device }) => deviceLabel(device), async ({ device, i }) => {
    try {
      pulled[i] = await pullRemotePayload(serverUrl, device.device_id);
      if (!pulled[i]) remoteSources.drop(device.device_id);
    } catch (e) {
      const [failure, status] = sourceFailure(e);
      if (failure !== "unavailable") settledBlobs.add(device);
      remoteSources.failed(device, failure, status);
      throw e;
    }
  }, PULL_CONCURRENCY);
  return devices.flatMap((device, i) => (pulled[i] ? [[device, pulled[i]] as [DeviceInfo, BlobPayload]] : []));
}

/**
 * Merge `remotes` into `base`; `changed` is whether the result differs from `base`.
 * The remotes are merged with each other first, from nothing: between two blobs a missing
 * field means that blob's device hasn't seen it (an older build drops fields it can't read),
 * so a value fills the gap and the order of `remotes` can't decide what survives (#1080).
 * Against `base` the usual rule holds, so a device that can't store a field leaves it alone.
 */
export function mergeRemotesInto(base: BlobPayload, remotes: BlobPayload[]): { payload: MergedPayload; changed: boolean } {
  const none: BlobPayload = { files: {}, secrets: {} };
  const folded = remotes.reduce<BlobPayload>((acc, remote) => mergeBlobPayload(acc, remote, { fillGaps: true }).payload, none);
  return mergeBlobPayload(base, folded);
}

/** Hand every payload to `write`, with the settings and notifications around it that a pulled blob needs. */
async function applyPulled<T>(
  pulled: Array<[string, BlobPayload]>,
  write: (remotes: BlobPayload[]) => Promise<T>,
): Promise<T> {
  for (const [deviceId, payload] of pulled) await applyRemoteExtras(deviceId, payload);
  const result = await write(pulled.map(([, payload]) => payload));
  for (const [deviceId, payload] of pulled) {
    await applyRemoteSshConfig(payload);
    notifyRemotePayloadMerged(deviceId, payload);
  }
  return result;
}

/** CRDT-merge decrypted remote payloads into local state. Returns true if local state changed. */
export async function mergeRemotePayloads(pulled: Array<[string, BlobPayload]>): Promise<boolean> {
  if (pulled.length === 0) return false;
  const { changed } = await applyPulled(pulled, (remotes) =>
    updateLocalState((local) => mergeRemotesInto(local, remotes), { onlyIfChanged: true }));
  return changed;
}

export const mergeRemotePayload = (remoteDeviceId: string, remotePayload: BlobPayload): Promise<boolean> =>
  mergeRemotePayloads([[remoteDeviceId, remotePayload]]);

function settledBlobsForCurrentInputs(): typeof settledBlobs {
  const { syncTypes, syncSettingDomains, settingSyncOverrides } = useSyncPrefsStore.getState();
  const { kek, dek } = useVaultKeysStore.getState();
  const { machine, server } = usePolicyStore.getState();
  settledBlobs.useInputs(
    JSON.stringify([syncTypes, syncSettingDomains, settingSyncOverrides, getExcludedObjectIds(), machine.policy, server.policy]),
    [getVaultKey(), kek, dek],
  );
  return settledBlobs;
}

/** Fetch, decrypt and merge the given devices' blobs. Returns true if the merge changed local state. */
async function pullAndMerge(devices: DeviceInfo[]): Promise<boolean> {
  const pulled = await pullRemotePayloads(devices);
  const changed = await mergeRemotePayloads(pulled.map(([device, payload]) => [device.device_id, payload]));
  for (const [device] of pulled) {
    settledBlobs.add(device);
    remoteSources.succeeded(device);
  }
  return changed;
}

/** The pull half of a sync: merge the other devices' new blobs into local state. Returns true if it changed. */
export async function pullOtherDevices(): Promise<boolean> {
  await unlockVaultIfNeeded();

  // Refresh team membership first so getSyncableTeamIds() sees current state
  // and the sidebar immediately reflects joins/removals (no blob change needed).
  await loadTeamsForCurrentUser();

  const { devices, localDeviceId } = await listTrackedDevices();

  // A blob that fails to download or decrypt is skipped and shown per device; the sync ends partial.
  const settled = settledBlobsForCurrentInputs();
  const changed = await pullAndMerge(
    devices.filter((d) => d.device_id !== localDeviceId && !settled.has(d)),
  );

  if (changed) {
    await reloadAllStores();
  }
  return changed;
}

/**
 * Full sync: merge from all remote devices, then push if needed.
 *
 * @param forcePush  true when called from a local mutation (scheduleSync) — always
 *                   uploads the local blob so other devices see the change.
 *                   false (default) when called from SSE — only pushes if remote
 *                   data actually changed local state, preventing infinite loops.
 */
export async function syncNow(forcePush = false): Promise<void> {
  if (_halted) return;
  if (_syncInFlight) {
    _syncOwed = true;
    _pushOwed ||= forcePush;
    return;
  }

  // Personal blob sync is a Pro feature — free-tier accounts have no blob quota.
  if (!useSubscriptionStore.getState().isPro) return;

  _syncInFlight = true;
  cancelSyncRetry();
  const mustPush = forcePush || _pushOwed;
  _pushOwed = false;
  let succeeded = false;
  const holdUntil = Date.now() + SYNC_HOLD_MS;
  const wasOffline = _status === "offline";
  setState("syncing");

  try {
    const anyPersonalChanged = await pullOtherDevices();

    // Only push personal blob if forced (local mutation) or remote had new data.
    // Skipping push when nothing changed breaks the push→SSE→pull→push→… loop.
    if (mustPush || anyPersonalChanged) {
      await push();
    }

    succeeded = true;
    setSynced();
    armReconcile();
    if (wasOffline) wakeSseRetry();
  } catch (e) {
    if (isPaymentRequired(e) && await loadTeamsForCurrentUser()) {
      await completeTeamLoginSetup();
      setState("success");
      succeeded = true;
      return;
    }
    _pushOwed ||= mustPush;
    reportFailure(e);
    throw e;
  } finally {
    const wait = holdUntil - Date.now();
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));
    _failedSyncs = succeeded ? 0 : _failedSyncs + 1;
    releaseSync(succeeded);
    if (!succeeded) scheduleSyncRetry();
  }
}

function releaseSync(runOwed: boolean): void {
  _syncInFlight = false;
  const owed = _syncOwed && runOwed;
  _syncOwed = false;
  syncIdle.emit();
  if (owed) syncInBackground().catch(logFailure("sync asked for during the previous one"));
}

/** Runs `fn` as a sync of its own: syncs asked for meanwhile wait, then run once it ends. */
export async function runExclusiveSync<T>(fn: () => Promise<T>): Promise<T> {
  while (_syncInFlight) await new Promise<void>((resolve) => { const off = syncIdle.subscribe(() => { off(); resolve(); }); });
  _syncInFlight = true;
  try {
    return await fn();
  } finally {
    releaseSync(true);
  }
}

const noSecrets = (): SecretMaps => ({ secrets: {}, secret_clocks: {} });

async function readDeviceSecrets(): Promise<SecretMaps> {
  const ids = new Set(deviceScopedSecretIds());
  if (ids.size === 0) return noSecrets();
  const local = await readLocalState();
  return filterSecrets(local, (id) => id != null && ids.has(id));
}

/**
 * Local state becomes the merge of `pulled` alone, starting from empty: local disk
 * is never read except for the device-scoped secrets, which no blob carries.
 */
export async function replaceWithPayloads(pulled: Array<[string, BlobPayload]>): Promise<void> {
  forgetMergedRemoteBlobs();
  const empty: BlobPayload = {
    files: Object.fromEntries(ENTITY_FILES.map((f) => [f, "[]"])),
    ...(await readDeviceSecrets()),
  };
  await applyPulled(pulled, (remotes) => serialMerge(() => importState(mergeRemotesInto(empty, remotes).payload)));
  await reloadAllStores();
}

/**
 * Sign-in sync for EXISTING cloud accounts.
 *
 * Unlike syncOnLogin (which merges local + remote), this function starts from
 * an empty accumulator and merges ONLY remote device blobs together.
 * Local disk state is NEVER read — guaranteed no local contamination — except
 * the device-scoped secrets, which no account blob carries.
 *
 * Use this when switching from any local account into an existing cloud account.
 * For new cloud accounts (linkToCloud), use syncOnLogin instead.
 */
export async function syncOnLoginReplace(): Promise<void> {
  await settleVault();
  try {
    await unlockVaultIfNeeded();

    if (!useSubscriptionStore.getState().isPro) {
      await setUpTeamsOnly();
      return;
    }

    if (!(await getServerUrl())) throw new Error(i18n.t("common.error.notConnectedToServer"));

    const pulled = await pullRemotePayloads((await listTrackedDevices()).devices);
    await replaceWithPayloads(pulled.map(([device, payload]) => [device.device_id, payload]));
    for (const [device] of pulled) remoteSources.succeeded(device);
    await push();
    await completeTeamLoginSetup();

    setSynced();
  } catch (e) {
    if (isPaymentRequired(e) && await setUpTeamsOnly()) return;
    reportFailure(e);
  }
}

/** Pull on login to restore data from server, then push local state. */
export async function syncOnLogin(): Promise<void> {
  _loginSyncOwed = false;
  await settleVault();
  try {
    await unlockVaultIfNeeded();

    if (!useSubscriptionStore.getState().isPro) {
      await setUpTeamsOnly();
      return;
    }

    // Pull ALL devices including own — skipping self would prevent recovery
    // after a local wipe (single-user: own blob is the only source of truth).
    // CRDT merge is idempotent so pulling own blob on normal login is safe.
    const { devices } = await listTrackedDevices();

    settledBlobsForCurrentInputs();
    await pullAndMerge(devices);

    await reloadAllStores();
    await push();
    await completeTeamLoginSetup();

    setSynced();
  } catch (e) {
    if (isPaymentRequired(e) && await setUpTeamsOnly()) return;
    _loginSyncOwed = isUnreachable(e);
    reportFailure(e);
  }
}

// ─── Per-device results ──────────────────────────────────────────────────────

/** Downloads these devices' blobs again on a sync, even ones already merged or found undecryptable. */
export function retryRemoteSources(deviceIds: string[]): Promise<void> {
  for (const id of deviceIds) settledBlobs.forget(id);
  return syncNow();
}

/** Deletes a device's blob from the server; a device still in use uploads a new one on its next sync. */
export async function removeRemoteSource(deviceId: string): Promise<void> {
  const serverUrl = await getServerUrl();
  if (!serverUrl) throw new Error(i18n.t("common.error.notConnectedToServer"));
  const res = await fetchWithAuth(`${serverUrl}/v1/sync/blob/${encodeURIComponent(deviceId)}`, { method: "DELETE" });
  if (!res.ok) throw new Error(i18n.t("common.error.serverError", { status: res.status }));
  settledBlobs.forget(deviceId);
  remoteSources.drop(deviceId);
  if (_status === "partial") setSynced();
}

// ─── Pause ───────────────────────────────────────────────────────────────────

export function isSyncPaused(): boolean {
  return useSyncPrefsStore.getState().paused;
}

/** The realtime loop is retrying an unreachable server; it runs the owed sync once the stream opens. */
function awaitingServer(): boolean {
  return _status === "offline" && _sseAbort !== null && _doubtStream === null;
}

function cancelSyncRetry(): void {
  if (_retryTimer) clearTimeout(_retryTimer);
  _retryTimer = null;
}

/** Try a failed sync again later; syncInBackground still defers to the stream while it retries an unreachable server. */
function scheduleSyncRetry(): void {
  cancelSyncRetry();
  _retryTimer = setTimeout(() => {
    _retryTimer = null;
    syncInBackground().catch(logFailure("retry after a failed sync"));
  }, sseRetryDelay(_failedSyncs));
}

/** A sync nobody asked for: skipped while this device is paused, deferred while the server is unreachable. */
export function syncInBackground(forcePush = false): Promise<void> {
  if (isSyncPaused()) return Promise.resolve();
  if (awaitingServer()) {
    _pushOwed ||= forcePush;
    if (forcePush) wakeSseRetry();
    return Promise.resolve();
  }
  return syncNow(forcePush);
}

/** Launch sync. A paused device skips it; resuming runs it then. */
export async function syncOnLaunch(): Promise<void> {
  if (isSyncPaused()) await settleVault();
  else await syncOnLogin();
}

export function setSyncPaused(paused: boolean): void {
  if (paused === isSyncPaused()) return;
  useSyncPrefsStore.getState().setPaused(paused);
  if (paused) {
    stopRealtimeSync();
  } else {
    void syncOnLogin();
    startRealtimeSync();
  }
  _listeners.forEach((fn) => fn());
}

// ─── Debounced sync on mutations ──────────────────────────────────────────────

function createListeners<A extends unknown[]>() {
  const fns = new Set<(...args: A) => void>();
  return {
    subscribe(fn: (...args: A) => void): () => void {
      fns.add(fn);
      return () => { fns.delete(fn); };
    },
    emit(...args: A) {
      for (const fn of fns) {
        try { fn(...args); } catch (e) { logFailure("sync listener")(e); }
      }
    },
  };
}

const localMutationListeners = createListeners<[]>();
const remoteMergedListeners = createListeners<[deviceId: string, payload: BlobPayload]>();

export const onLocalMutation = localMutationListeners.subscribe;
export const onRemotePayloadMerged = remoteMergedListeners.subscribe;

export function notifyRemotePayloadMerged(deviceId: string, payload: BlobPayload): void {
  remoteMergedListeners.emit(deviceId, payload);
}

export function blobDeviceId(blob: number[]): string | null {
  if (blob.length < 4) return null;
  const len = new DataView(Uint8Array.from(blob.slice(0, 4)).buffer).getUint32(0, true);
  if (blob.length < 4 + len) return null;
  try {
    const id = (JSON.parse(new TextDecoder().decode(Uint8Array.from(blob.slice(4, 4 + len)))) as { device_id?: unknown }).device_id;
    return typeof id === "string" ? id : null;
  } catch {
    return null;
  }
}

let _syncTimer: ReturnType<typeof setTimeout> | null = null;

/** Tells local-network sync about a local mutation; a signed-in device also pushes 2 s after the last one. */
export function scheduleSync() {
  localMutationListeners.emit();
  if (!useSubscriptionStore.getState().isPro || isSyncPaused() || _halted) return;
  if (_syncTimer) clearTimeout(_syncTimer);
  _syncTimer = setTimeout(() => {
    _syncTimer = null;
    isServerMode()
      .then((server) => (server ? syncInBackground(true) : undefined))
      .catch(logFailure("forced push after local mutation"));
  }, 2000);
}

// ─── Real-time SSE sync ───────────────────────────────────────────────────────

const teamEventListeners = createListeners<[teamId: string]>();

export const onTeamSseEvent = teamEventListeners.subscribe;

let _sseAbort: AbortController | null = null;
// Set while a stream is open: a request that failed to reach the server gives it one heartbeat to prove it is alive.
let _doubtStream: ((reason: unknown) => void) | null = null;
// The server sends a heartbeat every 30 s; a stream silent this long is dead.
const STREAM_QUIET_MS = 75_000;
const STREAM_DOUBTED_MS = 40_000;

let _reconcileTimer: ReturnType<typeof setTimeout> | null = null;

// Catches a cross-device push whose event never arrived on a stream that still hears heartbeats.
function armReconcile(): void {
  if (_reconcileTimer) clearTimeout(_reconcileTimer);
  _reconcileTimer = _doubtStream === null ? null : setTimeout(() => {
    _reconcileTimer = null;
    syncInBackground().catch(logFailure("periodic reconcile"));
    catchUpTeamVaults({ refetchUnversioned: false });
  }, jittered(RECONCILE_MS));
}

const SSE_RETRY = "sse-retry";
const _sseSleeps = createWakeableSleeps();
const wakeSseRetry = () => void _sseSleeps.wake(SSE_RETRY);

/**
 * Open a persistent SSE connection to the server. When another device uploads
 * a blob, the server sends its device_id. Team blob pushes from other members
 * arrive as "team:{team_id}" events on the same stream — no per-team SSE needed.
 * Reconnects on its own, backing off while the server stays unreachable.
 */
export function startRealtimeSync(): void {
  stopRealtimeSync();
  if (isSyncPaused()) return;
  const abort = new AbortController();
  _sseAbort = abort;
  const offs = [onNetworkBack(wakeSseRetry), onForeground(wakeSseRetry)];
  abort.signal.addEventListener("abort", () => {
    offs.forEach((off) => off());
    wakeSseRetry();
  }, { once: true });
  void _sseLoop(abort.signal);
}

export function stopRealtimeSync(): void {
  cancelSyncRetry();
  cancelTeamVaultCatchUp();
  _failedSyncs = 0;
  _sseAbort?.abort();
  _sseAbort = null;
}

/** Stop the stream and the debounce timer, and refuse every later local write or upload until `resumeSync`. */
export function haltSync(): void {
  _halted = true;
  forgetMergedRemoteBlobs();
  remoteSources.clear();
  forgetTeamDataSeen();
  _syncOwed = false;
  _snapshotBeforeOwed = false;
  stopRealtimeSync();
  if (_syncTimer) clearTimeout(_syncTimer);
  _syncTimer = null;
}

export const isSyncHalted = (): boolean => _halted;

export function resumeSync(): void {
  _halted = false;
}

async function _sseLoop(signal: AbortSignal): Promise<void> {
  let failures = 0;
  let reopened = false;
  while (!signal.aborted) {
    const attempt = new AbortController();
    const end = () => attempt.abort();
    signal.addEventListener("abort", end, { once: true });
    let healthy = false;
    let quiet: ReturnType<typeof setTimeout> | undefined;
    let doubted: ReturnType<typeof setTimeout> | undefined;
    let failure: unknown;
    const drop = (reason?: unknown) => {
      healthy = false;
      failure = reason;
      end();
    };
    const heard = () => {
      clearTimeout(quiet);
      clearTimeout(doubted);
      doubted = undefined;
      quiet = setTimeout(drop, STREAM_QUIET_MS);
    };
    const doubt = (reason: unknown) => {
      doubted ??= setTimeout(() => drop(reason), STREAM_DOUBTED_MS);
    };
    try {
      await _sseConnect(attempt.signal, {
        onOpen: () => {
          healthy = true;
          _doubtStream = doubt;
          armReconcile();
          enterExpectedCompany().catch(logFailure("enter the company's team"));
          // The first open follows the login sync, which already loaded every team vault.
          if (reopened && !_loginSyncOwed) catchUpTeamVaults({ refetchUnversioned: true });
          reopened = true;
          heard();
        },
        onData: heard,
      });
    } catch (e) {
      failure = e;
    } finally {
      clearTimeout(quiet);
      clearTimeout(doubted);
      signal.removeEventListener("abort", end);
      _doubtStream = null;
      armReconcile();
    }
    if (signal.aborted) return;
    if (isUnreachable(failure) && !_syncInFlight) setState("offline", failure.message);
    failures = healthy ? 0 : failures + 1;
    await _sseSleeps.sleep(SSE_RETRY, sseRetryDelay(failures, isProxyAnswer(failure) ? SSE_RETRY_GATEWAY_MAX_MS : undefined));
  }
}

async function refetchActiveSessions(): Promise<void> {
  const { useTeamSessionStore } = await import("@/stores/teamSessionStore");
  await useTeamSessionStore.getState().fetchActiveSessions().catch(logFailure("fetchActiveSessions"));
}

async function onTeamMembershipAdded(teamId: string): Promise<void> {
  const { joinAndLoadTeamVault } = await import("@/services/teamDataManager");
  await joinAndLoadTeamVault(teamId);
}

/**
 * Runs one cleanup step, logging a failure instead of propagating it. The steps
 * below are independent, and a throw in any of them — a failed dynamic import
 * was enough — used to skip every step after it, keychain wipe included (#233).
 */
async function guarded<T>(context: string, fn: () => Promise<T> | T): Promise<T | undefined> {
  try {
    return await fn();
  } catch (e) {
    logFailure(context)(e);
    return undefined;
  }
}

/** Everything a client must undo once it learns it is no longer on a team. */
async function offboardFromTeam(tid: string, teamName: string): Promise<void> {
  const step = <T,>(what: string, fn: () => Promise<T> | T) =>
    guarded(`offboarding ${tid}: ${what}`, fn);

  await step("drop the cached team secrets", async () => {
    const { teamSecretCache } = await import("@/services/teamSecretCache");
    teamSecretCache.clearTeam(tid);
  });

  // membership_changed carries no reason, so a departure this client caused
  // itself is only recognisable from the marker it left behind.
  const departure = await step("read the departure marker", async () => {
    const { selfDeparture } = await import("@/services/teamOffboarding");
    return selfDeparture(tid);
  });

  // A team this client deleted while owning it is not an offboarding at all.
  // Make-private has already adopted its objects locally under the *same* ids,
  // so the wipe below would name the user's own live credentials, the vault
  // would be marked forbidden, and the notice would announce a removal that
  // never happened (#249). The caller has already torn down what it owns.
  if (departure === "self-deleted") return;

  // Evict the in-memory vault key immediately so the kicked member can't use a
  // cached key to decrypt data after losing access.
  await step("evict the vault key", async () => {
    const { deleteTeamKey } = await import("@/services/teamVaultSync");
    deleteTeamKey(tid);
  });

  // Their local copies are the team's too, so the wipe below must not skip them.
  await step("drop the team's pending uploads", async () => {
    const { usePendingTeamSecretUploadStore } = await import("@/stores/pendingTeamSecretUploadStore");
    const uploads = usePendingTeamSecretUploadStore.getState();
    uploads.resolve(tid, uploads.keysByTeamId[tid] ?? []);
  });

  // Wipe before anything else: the wipe names its keychain entries from the
  // object IDs still held in the stores, and every step below either empties
  // those stores or can throw before reaching it. Clearing the stores alone
  // left a removed member holding the team's plaintext passwords and private
  // keys (#216).
  // undefined means the wipe never ran, so the key names are unknown and
  // unrecoverable; an empty array means it ran clean.
  const teamHosts = await step("list the team's hosts", async () =>
    (await import("@/services/revokedConnections")).teamConnectionIds(tid));
  const leftoverSecrets = await step("wipe the team's secrets", async () => {
    const { clearTeamStoresAndSecrets } = await import("@/services/teamVaultSync");
    return clearTeamStoresAndSecrets(tid);
  });

  await step("close open sessions to the team's hosts", async () => {
    (await import("@/services/revokedConnections")).closeConnectionsLost(tid, teamHosts ?? []);
  });

  const survivors = leftoverSecrets ?? [];
  if (survivors.length > 0) {
    await step("queue the surviving secrets for a later retry", async () => {
      const { usePendingSecretWipeStore } = await import("@/stores/pendingSecretWipeStore");
      usePendingSecretWipeStore.getState().enqueue(tid, survivors);
    });
  }

  await step("clear the team store slices", () => {
    useTeamStore.getState().removeTeam(tid);
  });

  // Unlink any local vault that was pointing at this team so the vault button
  // disappears from the sidebar rather than staying as a broken cloud-linked vault.
  await step("unlink local vaults", async () => {
    const { useVaultStore } = await import("@/stores/vaultStore");
    const vaultStore = useVaultStore.getState();
    for (const vault of vaultStore.vaults.filter((v) => v.teamId === tid)) {
      vaultStore.setVaultTeamId(vault.id, null);
    }
  });

  await step("mark the vault forbidden", async () => {
    const { useTeamVaultStateStore } = await import("@/stores/teamVaultStateStore");
    useTeamVaultStateStore.getState().setStatus(tid, "forbidden");
  });

  await step("notify", async () => {
    const { notifyMembershipEnded, notifySecretsNotWiped } = await import("@/services/teamInbox");
    // Only a removal the user did not ask for is news to them.
    if (departure === undefined) notifyMembershipEnded(teamName);
    // Credentials the user thinks are gone are still readable on this device.
    // That is the one offboarding failure they need to hear about.
    if (leftoverSecrets === undefined || survivors.length > 0) {
      notifySecretsNotWiped(tid, teamName);
    }
  });
}

const offboarding = new Map<string, Promise<void>>();

export async function offboardingSettled(): Promise<void> {
  await Promise.allSettled([...offboarding.values()]);
}

function offboardOnce(tid: string, teamName: string): Promise<void> {
  const running = offboarding.get(tid);
  if (running) return running;
  const done = offboardFromTeam(tid, teamName).finally(() => offboarding.delete(tid));
  offboarding.set(tid, done);
  return done;
}

/**
 * Offboards every team that was listed, or still has data here, but is gone from
 * the server's list and confirmed gone by the server. Any list refresh can be the
 * one that drops a team; a missed membership_changed event otherwise leaves its
 * secrets on this device (#790).
 */
async function offboardDroppedTeams(prev: Team[]): Promise<void> {
  const [{ teamIdsWithLocalData }, { isStillMember }] = await Promise.all([
    import("@/services/teamVaultSync"),
    import("@/services/teamService"),
  ]);
  const held = await teamIdsWithLocalData();
  // Read after the await: a team joined meanwhile is listed before any of its data loads.
  const kept = new Set(useTeamStore.getState().teams.map((t) => t.id));
  const names = new Map(prev.map((t) => [t.id, t.name] as const));
  const dropped = new Set([...names.keys(), ...held].filter((tid) => !kept.has(tid)));
  await Promise.all([...dropped].map(async (tid) => {
    // A list that is wrong must never cost a member their local secrets.
    if (await isStillMember(tid).catch(() => true)) return;
    await offboardOnce(tid, names.get(tid) ?? tid);
  }));
}

// A vault that stays closed although the list calls it open is not asked for again until the list changes:
// each refusal lists the teams once more.
const refusedStandings = new Map<string, string>();

/** Closes or opens the vaults whose company sign-in ran out or was made, here or on another device. */
async function followCompanySignIns(): Promise<void> {
  const { statusByTeamId } = useTeamVaultStateStore.getState();
  const { teams } = useTeamStore.getState();
  const standing = (team: Team) => JSON.stringify(team.company_sign_in ?? null);
  for (const team of teams) if (refusedStandings.get(team.id) !== standing(team)) refusedStandings.delete(team.id);
  const changed = teams.filter((team) =>
    statusByTeamId[team.id] === (waitsForCompany(team) ? "loaded" : "company_sign_in") && !refusedStandings.has(team.id));
  if (changed.length === 0) return;
  for (const team of changed) refusedStandings.set(team.id, standing(team));
  const { fetchTeamData } = await import("@/services/teamVaultSync");
  await Promise.all(changed.map(async (team) => {
    await fetchTeamData(team.id);
    const closed = useTeamVaultStateStore.getState().statusByTeamId[team.id] === "company_sign_in";
    if (closed === waitsForCompany(team)) refusedStandings.delete(team.id);
  }));
}

setTeamsLoadedHook((prev) => {
  followCompanySignIns().catch(logFailure("follow company sign-ins"));
  offboardDroppedTeams(prev).catch(logFailure("offboard dropped teams"));
});

function refreshDeviceApproval(): void {
  import("@/stores/deviceApprovalStore")
    .then(({ useDeviceApprovalStore }) => useDeviceApprovalStore.getState().refresh())
    .catch(logFailure("device approval refresh"));
}

export async function handleRealtimeEvent(eventData: string, myDeviceId: string): Promise<void> {
  if (eventData.startsWith("team:")) {
    const teamId = eventData.slice(5);
    teamEventListeners.emit(teamId);
    const { fetchTeamData } = await import("@/services/teamVaultSync");
    fetchTeamData(teamId, { background: true }).catch(logFailure(`team event: fetchTeamData team=${teamId}`));
  } else if (eventData.startsWith("team_members:")) {
    const teamId = eventData.slice("team_members:".length);
    await Promise.all([
      useTeamStore.getState().loadTeams(),
      useTeamStore.getState().loadMembers(teamId),
      useTeamStore.getState().loadRoles(teamId),
    ]);
    const { fetchTeamData, reconcileTeamVaultKeys } = await import("@/services/teamVaultSync");
    fetchTeamData(teamId, { background: true }).catch(logFailure(`team_members: fetchTeamData team=${teamId}`));
    // Distribute the vault key to any member who lacks one. Reconciliation
    // against the server's key-holder list (rather than a local membership
    // diff) also covers the adder-is-only-key-holder case, where the new
    // member is already in membersByTeam by the time this event fires so the
    // old diff saw zero newcomers and skipped distribution (issue #41).
    await reconcileTeamVaultKeys(teamId).catch(logFailure(`team_members: reconcileTeamVaultKeys team=${teamId}`));
    // Opportunistic rotate-and-drain (#217): reconcileTeamVaultKeys only ever
    // adds keys for new members: it does nothing on a removal, because the
    // removed member's key row is already gone by the time this event fires,
    // so "missing" stays empty. onTeamLogin (teamDataManager.ts) also checks
    // this, for a client that was offline when the realtime event fired.
    const { checkAndRotateTeamKey } = await import("@/services/teamKeyRotation");
    checkAndRotateTeamKey(teamId).catch(logFailure(`team_members: checkAndRotateTeamKey team=${teamId}`));
    useTeamStore.getState().loadPendingInvitations(teamId).catch(logFailure(`team_members: loadPendingInvitations team=${teamId}`));
  } else if (eventData.startsWith("join_requests:")) {
    const teamId = eventData.slice("join_requests:".length);
    useTeamStore.getState().loadJoinRequests(teamId).catch(logFailure(`join_requests: loadJoinRequests team=${teamId}`));
  } else if (eventData.startsWith("pending_invitations_changed:")) {
    useTeamStore.getState().loadMyPendingInvitations().catch(logFailure("pending_invitations_changed: loadMyPendingInvitations"));
  } else if (eventData.startsWith("device_approval_changed:")) {
    refreshDeviceApproval();
  } else if (eventData.startsWith("my_join_requests_changed:")) {
    void useEnrollmentStore.getState().loadMyRequests();
  } else if (eventData.startsWith("membership_changed:")) {
    const parsed = parseMembershipChangedEvent(eventData);
    scheduleSeatRefresh();
    if (!parsed) return;
    if (parsed.kind === "added") {
      await useTeamStore.getState().loadTeams();
      await onTeamMembershipAdded(parsed.teamId);
    } else {
      const teamName = useTeamStore.getState().teams.find((t) => t.id === parsed.teamId)?.name ?? parsed.teamId;
      await offboardOnce(parsed.teamId, teamName);
    }
  } else if (eventData === "membership_changed") {
    scheduleSeatRefresh();
    // Compat: bare event from a server pod on an older build, carrying neither
    // a team id nor an added/removed kind — diff against the current team list
    // instead. Also fired at every recipient of a freshly wrapped vault key on
    // such a pod. Those users are already members, so the delta below is zero
    // and nothing would re-read the key that just landed (issue #70).
    const { refreshAwaitingKeyTeams } = await import("@/services/teamDataManager");
    refreshAwaitingKeyTeams().catch(logFailure("membership_changed: refreshAwaitingKeyTeams"));

    // Removals are offboarded by the teams-loaded hook as soon as the list drops them.
    handleMembershipChangedEvent({
      getTeamIds: () => useTeamStore.getState().teams.map((t) => t.id),
      loadTeams: () => useTeamStore.getState().loadTeams(),
      onTeamAdded: onTeamMembershipAdded,
    }).catch(logFailure("membership_changed"));
  } else if (eventData === "vault_key_changed") {
    const { refreshAwaitingKeyTeams } = await import("@/services/teamDataManager");
    refreshAwaitingKeyTeams().catch(logFailure("vault_key_changed: refreshAwaitingKeyTeams"));
    void revalidateCachedTeamKeys();
  } else if (eventData.startsWith("presence:")) {
    const parts = eventData.split(":");
    const userId = parts[1];
    const online = parts[2] === "online";
    useTeamStore.getState().setMemberOnline(userId, online);
  } else if (eventData.startsWith("using:")) {
    const parsed = parseUsingEvent(eventData);
    if (parsed) {
      const { useConnectionPresenceStore } = await import("@/stores/connectionPresenceStore");
      const store = useConnectionPresenceStore.getState();
      if (parsed.inUse) store.addUser(parsed.connectionId, parsed.userId);
      else store.removeUser(parsed.connectionId, parsed.userId);
    }
  } else if (eventData === "plan_changed") {
    scheduleSeatRefresh();
  } else if (eventData === "token_invalidated") {
    tryRefreshJwt().catch(logFailure("token_invalidated: tryRefreshJwt"));
  } else if (eventData.startsWith("session_shared:") || eventData.startsWith("session_ended:")) {
    await refetchActiveSessions();
  } else if (eventData !== myDeviceId) {
    syncNow().catch(logFailure("cross-device push: syncNow"));
    // "sync" is the server's lagged-receiver fallback: session and team vault
    // events may have been dropped, so refetch those too.
    // Scoped to that event — ordinary cross-device pushes carry a device id
    // and must not each cost a session round-trip.
    if (eventData === "sync") {
      refetchActiveSessions().catch(logFailure("sync fallback: refetchActiveSessions"));
      catchUpTeamVaults({ refetchUnversioned: true });
      refreshDeviceApproval();
    }
  }
}

async function _sseConnect(signal: AbortSignal, hooks: { onOpen: () => void; onData: () => void }): Promise<void> {
  const [serverUrl, myDeviceId] = await Promise.all([getServerUrl(), getDeviceId()]);
  if (!serverUrl) return;

  const jwt = await currentJwt(tryRefreshJwt);
  if (!jwt) return;

  _cloudActive = true;
  _listeners.forEach((fn) => fn());
  setMyPresence(true);

  // Only once the stream is open: an unreachable server must not cost a full sync per retry.
  const catchUp = () => {
    hooks.onOpen();
    if (_status === "offline") setState("idle");
    // Catches any events missed while offline
    (_loginSyncOwed ? syncOnLogin() : syncInBackground()).catch(logFailure("syncNow on realtime connect"));
    void useEnrollmentStore.getState().loadMyRequests();
    refreshDeviceApproval();
    // A session_shared push sent while this device was away is never replayed.
    refetchActiveSessions().catch(logFailure("refetchActiveSessions on realtime connect"));

    // Seed connection-presence snapshot so we render correct state even before any
    // SSE event arrives this session.
    (async () => {
      const [{ fetchCurrentConnectionUsage }, { useConnectionPresenceStore }] = await Promise.all([
        import("@/services/connectionPresence"),
        import("@/stores/connectionPresenceStore"),
      ]);
      useConnectionPresenceStore.getState().markStreamOpen();
      const entries = await fetchCurrentConnectionUsage();
      useConnectionPresenceStore.getState().setSnapshot(entries);
    })().catch(logFailure("connection presence snapshot"));
    seedMemberPresence(serverUrl).catch(logFailure("member presence snapshot"));
  };

  const parser = new SseDataLineParser();
  const connect = (token: string) => connectNativeSse(
    `${serverUrl}/v1/sync/stream`,
    { Authorization: `Bearer ${token}`, Accept: "text/event-stream" },
    signal,
    (text) => {
      hooks.onData();
      // Each SSE data line contains either the pusher's device_id (personal sync)
      // or "team:{team_id}" (team blob pushed by another member).
      for (const eventData of parser.push(text)) {
        handleRealtimeEvent(eventData, myDeviceId).catch(logFailure(`realtime event ${eventData}`));
      }
    },
    catchUp,
  );
  const connectAndFlush = async (token: string) => {
    await connect(token);
    for (const eventData of parser.flush()) {
      await handleRealtimeEvent(eventData, myDeviceId);
    }
  };

  try {
    await connectAndFlush(jwt);
  } catch (err) {
    if (err instanceof Error && err.message.includes("401")) {
      const refreshedJwt = await tryRefreshJwt();
      if (refreshedJwt) await connectAndFlush(refreshedJwt);
    } else {
      throw err;
    }
  } finally {
    _cloudActive = false;
    _listeners.forEach((fn) => fn());
    setMyPresence(false);
  }
}

/** Presence events only say who changed; this sets every loaded teammate row once per stream. An old server answers 404. */
async function seedMemberPresence(serverUrl: string): Promise<void> {
  const res = await fetchWithAuth(`${serverUrl}/v1/presence`, { method: "GET" });
  if (!res.ok) return;
  const { online } = (await res.json()) as { online: string[] };
  const { getMyUserId } = await import("@/services/teamService");
  const myUserId = await getMyUserId();
  if (myUserId) useTeamStore.getState().setTeammatesOnline(new Set(online), myUserId);
}

/** Presence events only carry other members — the server never tells us about
 *  ourselves. Mirror our own stream state into any loaded members list so our
 *  row doesn't sit on whatever the server's presence map held at fetch time. */
function setMyPresence(online: boolean): void {
  void (async () => {
    const { getMyUserId } = await import("@/services/teamService");
    const myUserId = await getMyUserId();
    if (myUserId) useTeamStore.getState().setSelfOnline(myUserId, online);
  })().catch(logFailure("self presence mirror"));
}
