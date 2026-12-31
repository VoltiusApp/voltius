import { useEffect, useState, type ComponentProps, type FormEvent } from "react";
import { useTranslation } from "react-i18next";
import { DialogButton, HeroDialog } from "@/components/shared/AdaptiveDialog";
import { useUIStore, type CloudAuthMode } from "@/stores/uiStore";
import { authenticateServerAccount, getCurrentUserEmail, login } from "@/services/account";
import { addAccount } from "@/services/savedAccounts";
import { syncNow } from "@/services/sync";
import { ServerUrlField } from "@/components/shared/ServerUrlField";
import { TwoFactorStep, useTwoFactorChallenge } from "@/components/shared/TwoFactorStep";
import { resolveServerUrl, startingServerUrl } from "@/services/policy/serverPolicy";
import { accountErrorText } from "@/services/accountErrors";
import { usePolicyLock } from "@/stores/policyStore";
import { localSyncContext, usePlatform } from "@/utils/platform";
import { AgreeToTerms, Input, MasterPasswordNote, OrDivider, emailError, newPasswordProblem } from "./authParts";
import { usePasswordPrompt } from "@/hooks/usePasswordPrompt";
import { getAccountId } from "@/services/authTokens";
import { tryAsTyped } from "@/services/recoveryKey";
import { ProviderButtons, ProviderSteps, canLeaveStep, useProviderSignIn } from "./ProviderSignIn";
import { useLocalUpgrade } from "./useLocalUpgrade";
import { InvitationEntry, useInvitationSignup } from "./InvitationEntry";

const AUTH_INPUT_CLASS =
  "w-full px-3 py-2.5 rounded-lg text-sm outline-hidden bg-(--t-bg-input) border border-(--t-border) text-(--t-text-primary) focus:border-(--t-accent)";

