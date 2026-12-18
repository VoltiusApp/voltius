import { useState, useEffect } from "react";
import { useTranslation } from "react-i18next";
import { invoke } from "@/lib/invoke";
import { clearAccountUiState, getVaultStatus } from "@/services/vault";
import { dropAccountUiState } from "@/stores/persistedAccountUiState";
import { useConnectionStore } from "@/stores/connectionStore";
import { useIdentityStore } from "@/stores/identityStore";
import { useKeyStore } from "@/stores/keyStore";
import { useFolderStore } from "@/stores/folderStore";
import { useSnippetStore } from "@/stores/snippetStore";
import { useSnippetFolderStore } from "@/stores/snippetFolderStore";
import { usePortForwardingStore } from "@/stores/portForwardingStore";
import { useFavoriteCommandStore } from "@/stores/favoriteCommandStore";
import { useSyncedPluginStore } from "@/stores/syncedPluginStore";
import { reconcileSyncedPlugins } from "@/services/pluginSync";
import { announceWithdrawnInvitations, autoLogin, getAccountId, getAccountMode, getAppLock, isServerMode, setAppLock } from "@/services/account";
import { lockOnLaunchIfIdle, systemAuthAvailable } from "@/services/appLock";
import { secretState } from "@/services/vaultSecret";
import { useAppLockStore } from "@/stores/appLockStore";
import { useSecurityStore } from "@/stores/securityStore";
import { adoptServerMove, saveCurrentAccount } from "@/services/savedAccounts";
import { syncOnLaunch, syncOnLoginReplace } from "@/services/sync";
import { startLanSyncInBackground, startSessionSync, stopLanSync } from "@/services/lanSync";
import { startAuditOutbox } from "@/services/auditOutbox";
import { logFailure } from "@/lib/logger";
import { setLoginSyncPending, resolveLoginSync, whenLoginSyncSettled, whenLoginSyncSettledWithin } from "@/services/loginSyncGate";
import { purgeExpiredDeletions } from "@/services/vaultHistory/recentlyDeleted";
import { isPersonalVaultId } from "@/components/vaultHistory/useVaultHistory";
import { loadSeededPlugins } from "@/plugins/seeded";
import { loadInstalledPlugins, loadPluginMeta, supersedeStaleFirstPartyShadows } from "@/stores/marketplaceStore";
import { usePluginRegistryStore } from "@/stores/pluginRegistryStore";
import { useThemeStore } from "@/stores/themeStore";
import { useSubscriptionStore } from "@/stores/subscriptionStore";
import { usePlatform } from "@/utils/platform";
import { canLockVault } from "@/utils/accountMode";
import { onPolicyLoaded, usePolicyStore, watchPolicyVisibility } from "@/stores/policyStore";
import { startEnrolledTeamSync } from "@/services/policy/enrolledTeam";
import { applyPluginPolicy } from "@/plugins/applyPluginEnabled";
import { applyCliPending, markCliReady } from "@/services/cliBridge";
import { applySettingDefaults } from "@/services/policy/adminDefaults";
import { machineEnrollmentToken, takeEnrollLink } from "@/services/enrollment/machineToken";
import type { EnrollTarget } from "@/stores/uiStore";
import AuthPage from "./AuthPage";
import LogoBadge from "./LogoBadge";

type Phase = "loading" | "auth-server-blocked" | "auth-first-launch" | "auth-locked" | "auth-unreadable" | "finishing" | "done";
type StepStatus = "pending" | "running" | "done" | "error";

interface Step { id: string; label: string; status: StepStatus; }
interface Props { onReady: () => void; }

const STEP_IDS = ["init", "vault", "connections"] as const;
const KEYCHAIN_HINT_DELAY_MS = 3000;
const FIRST_SYNC_WAIT_MS = 15_000;

// A device that already holds the account opens on its cache; an empty one waits for the first pull.
function hasLocalData(): boolean {
  return [
    useConnectionStore.getState().connections,
    useKeyStore.getState().keys,
    useIdentityStore.getState().identities,
    useSnippetStore.getState().snippets,
  ].some((list) => list.length > 0);
}

