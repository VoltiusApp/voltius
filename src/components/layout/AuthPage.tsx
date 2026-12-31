import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { openUrl } from "@tauri-apps/plugin-opener";
import { ActionButton, AgreeToTerms, SwitchModeLink, ErrorMsg, INPUT_CLASS, Input, Layout, MasterPasswordNote, OrDivider, SubmitBtn, SystemAuthButton, emailError, newPasswordProblem } from "./authParts";
import {
  authenticateServerAccount,
  createLocalAccountNoPassword,
  createServerAccount,
  isServerMode,
  login,
  signInToCloud,
} from "@/services/account";
import { APP_SOURCE, useNotificationStore } from "@/stores/notificationStore";
import { VaultUnreadableError } from "@/services/vaultErrors";
import { VaultBackups } from "@/components/shared/VaultBackups";
import { ServerUrlField } from "@/components/shared/ServerUrlField";
import { TwoFactorStep, useTwoFactorChallenge } from "@/components/shared/TwoFactorStep";
import { addAccount, getSavedAccounts, switchToAccount, type SavedAccount } from "@/services/savedAccounts";
import { SavedAccountItem, useSavedAccountRemoval } from "./SavedAccountItem";
import { resolveServerUrl, startingServerUrl } from "@/services/policy/serverPolicy";
import { ServerBlockedError, accountErrorText } from "@/services/accountErrors";
import { lockedString, onPolicyLoaded, usePolicyLock } from "@/stores/policyStore";
import { keepsPlainPassword } from "@/services/vaultSecret";
import { localSyncContext, usePlatform } from "@/utils/platform";
import { useSystemAuthPrompt } from "@/hooks/useSystemAuthPrompt";
import { rebindAfterPassword, unlockWithSystemAuth } from "@/services/vaultBinding";
import { EnrollForm } from "@/components/enrollment/EnrollForm";
import { EnrollOutcome } from "@/components/enrollment/EnrollOutcome";
import { EnrollTokenEntry } from "@/components/enrollment/EnrollTokenEntry";
import { InvitationEntry, useInvitationSignup } from "./InvitationEntry";
import { ProviderButtons, ProviderSteps, canLeaveStep, useProviderSignIn } from "./ProviderSignIn";
import { tryAsTyped } from "@/services/recoveryKey";
import { getAccountId } from "@/services/authTokens";
import { usePasswordPrompt } from "@/hooks/usePasswordPrompt";
import type { EnrollmentOutcome } from "@/services/enrollment/enrollmentPublic";
import type { EnrollTarget } from "@/stores/uiStore";
import { machineEnrollmentToken, takeEnrollLink } from "@/services/enrollment/machineToken";
import { useDeepLinkStore } from "@/stores/deepLinkStore";


type View = "home" | "cloud" | "enroll";
type CloudMode = "signup" | "signin";

interface Props {
  isLocked: boolean;
  /** The vault was already found unreadable at startup, before any password was
   *  asked for — an account whose only key lives in the OS keychain. */
  vaultUnreadable?: boolean;
  /** Offer the OS prompt: the vault key was kept in the keychain when it was locked. */
  systemAuth?: boolean;
  /** Start on cloud sign-in with no way back to the local-account home. */
  cloudOnly?: boolean;
  enrollTarget?: EnrollTarget;
  onReady: () => void;
}

/** Which way the vault turned out to be unreadable — they offer different exits. */
type Unreadable = "no-password" | "wrong-key";

