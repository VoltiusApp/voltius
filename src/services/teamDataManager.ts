/**
 * Team data orchestration service.
 *
 * Coordinates loading and clearing team vault data across sessions and vault
 * selections. Called from sync.ts login flows and VaultSidebar vault selection.
 */

import { useTeamStore } from "@/stores/teamStore";
import { undecryptableTotal, useTeamVaultStateStore, type TeamVaultStatus } from "@/stores/teamVaultStateStore";
import { useEnrollmentStore } from "@/stores/enrollmentStore";
import { useUIStore } from "@/stores/uiStore";
import { useVaultStore } from "@/stores/vaultStore";
import { useMobileNavStore } from "@/stores/mobileNavStore";
import { firstViewNav, mobileFirstViewTarget, selectedTeamId } from "@/services/teamVaultFirstAccess";
import { isMobileShell } from "@/utils/platform";
import { effectivePermissions } from "@/services/permissions";
import { isBusinessLocked } from "@/stores/subscriptionTier";
import { useConnectionStore } from "@/stores/connectionStore";
import { useIdentityStore } from "@/stores/identityStore";
import { useKeyStore } from "@/stores/keyStore";
import { useFolderStore } from "@/stores/folderStore";
import { useSnippetStore } from "@/stores/snippetStore";
import { useSnippetFolderStore } from "@/stores/snippetFolderStore";
import { useTeamObjectAccessStore } from "@/stores/teamObjectAccessStore";
import { useHistoryStore } from "@/stores/historyStore";
import { useIdentityPickStore } from "@/stores/identityPickStore";
import { fetchTeamData, clearTeamKeyCache, reconcileTeamVaultKeys, drainPendingSecretWipes } from "@/services/teamVaultSync";
import { checkAndRotateTeamKey } from "@/services/teamKeyRotation";
import { teamSecretCache } from "@/services/teamSecretCache";
import { resetServerCapabilities } from "@/services/serverCapabilities";
import { logFailure } from "@/lib/logger";

// Statuses that warrant a retry (transient — key not yet distributed)
const TRANSIENT_STATUSES = new Set(["awaiting_key", "error"]);

/**
 * Load team vault data for all teams the user belongs to.
 * Called at the end of syncOnLogin / syncOnLoginReplace.
 * allSettled — one failing team vault doesn't block the others.
 */
export async function onTeamLogin(): Promise<void> {
  // Secrets a past offboarding wipe failed to delete are still on this device.
  // Login is the one moment we know the vault is unlocked and the team list is
  // current, so it is where the retry belongs (#233).
  await drainPendingSecretWipes().catch(logFailure("pending secret wipe drain"));

  const teamIds = useTeamStore.getState().teams.map((t) => t.id);
  await Promise.allSettled([
    ...(teamIds.length > 0 ? [useIdentityPickStore.getState().load()] : []),
    ...teamIds.map(async (teamId) => {
      await fetchTeamData(teamId);
      // A key-holder redistributes to any member who joined while it was
      // offline — self-heals the async invite-acceptance lockout (issue #41).
      // No-op for non-holders (they can't unwrap the key to redistribute).
      await reconcileTeamVaultKeys(teamId);
      // The realtime team_members handler (sync.ts) is the only other place
      // rotation gets checked, so a client offline when a member was removed
      // would otherwise never rotate or resume draining until some other,
      // unrelated membership event happened to fire (#217).
      await checkAndRotateTeamKey(teamId).catch(logFailure(`onTeamLogin: checkAndRotateTeamKey team=${teamId}`));
    }),
  ]);
}

export function startIdentityPickRefresh(): () => void {
  const refresh = () => {
    if (useTeamStore.getState().teams.length === 0) return;
    useIdentityPickStore.getState().load().catch(logFailure("identity picks refresh"));
  };
  const teamIds = () => new Set(useTeamStore.getState().teams.map((t) => t.id));
  let known = teamIds();
  const unsubscribe = useTeamStore.subscribe(() => {
    const current = teamIds();
    const gained = [...current].some((id) => !known.has(id));
    known = current;
    if (gained && useIdentityPickStore.getState().status !== "loaded") refresh();
  });
  window.addEventListener("focus", refresh);
  return () => {
    window.removeEventListener("focus", refresh);
    unsubscribe();
  };
}

/**
 * Ensure team vault data is loaded when the user selects a team vault.
 * No-op if already loading or loaded.
 */
export async function onVaultSelect(teamId: string): Promise<void> {
  const status = useTeamVaultStateStore.getState().statusByTeamId[teamId];
  if (status === "loading" || status === "loaded") return;
  if (status === "company_sign_in") await useTeamStore.getState().loadTeams().catch(logFailure("company sign-in: loadTeams"));
  await fetchTeamData(teamId);
}

/**
 * Load roles/members and fetch team vault data after joining a team, with
 * automatic retry for the key-not-yet-distributed race (admin distributes the
 * vault key asynchronously after the member appears in team_members).
 *
 * Call this any time a user joins or re-joins a team — both from the SSE
 * membership_changed handler (onTeamAdded) and from the in-app invite acceptance
 * path in VaultSidebar (which loads teams before the SSE delta is computed,
 * causing the SSE handler to see a zero delta and skip onTeamAdded).
 */