/**
 * Keep the quick switcher's copy of this account current. Nothing on the splash
 * can show a toast yet, so the failure is logged rather than dropped: a write
 * refused in silence is how an account went missing from the switcher.
 */
function keepSwitcherFresh(): void {
  saveCurrentAccount().catch((e) => console.warn("[splash] could not save this account to the switcher:", e));
}

function firstLaunchEnrollTarget(): EnrollTarget | undefined {
  const machine = machineEnrollmentToken();
  return takeEnrollLink() ?? (machine ? { token: machine, source: "machine" } : undefined);
}

// `voltius-cli logout` can't reach this webview's storage, so it leaves the account ids for the next launch.
// Persisted stores hydrated before this ran and would write the old account back: reload, as sign-out does.
async function finishCliLogout(): Promise<boolean> {
  const accountIds = await invoke<string[]>("cli_logout_marker_take").catch(() => []);
  if (accountIds.length === 0) return false;
  try {
    await clearAccountUiState();
    accountIds.forEach((id) => dropAccountUiState(id));
  } finally {
    window.location.reload();
  }
  return true;
}

type UnlockPhase = "auth-locked" | "auth-unreadable" | "auth-first-launch";

// An account can predate its vault file: a cloud one re-derives from the server, a local one never wrote a secret.
// A vault whose account id is gone from the keychain (restored without it) can't take a password.
async function unlockPhase(): Promise<UnlockPhase> {
  if ((await getVaultStatus()).exists) return (await getAccountId()) ? "auth-locked" : "auth-unreadable";
  return canLockVault(await getAccountMode()) ? "auth-locked" : "auth-first-launch";
}