export default function AuthPage({ isLocked, vaultUnreadable, systemAuth, cloudOnly, enrollTarget, onReady }: Props) {
  const { t } = useTranslation();
  const lanContext = localSyncContext(usePlatform());
  const [view, setView] = useState<View>(cloudOnly ? "cloud" : enrollTarget ? "enroll" : "home");
  const [enroll, setEnroll] = useState(enrollTarget);
  const [enrolled, setEnrolled] = useState<{ outcome: EnrollmentOutcome; email: string; teamName: string } | null>(null);
  const [blocked, setBlocked] = useState(false);
  const pendingSecret = useRef<string | undefined>(undefined);
  const addOnly = cloudOnly || blocked;
  const [cloudMode, setCloudMode] = useState<CloudMode>(cloudOnly ? "signin" : "signup");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [unreadable, setUnreadable] = useState<Unreadable | null>(
    vaultUnreadable ? "no-password" : null,
  );

  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [email, setEmail] = useState("");
  const [serverUrl, setServerUrl] = useState(startingServerUrl);
  const invite = useInvitationSignup(serverUrl);
  const serverLocked = usePolicyLock("server.url").locked;
  const addToast = useNotificationStore((s) => s.addToast);

  const reset = (v: View, mode?: CloudMode) => {
    setView(v);
    if (mode) setCloudMode(mode);
    setError("");
    setPassword("");
    setConfirm("");
  };

  const twoFactor = useTwoFactorChallenge();

  const [savedAccounts, setSavedAccounts] = useState<SavedAccount[]>([]);
  const [switchingTo, setSwitchingTo] = useState<string | null>(null);
  const offersHome = view === "home" && !isLocked;
  useEffect(() => {
    if (!offersHome) return;
    let alive = true;
    void getSavedAccounts().then((accounts) => { if (alive) setSavedAccounts(accounts); });
    return () => { alive = false; };
  }, [offersHome]);
  const { requestRemove, removeModal } = useSavedAccountRemoval((account_id) =>
    setSavedAccounts((prev) => prev.filter((a) => a.account_id !== account_id)));

  const continueAs = async (account: SavedAccount) => {
    if (switchingTo) return;
    setSwitchingTo(account.account_id);
    setError("");
    try {
      await switchToAccount(account);
    } catch (e) {
      setSwitchingTo(null);
      setError(t("layout.sidebarAccount.switchFailed", { error: accountErrorText(e, t) }));
    }
  };

  const [enrollBusy, setEnrollBusy] = useState(false);

  const passwordPrompt = usePasswordPrompt();
  const providerServer = resolveServerUrl(serverUrl);
  const provider = useProviderSignIn({
    serverUrl: providerServer,
    credential: invite.credential,
    registering: view === "home" || cloudMode === "signup",
    newPassword: "generated",
    register: async (email, password, credential) => {
      if (addOnly) {
        const { account } = await invite.askOnClosed(() =>
          authenticateServerAccount("register", email, password, providerServer, credential))();
        return { accountId: account.account_id, open: () => addAccount(account, pendingSecret.current) };
      }
      await invite.askOnClosed(() => createServerAccount(email, password, providerServer, credential))();
      return { accountId: await getAccountId(), open: async () => onReady() };
    },
    // Not login(): it prefers an account id left on this device over the one the provider named.
    signIn: (email, password, linkTicket) => addOnly
      ? twoFactor.run(() => authenticateServerAccount("signin", email, password, providerServer, {}, linkTicket),
          ({ account }) => addAccount(account, pendingSecret.current))
      : twoFactor.run(() => signInToCloud(email, password, providerServer, undefined, linkTicket), () => onReady()),
    showForm: () => reset("cloud", "signup"),
  }, (!isLocked || addOnly) && view !== "enroll");

  // The splash took what was queued when it chose this screen; a link landing later is taken here, or left for the modal.
  const seenMachineToken = useRef(lockedString("enrollment.token"));
  const takesLinks = !isLocked && !addOnly && !enrolled && !loading && !enrollBusy && !twoFactor.challenge && !provider.step;
  useEffect(() => {
    if (!takesLinks) return;
    const take = () => {
      let target = takeEnrollLink();
      const raw = lockedString("enrollment.token");
      if (!target && raw && raw !== seenMachineToken.current) {
        const token = machineEnrollmentToken();
        if (token) {
          seenMachineToken.current = raw;
          target = { token, source: "machine" };
        }
      }
      if (!target) return;
      setEnroll(target);
      reset("enroll");
    };
    take();
    const unsubscribeLinks = useDeepLinkStore.subscribe((s, prev) => { if (s.queue !== prev.queue) take(); });
    const unsubscribePolicy = onPolicyLoaded(take);
    return () => {
      unsubscribeLinks();
      unsubscribePolicy();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- reset only sets state
  }, [takesLinks]);

  const blockServer = (pending?: string) => {
    twoFactor.cancel();
    pendingSecret.current = pending;
    setBlocked(true);
    setCloudMode("signin");
    setView("cloud");
    setError("");
    setPassword("");
  };

  // Not a bad password, so not the password form.
  const unlessUnreadable = async (work: () => Promise<void>) => {
    try {
      await work();
    } catch (e) {
      if (e instanceof ServerBlockedError) return blockServer(e.pendingSecret);
      if (!(e instanceof VaultUnreadableError)) throw e;
      twoFactor.cancel();
      setUnreadable("wrong-key");
    }
  };

  const wrap = async <T,>(fn: () => Promise<T>, after?: (result: T) => Promise<void>, ready = true) => {
    setLoading(true);
    setError("");
    try {
      await unlessUnreadable(() => twoFactor.run(fn, async (result) => {
        await after?.(result);
        if (ready) onReady();
      }));
    } catch (e) {
      setError(accountErrorText(e, t));
    } finally {
      setLoading(false);
    }
  };

  const [bindingLost, setBindingLost] = useState(false);
  const auth = useSystemAuthPrompt(isLocked && !addOnly && !!systemAuth, async (reason) => {
    const r = await unlockWithSystemAuth(reason);
    if (r === "server-blocked") blockServer();
    if (r === "invalidated") setBindingLost(true);
    return r;
  }, onReady);
  // The Hello button is disabled after a TPM refusal, so the master password takes the focus.
  const passwordInput = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (auth.outcome === "not-hardware") passwordInput.current?.focus();
  }, [auth.outcome]);

  // ── Vault present but unreadable ─────────────────────────────────────────

  if (unreadable) {
    const setAside = () =>
      wrap(async () => {
        const { quarantineVault } = await import("@/services/vault");
        const backup = await quarantineVault();
        addToast({
          source: APP_SOURCE,
          type: "toast",
          message: t("layout.auth.vaultSetAsideToast", { file: backup }),
          severity: "info",
          duration: 8000,
        });
        window.location.reload();
      });

    // No password was ever asked for, so there is no other one to try and no
    // cloud copy to re-download: the backups below are the only way back.
    const noPassword = unreadable === "no-password";

    return (
      <Layout>
        <p className="text-sm mb-2 text-center text-(--t-text-bright)">
          {t("layout.auth.vaultUnreadableTitle")}
        </p>
        <p className="text-xs mb-4 text-center leading-relaxed text-(--t-text-secondary)">
          {t(noPassword ? "layout.auth.vaultUnreadableBodyNoPassword" : "layout.auth.vaultUnreadableBody")}
        </p>
        <ErrorMsg msg={error} />
        <ActionButton
          icon={noPassword ? "lucide:archive" : "lucide:cloud-download"}
          label={t(noPassword ? "layout.auth.vaultSetAsideLocal" : "layout.auth.vaultSetAside")}
          sub={t(noPassword ? "layout.auth.vaultSetAsideLocalSub" : "layout.auth.vaultSetAsideSub")}
          primary
          loading={loading}
          onClick={setAside}
        />
        {!noPassword && (
          <button
            type="button"
            onClick={() => { setUnreadable(null); setError(""); setPassword(""); }}
            className="mt-1 text-xs w-full text-center transition-colors text-(--t-text-dim) hover:text-(--t-text-primary)"
          >
            {t("layout.auth.vaultUnreadableRetry")}
          </button>
        )}
        <VaultBackups currentReadable={false} hideWhenEmpty className="mt-4 w-full text-left" />
      </Layout>
    );
  }

  // ── Second factor (the server accepted the password) ─────────────────────

  if (twoFactor.challenge) {
    const { resume } = twoFactor.challenge;
    return (
      <Layout>
        <TwoFactorStep
          challenge={{ ...twoFactor.challenge, resume: (proof) => unlessUnreadable(() => resume(proof)) }}
          onCancel={() => { twoFactor.cancel(); provider.cancel(); }}
          inputClassName={INPUT_CLASS}
        />
      </Layout>
    );
  }

  // ── Locked (vault exists, need password) ─────────────────────────────────

  if (isLocked && !addOnly) {
    const submit = async (e: React.FormEvent) => {
      e.preventDefault();
      const typed = passwordPrompt.read(password);
      await wrap(() => login(typed), async () => {
        // Without a remembered copy there is nothing to seal later, so seal the typed one now.
        if (bindingLost || !(await keepsPlainPassword())) {
          await rebindAfterPassword(typed, t("layout.appLock.sealReason"));
        }
      });
    };
    return (
      <Layout>
        <p className="text-xs mb-4 text-center text-(--t-text-secondary)">
          {t("layout.auth.unlockPrompt")}
        </p>
        <SystemAuthButton auth={auth} loading={loading} />
        <form onSubmit={submit} className="w-full space-y-2">
          <Input type="password" placeholder={passwordPrompt.placeholder} value={password}
            onChange={setPassword} autoFocus={!systemAuth} inputRef={passwordInput} />
          <ErrorMsg msg={error} />
          <SubmitBtn loading={loading} label={t("layout.auth.unlock")} />
        </form>
        <button
          type="button"
          onClick={() => void import("@/services/resetDevice").then((m) => m.resetDevice())}
          className="mt-1 text-xs w-full text-center transition-colors text-(--t-text-dim) hover:text-(--t-status-error)"
        >
          {t("layout.auth.resetVault")}
        </button>
      </Layout>
    );
  }

  // ── Enrolment token (first launch) ───────────────────────────────────────

  if (view === "enroll" && enroll) {
    // Once the form has signed in, there is an account to open instead of the generic home.
    const skip = async () => ((await isServerMode().catch(() => false)) ? onReady() : reset("home"));
    return (
      <Layout>
        {enrolled
          ? <EnrollOutcome {...enrolled} onContinue={onReady} />
          : <EnrollForm key={enroll.token.id} token={enroll.token} source={enroll.source} host="page" activeAccount="none"
              onDone={(outcome, result) => setEnrolled({ outcome, ...result })} onSkip={() => void skip()} onBusyChange={setEnrollBusy} />}
      </Layout>
    );
  }

  // ── Google or GitHub, once the browser was opened ────────────────────────

  if (provider.step) {
    return (
      <Layout onBack={canLeaveStep(provider) ? provider.cancel : undefined}>
        <ProviderSteps flow={provider} />
      </Layout>
    );
  }

  // ── Home (first launch) ──────────────────────────────────────────────────

  const offersProviders = provider.providers.length > 0;
  if (view === "home") {
    return (
      <Layout>
        <p className="text-xs mb-6 text-center text-(--t-text-secondary)">
          {t("layout.auth.chooseHowToUse")}
        </p>

        {savedAccounts.length > 0 && (
          <>
            <p className="px-1 pb-1.5 text-3xs font-semibold uppercase section-label tracking-wide text-(--t-text-dim)">
              {t("layout.auth.savedAccounts")}
            </p>
            <div className="p-1 rounded-xl bg-(--t-bg-elevated) border border-(--t-border)">
              {savedAccounts.map((account) => (
                <SavedAccountItem
                  key={account.account_id}
                  account={account}
                  loading={switchingTo === account.account_id}
                  onSelect={() => void continueAs(account)}
                  onRemove={() => requestRemove(account)}
                />
              ))}
            </div>
            <ErrorMsg msg={error} />
            <OrDivider />
            {removeModal}
          </>
        )}

        <ActionButton
          icon="lucide:zap"
          label={t("layout.auth.getStarted")}
          sub={t("layout.auth.getStartedSub", { context: lanContext })}
          primary={savedAccounts.length === 0}
          loading={loading}
          onClick={() => wrap(createLocalAccountNoPassword)}
        />
        {savedAccounts.length === 0 && <ErrorMsg msg={error} />}

        <OrDivider />

        {offersProviders && <div className="mb-2"><ProviderButtons flow={provider} compact disabled={loading} /></div>}
        <ActionButton
          icon={offersProviders ? "lucide:mail" : "lucide:cloud"}
          label={t(offersProviders ? "layout.provider.continueWithEmail" : "layout.auth.cloudAccount")}
          sub={t("layout.auth.cloudAccountSub", { context: lanContext })}
          onClick={() => reset("cloud", "signup")}
        />

        <p className="mt-4 text-xs text-center text-(--t-text-secondary)">
          {t("layout.auth.addAccountLater")}
        </p>
        {offersProviders && <AgreeToTerms />}
        <SwitchModeLink prompt={t("layout.auth.alreadyHaveAccount")} label={t("layout.auth.signIn")} onClick={() => reset("cloud", "signin")} />
        <EnrollTokenEntry onToken={(token) => { setEnroll({ token, source: "paste" }); setView("enroll"); }} />
      </Layout>
    );
  }

  // ── Cloud (merged sign-up / sign-in) ─────────────────────────────────────

  if (view === "cloud") {
    const isSignup = cloudMode === "signup";
    const { value: accountEmail, locked: emailLocked } = invite.email(email, isSignup);

    const submit = async (e: React.FormEvent) => {
      e.preventDefault();
      const invalidEmail = emailError(accountEmail, t);
      if (invalidEmail) { setError(invalidEmail); return; }
      const normalizedUrl = resolveServerUrl(serverUrl);
      if (isSignup) {
        const invalidPassword = newPasswordProblem(password, confirm, t);
        if (invalidPassword) { setError(invalidPassword); return; }
        if (!addOnly) await wrap(invite.askOnClosed(async () => {
          await createServerAccount(accountEmail, password, normalizedUrl, invite.credential);
          addToast({
            source: APP_SOURCE,
            type: "toast",
            message: t("layout.auth.accountCreatedToast"),
            severity: "info",
            duration: 5000,
          });
        }));
      } else if (!addOnly) {
        await wrap(() => tryAsTyped(password, (typed) => login(typed, email, normalizedUrl)));
      }
      if (addOnly) {
        await wrap(
          invite.askOnClosed(() =>
            isSignup
              ? authenticateServerAccount("register", accountEmail, password, normalizedUrl, invite.credential)
              : tryAsTyped(password, (typed) => authenticateServerAccount("signin", accountEmail, typed, normalizedUrl))),
          ({ account }) => addAccount(account, pendingSecret.current),
          false,
        );
      }
    };

    return (
      <Layout onBack={addOnly ? undefined : () => reset("home")}>
        <p className="text-xs mb-4 text-center text-(--t-text-secondary)">
          {isSignup ? t("layout.auth.signupPrompt", { context: lanContext }) : t("layout.auth.signinPrompt")}
        </p>
        {offersProviders && <><ProviderButtons flow={provider} disabled={loading} /><OrDivider /></>}
        <form onSubmit={submit} className="w-full space-y-2">
          <Input type="email" placeholder={t("layout.auth.emailPlaceholder")} value={accountEmail}
            onChange={setEmail} autoFocus disabled={emailLocked} />
          <Input type="password" placeholder={isSignup ? t("layout.auth.masterPasswordMinPlaceholder") : t("layout.auth.masterPasswordPlaceholder")}
            value={password} onChange={setPassword} />
          {isSignup && (
            <>
              <Input type="password" placeholder={t("layout.auth.confirmPasswordPlaceholder")} value={confirm} onChange={setConfirm} />
              <MasterPasswordNote />
            </>
          )}
          <ServerUrlField value={serverUrl} onChange={setServerUrl} inputClassName={INPUT_CLASS} locked={serverLocked} />
          {isSignup && <InvitationEntry state={invite.entry} />}
          <ErrorMsg msg={error} />
          <SubmitBtn loading={loading}
            label={isSignup ? invite.createLabel : t("layout.auth.signIn")} />
        </form>

        {isSignup
          ? <SwitchModeLink prompt={t("layout.auth.alreadyHaveAccount")} label={t("layout.auth.signIn")} onClick={() => { setCloudMode("signin"); setError(""); setConfirm(""); }} />
          : <SwitchModeLink prompt={t("layout.auth.newHere")} label={t("layout.auth.createAccount")} onClick={() => { setCloudMode("signup"); setError(""); }} />}

        {isSignup && (
          <p className="mt-2 text-xs text-center text-(--t-text-secondary) leading-relaxed">
            {t("layout.auth.e2eeNotice")}{" "}
            <button type="button" onClick={() => void openUrl("https://github.com/VoltiusApp/voltius")}
              className="text-(--t-accent) hover:underline">
              {t("layout.auth.openSource")}
            </button>
          </p>
        )}
        {isSignup && <AgreeToTerms className="" />}
      </Layout>
    );
  }

  return null;
}