export default function CloudAuthModal() {
  const { t } = useTranslation();
  const lanContext = localSyncContext(usePlatform());
  const open = useUIStore((s) => s.cloudAuthOpen);
  const purpose = useUIStore((s) => s.cloudAuthPurpose);
  const isAdd = purpose === "add";
  // The session this device held was ended by the server; the account itself is unchanged.
  const isReauth = purpose === "reauth";
  const mode = useUIStore((s) => (s.cloudAuthPurpose === "reauth" ? "signin" : s.cloudAuthMode));
  const setMode = useUIStore((s) => s.setCloudAuthMode);
  const onClose = useUIStore((s) => s.closeCloudAuth);

  const upgrade = useLocalUpgrade(open);
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [serverUrl, setServerUrl] = useState(startingServerUrl);
  const invite = useInvitationSignup(serverUrl);
  const serverLocked = usePolicyLock("server.url").locked;
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const twoFactor = useTwoFactorChallenge();
  const passwordPrompt = usePasswordPrompt();

  useEffect(() => {
    if (!open) return;
    if (isReauth) getCurrentUserEmail().then((current) => setEmail(current ?? "")).catch(() => {});
    setError("");
    twoFactor.cancel();
  }, [open, isReauth]);

  const isRegister = mode === "register";
  const finished = () => {
    onClose();
    setEmail("");
    setPassword("");
    setConfirm("");
  };
  const providerServer = resolveServerUrl(serverUrl);
  const provider = useProviderSignIn({
    serverUrl: providerServer,
    credential: invite.credential,
    registering: isRegister,
    newPassword: isAdd || upgrade.passwordMode === "new" ? "generated" : upgrade.passwordMode === "none" ? "stored" : "typed",
    register: async (address, secret, credential) => {
      if (isAdd) {
        const { account } = await invite.askOnClosed(() =>
          authenticateServerAccount("register", address, secret, providerServer, credential))();
        return { accountId: account.account_id, open: async () => { await addAccount(account); onClose(); } };
      }
      await invite.askOnClosed(() => upgrade.link(address, providerServer, secret, credential))();
      return { accountId: await getAccountId(), open: async () => finished() };
    },
    signIn: (address, secret, linkTicket) => isAdd
      ? twoFactor.run(() => authenticateServerAccount("signin", address, secret, providerServer, {}, linkTicket),
          async ({ account }) => { await addAccount(account); onClose(); })
      : twoFactor.run(() => upgrade.signIn(address, providerServer, secret, linkTicket), finished),
    showForm: () => setMode("register"),
  }, open && !isReauth && upgrade.ready);

  useEffect(() => { if (!open) provider.cancel(); }, [open]);

  if (!open) return null;

  // Adding creates an account from nothing, so it needs a password of its own.
  const needsNewPassword = isRegister && (isAdd || upgrade.passwordMode === "new");
  const needsCurrentPassword = isRegister && !isAdd && upgrade.passwordMode === "current";
  const { value: accountEmail, locked: emailLocked } = invite.email(email, isRegister);

  const switchMode = (next: CloudAuthMode) => {
    setMode(next);
    setError("");
    setPassword("");
    setConfirm("");
  };

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const invalidEmail = emailError(accountEmail, t);
    if (invalidEmail) { setError(invalidEmail); return; }
    const normalizedUrl = resolveServerUrl(serverUrl);

    if ((!isRegister || needsCurrentPassword) && password.length < 1) { setError(t("layout.cloudAuthModal.errorPasswordRequired")); return; }
    const invalidPassword = needsNewPassword ? newPasswordProblem(password, confirm, t) : "";
    if (invalidPassword) { setError(invalidPassword); return; }

    setLoading(true);
    setError("");
    try {
      if (isReauth) {
        await twoFactor.run(() => login(passwordPrompt.read(password)), async () => { await upgrade.connected(syncNow); finished(); });
      } else if (isAdd) {
        // Nothing of the current session is touched until the server accepts these.
        await twoFactor.run(
          invite.askOnClosed(() =>
            isRegister
              ? authenticateServerAccount("register", accountEmail, password, normalizedUrl, invite.credential)
              : tryAsTyped(password, (typed) => authenticateServerAccount("signin", accountEmail, typed, normalizedUrl))),
          async ({ account }) => {
            await addAccount(account);
            onClose();
          },
        );
      } else if (isRegister) {
        await invite.askOnClosed(() => upgrade.link(accountEmail, normalizedUrl, password, invite.credential))();
        finished();
      } else {
        await twoFactor.run(() => tryAsTyped(password, (typed) => upgrade.signIn(email, normalizedUrl, typed)), finished);
      }
    } catch (err) {
      setError(accountErrorText(err, t));
    } finally {
      setLoading(false);
    }
  };

  const title = isReauth
    ? t("layout.cloudAuthModal.reauthTitle")
    : isAdd
      ? t("layout.cloudAuthModal.addTitle")
      : isRegister ? t("layout.cloudAuthModal.registerTitle") : t("layout.cloudAuthModal.signinTitle");
  const description = isReauth
    ? t("layout.cloudAuthModal.reauthDesc")
    : isAdd
      ? t("layout.cloudAuthModal.addDesc")
      : isRegister ? t("layout.cloudAuthModal.registerDesc", { context: lanContext }) : t("layout.cloudAuthModal.signinDesc", { context: lanContext });

  return (
    <HeroDialog
      onClose={provider.step && !canLeaveStep(provider) ? () => {} : onClose}
      icon="lucide:cloud"
      title={title}
      body={description}
      className="flex flex-col gap-5 p-6"
      style={{ width: "min(27rem, 92vw)" }}
    >
      {twoFactor.challenge ? (
        <TwoFactorStep
          challenge={twoFactor.challenge}
          onCancel={() => { twoFactor.cancel(); provider.cancel(); }}
          inputClassName={AUTH_INPUT_CLASS}
          buttonClassName="py-2.5"
        />
      ) : provider.step ? (
        <div>
          <ProviderSteps flow={provider} inputClassName={AUTH_INPUT_CLASS} />
          {canLeaveStep(provider) && provider.step.kind !== "browser" && (
            <DialogButton tone="ghost" onClick={provider.cancel} className="w-full mt-2">{t("layout.auth.back")}</DialogButton>
          )}
        </div>
      ) : (<>
      {!isReauth && <div className="flex rounded-lg overflow-hidden border border-(--t-border)">
        {(["signin", "register"] as CloudAuthMode[]).map((next) => {
          const active = mode === next;
          return (
            <button
              key={next}
              type="button"
              onClick={() => switchMode(next)}
              className="flex-1 py-1.5 text-xs font-medium transition-colors"
              style={{ background: active ? "var(--t-accent)" : "var(--t-bg-elevated)", color: active ? "var(--t-on-accent)" : "var(--t-text-secondary)" }}
            >
              {next === "signin" ? t("layout.auth.signIn") : t("layout.auth.createAccount")}
            </button>
          );
        })}
      </div>}

      {provider.providers.length > 0 && !isReauth && (
        <div className="-mb-4">
          <ProviderButtons flow={provider} compact disabled={loading} />
          {isRegister && <AgreeToTerms />}
          <OrDivider />
        </div>
      )}

      <form onSubmit={submit} className="space-y-2">
        <AuthInput type="email" placeholder={t("layout.auth.emailPlaceholder")} value={accountEmail} onChange={setEmail}
          autoFocus={!isReauth} disabled={isReauth || emailLocked} />
        {(!isRegister || needsCurrentPassword) && (
          <AuthInput type="password" placeholder={isReauth ? passwordPrompt.placeholder : t("layout.auth.masterPasswordPlaceholder")} value={password} onChange={setPassword}
            autoFocus={isReauth} />
        )}
        {needsNewPassword && (
          <>
            <AuthInput type="password" placeholder={t("layout.cloudAuthModal.createMasterPasswordPlaceholder")} value={password} onChange={setPassword} />
            <AuthInput type="password" placeholder={t("layout.cloudAuthModal.confirmMasterPasswordPlaceholder")} value={confirm} onChange={setConfirm} />
            <MasterPasswordNote />
          </>
        )}

        {!isReauth && <ServerUrlField value={serverUrl} onChange={setServerUrl} inputClassName={AUTH_INPUT_CLASS} locked={serverLocked} />}
        {isRegister && <InvitationEntry state={invite.entry} inputClassName={AUTH_INPUT_CLASS} />}

        {error && <p role="alert" className="text-xs px-1 text-(--t-status-error)">{error}</p>}

        <DialogButton tone="primary" type="submit" disabled={loading} className="w-full">
          {loading
            ? t("layout.cloudAuthModal.pleaseWait")
            : isRegister ? invite.createLabel : t("layout.auth.signIn")}
        </DialogButton>
        <DialogButton tone="ghost" onClick={onClose} className="w-full">
          {t("common.action.cancel")}
        </DialogButton>
      </form>
      </>)}
    </HeroDialog>
  );
}

function AuthInput(props: Omit<ComponentProps<typeof Input>, "className">) {
  return <Input {...props} className={AUTH_INPUT_CLASS} />;
}