export async function joinAndLoadTeamVault(teamId: string): Promise<void> {
  await Promise.allSettled([
    useTeamStore.getState().loadMembers(teamId),
    useTeamStore.getState().loadRoles(teamId),
  ]);
  for (let attempt = 0; attempt < 5; attempt++) {
    await fetchTeamData(teamId).catch(() => {});
    const status = useTeamVaultStateStore.getState().statusByTeamId[teamId];
    if (!TRANSIENT_STATUSES.has(status ?? "")) break;
    if (attempt < 4) {
      useTeamVaultStateStore.getState().setStatus(teamId, "loading");
      await new Promise<void>((r) => setTimeout(r, 1500 * (attempt + 1)));
    }
  }
  if (useTeamVaultStateStore.getState().statusByTeamId[teamId] === "loaded") {
    applyFirstViewNav(teamId);
  }
}

/**
 * Land a member on a surface their role can use, the first time a team vault
 * opens for them (issue #70). A connect-only invitee holds CONNECT without
 * VIEW_SECRETS, so anything keychain-shaped is a wall of redacted rows.
 *
 * A no-op until the roles are known: guessing a landing surface from an
 * unresolved role is worse than leaving the user where they were.
 *
 * The two shells navigate through different stores, so each gets the write it
 * understands and neither touches the other's: `activeNav`/`homeView` mean
 * nothing to MobileShell, and a mobile tab means nothing to MainPanel.
 */
function applyFirstViewNav(teamId: string): void {
  const { teams, rolesByTeam } = useTeamStore.getState();
  const team = teams.find((t) => t.id === teamId);
  const roles = rolesByTeam[teamId];
  if (!team || !roles || roles.length === 0) return;
  const nav = firstViewNav(effectivePermissions(team, roles, isBusinessLocked(team)));
  if (isMobileShell()) {
    const { tab, screen } = mobileFirstViewTarget(nav);
    useMobileNavStore.getState().setTab(tab);
    if (screen) useMobileNavStore.getState().push(screen);
    return;
  }
  useUIStore.getState().setActiveNav(nav);
  useUIStore.getState().setHomeView(false);
}

/**
 * Re-fetch every team vault currently stuck in `awaiting_key`, plus every vault
 * that hid rows it could not decrypt, since a new key is what recovers those.
 *
 * The server notifies each recipient of a wrapped key with `vault_key_changed`
 * (`put_vault_keys` in server/src/routes/team_sync.rs), not `membership_changed`,
 * since the joiner is already a member by then. Without this the waiting state
 * is permanent until the user hits Retry or restarts.
 *
 * Deliberately a foreground fetch: `{ background: true }` suppresses every
 * status write, including the "loaded" that a team with no blob yet reaches, so
 * the vault would unlock in memory while the panel kept saying "waiting".
 */
export async function refreshAwaitingKeyTeams(): Promise<void> {
  const { statusByTeamId, undecryptableByTeamId } = useTeamVaultStateStore.getState();
  const teamsIn = (status: TeamVaultStatus) =>
    Object.keys(statusByTeamId).filter((teamId) => statusByTeamId[teamId] === status);
  // The team list says whether a company sign-in was made; its hook opens the vaults again.
  if (teamsIn("company_sign_in").length > 0) await useTeamStore.getState().loadTeams().catch(logFailure("company sign-in: loadTeams"));
  const waiting = teamsIn("awaiting_key");
  const unreadable = teamsIn("undecryptable");
  // Cached keys are revalidated by revalidateCachedTeamKeys; a loaded vault keeps its pages on a background re-read.
  const partial = teamsIn("loaded").filter((teamId) => undecryptableTotal(undecryptableByTeamId[teamId]) > 0);
  await Promise.allSettled([
    ...[...waiting, ...unreadable].map((teamId) => fetchTeamData(teamId)),
    ...partial.map((teamId) => fetchTeamData(teamId, { background: true })),
  ]);

  // The waiting panel is on screen for exactly one team, and it has just been
  // replaced by that vault's pages — pick the ones the role can use. Any other
  // team is left alone: steering the nav from a background event would yank the
  // user out of whatever they were doing.
  const { selectedVaultIds, vaults } = useVaultStore.getState();
  const onScreen = selectedTeamId(selectedVaultIds, vaults, useTeamStore.getState().teams);
  if (
    onScreen &&
    waiting.includes(onScreen) &&
    useTeamVaultStateStore.getState().statusByTeamId[onScreen] === "loaded"
  ) {
    applyFirstViewNav(onScreen);
  }
}

/**
 * Clear all team data from memory. Called on logout and vault lock.
 */
export function onSessionEnd(): void {
  clearTeamKeyCache();
  teamSecretCache.clearAll();
  resetServerCapabilities();
  useHistoryStore.getState().clear();
  useConnectionStore.getState().clearTeamConnections();
  useIdentityStore.getState().clearTeamIdentities();
  useKeyStore.getState().clearTeamKeys();
  useFolderStore.getState().clearTeamFolders();
  useSnippetStore.getState().clearTeamSnippets();
  useSnippetFolderStore.getState().clearTeamSnippetFolders();
  useTeamObjectAccessStore.getState().clearAll();
  useTeamVaultStateStore.getState().clearAll();
  useEnrollmentStore.setState({ myRequests: null });
  useTeamStore.setState({ teamsLoaded: false });
  void import("@/services/teamInbox").then((m) => m.resetTeamInboxState());
}