export default function SplashScreen({ onReady }: Props) {
  const { t } = useTranslation();
  const [steps, setSteps] = useState<Step[]>(() =>
    STEP_IDS.map((id) => ({ id, label: t(`layout.splash.steps.${id}`), status: "pending" as StepStatus })),
  );
  const [phase, setPhase] = useState<Phase>("loading");
  const [exiting, setExiting] = useState(false);
  const [systemAuth, setSystemAuth] = useState(false);
  const [enrollTarget, setEnrollTarget] = useState<EnrollTarget>();
  const keychainHint = useKeychainPromptHint(steps.find((s) => s.id === "vault")?.status === "running");

  const setStep = (id: string, status: StepStatus, label?: string) =>
    setSteps((prev) => prev.map((s) => s.id === id ? { ...s, status, ...(label ? { label } : {}) } : s));

  const enterPhase = (next: Phase) => {
    if (next === "auth-first-launch") setEnrollTarget(firstLaunchEnrollTarget());
    setPhase(next);
  };

  const showUnlockPhase = (next: UnlockPhase, lockedLabel: string) => {
    if (next === "auth-unreadable") setStep("vault", "error", t("layout.splash.vaultUnreadable"));
    else setStep("vault", "done", next === "auth-locked" ? lockedLabel : t("layout.splash.firstLaunch"));
    enterPhase(next);
  };

  useEffect(() => {
    async function init() {
      // The Rust manager outlives a webview reload: stop it until this session starts its own.
      void stopLanSync();
      watchPolicyVisibility();
      startEnrolledTeamSync();
      await usePolicyStore.getState().load();
      await adoptServerMove();
      if (await finishCliLogout()) return;
      setStep("init", "done");
      setStep("vault", "running");

      if (((await getAppLock()) ?? (await lockOnLaunchIfIdle().catch(() => null))) === "vault") {
        const state = await secretState().catch(() => "none" as const);
        // Without a stored copy (remembering is off) the OS prompt has nothing to hand back: ask for the password.
        setSystemAuth(state === "sealed"
          || (state === "plain" && useSecurityStore.getState().systemAuthUnlock && (await systemAuthAvailable())));
        try {
          showUnlockPhase(await unlockPhase(), t("layout.splash.vaultLocked"));
        } catch {
          setStep("vault", "error", t("layout.splash.vaultCheckFailed"));
          enterPhase("auth-first-launch");
        }
        return;
      }

      const outcome = await autoLogin();
      if (outcome === "server-blocked") {
        setStep("vault", "done", t("common.policy.managed"));
        setPhase("auth-server-blocked");
        return;
      }
      if (outcome === "sealed") {
        setSystemAuth(true);
        setStep("vault", "done", t("layout.splash.vaultLocked"));
        setPhase("auth-locked");
        return;
      }
      if (outcome === "ok") {
        setStep("vault", "done", t("layout.splash.sessionRestored"));
        setPhase("finishing");
        keepSwitcherFresh();
        await finishLoading();
        return;
      }

      // The key came from the OS keychain and does not open the file. There is no
      // password to prompt for, so the unlock screen would be a dead end.
      if (outcome === "vault-unreadable") {
        setStep("vault", "error", t("layout.splash.vaultUnreadable"));
        setPhase("auth-unreadable");
        return;
      }

      // autoLogin failed — check if a vault already exists (locked) or first launch
      try {
        showUnlockPhase(await unlockPhase(), t("layout.splash.vaultFound"));
      } catch {
        setStep("vault", "error", t("layout.splash.vaultCheckFailed"));
        enterPhase("auth-first-launch");
      }
    }
    init().catch(() => {
      // Last-resort guard: never let an unexpected rejection freeze the splash.
      setStep("vault", "error", t("layout.splash.vaultCheckFailed"));
      enterPhase("auth-first-launch");
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- run once on mount
  }, []);

  const finishLoading = async (signedIn = false) => {
    setStep("connections", "running");
    try {
      await Promise.all([
        // Populate stores from local cache so tabs paint at boot, before sync lands.
        useConnectionStore.getState().loadConnections(),
        useIdentityStore.getState().loadIdentities(),
        useKeyStore.getState().loadKeys(),
        useFolderStore.getState().loadFolders(),
        useSnippetStore.getState().loadSnippets(),
        useSnippetFolderStore.getState().loadFolders(),
        usePortForwardingStore.getState().loadRules(),
        useFavoriteCommandStore.getState().load(),
        useSyncedPluginStore.getState().load(),
      ]);
      setStep("connections", "done");
    } catch {
      setStep("connections", "error", t("layout.splash.connectionsUnavailable"));
    }
    useSubscriptionStore.getState().load().catch(() => {});
    void announceWithdrawnInvitations();
    let restored: Promise<void> = Promise.resolve();
    const serverMode = isServerMode();
    serverMode.then((server) => {
      if (!server) return startLanSyncInBackground();
      const useReplace = sessionStorage.getItem("voltius.replace-sync-on-login") === "1";
      if (useReplace) sessionStorage.removeItem("voltius.replace-sync-on-login");
      // Gate plugins behind this promise so they see post-merge data.
      // vault_reset (logout) wipes the config dir including plugin storage,
      // so plugins must not run their initial sync before server data lands.
      setLoginSyncPending({ replace: useReplace });
      (useReplace ? syncOnLoginReplace() : syncOnLaunch())
        .catch(() => {})
        .finally(() => resolveLoginSync());
      startSessionSync();
      startAuditOutbox();
      if (signedIn && !hasLocalData()) restored = waitForFirstSync();
    })
      .then(whenLoginSyncSettled)
      .then(() => purgeExpiredDeletions(isPersonalVaultId))
      .catch(logFailure("purge expired deletions"));
    useThemeStore.getState().loadFromDisk().catch(() => {});
    // Plugin loading must never freeze startup: a single rejected invoke here
    // (e.g. a storage command failing on a locked-down platform) would leave the
    // splash spinning forever. Swallow and continue to the main UI.
    try {
      await usePluginRegistryStore.getState().load();
      applySettingDefaults();
      onPolicyLoaded(applySettingDefaults);
    } catch (e) {
      console.warn("[splash] setting defaults failed, continuing to app:", e);
    }
    try {
      await loadPluginMeta();
      await supersedeStaleFirstPartyShadows();
      await loadSeededPlugins();
      await loadInstalledPlugins();
      applyPluginPolicy();
      void reconcileSyncedPlugins({ boot: true });
      onPolicyLoaded(applyPluginPolicy);
    } catch (e) {
      console.warn("[splash] plugin loading failed, continuing to app:", e);
    }
    markCliReady();
    void applyCliPending();
    await useAppLockStore.getState().hydrate();
    await serverMode.catch(() => {});
    await restored;
    setExiting(true);
    await delay(400);
    onReady();
  };

  const waitForFirstSync = () => {
    setSteps((prev) => [...prev, { id: "restore", label: t("layout.splash.steps.restore"), status: "running" }]);
    return whenLoginSyncSettledWithin(FIRST_SYNC_WAIT_MS).then(() => setStep("restore", "done"));
  };

  const handleAuthReady = async () => {
    await setAppLock(null);
    setPhase("finishing");
    keepSwitcherFresh();
    await finishLoading(true);
  };

  if (phase === "auth-first-launch") return <AuthPage isLocked={false} enrollTarget={enrollTarget} onReady={handleAuthReady} />;
  if (phase === "auth-server-blocked") return <AuthPage isLocked={false} cloudOnly onReady={handleAuthReady} />;
  if (phase === "auth-locked") return <AuthPage isLocked={true} systemAuth={systemAuth} onReady={handleAuthReady} />;
  if (phase === "auth-unreadable") return <AuthPage isLocked={true} vaultUnreadable onReady={handleAuthReady} />;

  return (
    <div
      className={`h-full w-full flex flex-col items-center justify-center transition-opacity duration-400 bg-(--t-bg-terminal) ${exiting ? "opacity-0" : "opacity-100"}`}
    >
      <div className="mb-10 text-center">
        <LogoBadge size={14} className="mb-4" />
        <h1 className="text-xl font-bold tracking-wide text-(--t-text-bright)">Voltius</h1>
        <p className="text-xs mt-1 text-(--t-text-secondary)">{t("layout.splash.sshClient")}</p>
      </div>

      <div className="w-fit min-w-[min(11rem,100%)] max-w-full space-y-2.5">
        {steps.map((step) => <StepRow key={step.id} step={step} />)}
      </div>
      {keychainHint && (
        <p className="w-72 mt-6 text-xs text-center text-(--t-text-secondary)">{t("layout.splash.keychainHint")}</p>
      )}
    </div>
  );
}

/** macOS asks for the keychain password after each update while the vault check waits on it. */
function useKeychainPromptHint(vaultRunning: boolean): boolean {
  const isMac = usePlatform() === "macos";
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    if (!vaultRunning) {
      setSlow(false);
      return;
    }
    const timer = setTimeout(() => setSlow(true), KEYCHAIN_HINT_DELAY_MS);
    return () => clearTimeout(timer);
  }, [vaultRunning]);
  return isMac && slow;
}

function StepRow({ step }: { step: Step }) {
  return (
    <div className={`flex items-center gap-3 transition-opacity duration-300 ${step.status === "pending" ? "opacity-30" : "opacity-100"}`}>
      <StepIcon status={step.status} />
      <span className="text-sm" style={{
        color: step.status === "done" ? "var(--t-text-secondary)" :
               step.status === "error" ? "var(--t-status-error)" :
               step.status === "running" ? "var(--t-text-primary)" : "var(--t-text-muted)",
      }}>{step.label}</span>
    </div>
  );
}

function StepIcon({ status }: { status: StepStatus }) {
  if (status === "done") return (
    <div className="w-4 h-4 rounded-full flex items-center justify-center shrink-0" style={{ background: "rgba(34,197,94,0.2)" }}>
      <svg width="8" height="8" viewBox="0 0 10 8" fill="none" stroke="#22c55e" strokeWidth="2"><polyline points="1,4 4,7 9,1" /></svg>
    </div>
  );
  if (status === "running") return (
    <div className="w-4 h-4 rounded-full shrink-0 animate-spin" style={{ border: "2px solid var(--t-border)", borderTopColor: "var(--t-accent)" }} />
  );
  if (status === "error") return (
    <div className="w-4 h-4 rounded-full flex items-center justify-center shrink-0" style={{ background: "rgba(239,68,68,0.2)" }}>
      <svg width="8" height="8" viewBox="0 0 10 10" stroke="#ef4444" strokeWidth="2"><line x1="2" y1="2" x2="8" y2="8" /><line x1="8" y1="2" x2="2" y2="8" /></svg>
    </div>
  );
  return <div className="w-4 h-4 rounded-full shrink-0 border border-(--t-border)" />;
}

function delay(ms: number) { return new Promise((r) => setTimeout(r, ms)); }
