import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Icon } from "@iconify/react";
import { ProviderIcon } from "@/components/shared/ProviderIcon";
import { RecoveryKeyToKeep } from "@/components/shared/SecretToKeep";
import { PasskeyWaiting, wasCancelled } from "@/components/shared/TwoFactorStep";
import type { SignupCredential } from "@/services/account";
import { accountErrorText } from "@/services/accountErrors";
import { cancelBrowserRoundTrip } from "@/services/browserRoundTrip";
import { requestApproval } from "@/services/deviceApproval";
import { expectCompanyEntry } from "@/services/companyEntry";
import { isCompanyProvider, type OfferedProvider } from "@/services/providerNames";
import { askProvider, findCompany, signInOffer, type ProviderResult, type SignInOffer } from "@/services/providerSignIn";
import { generateRecoveryKey } from "@/services/recoveryKey";
import { tryAsTyped } from "@/services/tryAsTyped";
import { expectRecoveryKey, rememberRecoveryKey } from "@/services/recoveryKeyState";
import { ExplainedInFormError } from "@/services/teamInvitation";
import { getEffectiveLockSettings } from "@/hooks/useEffectiveLockSettings";
import { isMobilePlatform, usePlatform } from "@/utils/platform";
import { keepsPlainPassword } from "@/services/vaultSecret";
import { AgreeToTerms, ErrorMsg, FormNote, INPUT_CLASS, Input, SubmitBtn } from "./authParts";

type Existing = Extract<ProviderResult, { outcome: "known" }>;
type Taken = Extract<ProviderResult, { outcome: "email_taken" }>;

type Step =
  | { kind: "company" }
  | { kind: "browser" }
  | { kind: "working" }
  | { kind: "create"; email: string; ticket: string }
  | { kind: "localPassword"; email: string; ticket: string; release: boolean }
  | { kind: "taken"; found: Taken }
  | { kind: "approve"; found: Existing; digits: string | null; confirm: ((typed: string) => void) | null }
  | { kind: "enterKey"; found: Existing }
  | { kind: "showKey"; email: string; ticket: string; release: boolean; recoveryKey: string; canWait: boolean };

export interface ProviderHost {
  serverUrl: string;
  credential: SignupCredential;
  /** False where people came to sign in: a provider account Voltius doesn't know is then confirmed first. */
  registering: boolean;
  /** A new account's password: a generated recovery key, or the one that already protects this device. */
  newPassword: "generated" | "stored" | "typed";
  register: (email: string, password: string, credential: SignupCredential) => Promise<{ accountId: string | null; open: () => Promise<void> }>;
  /** Resolves once signed in, or once the host shows its two-factor step. */
  signIn: (email: string, password: string, linkTicket?: string) => Promise<void>;
  /** Shows the sign-up form, whose invitation field explains why the server turned the sign-up away. */
  showForm: () => void;
}

const SERVER_TYPING_MS = 400;

const hasMasterPassword = (found: Existing) => found.uses_recovery_key === false;

const NOTHING_OFFERED: SignInOffer = { providers: [], company: false };

function useSignInOffer(serverUrl: string, enabled: boolean): SignInOffer {
  const [found, setFound] = useState<{ serverUrl: string; offer: SignInOffer } | null>(null);
  const first = useRef(true);
  useEffect(() => {
    if (!enabled) return;
    let alive = true;
    const look = () => void signInOffer(serverUrl).then((offer) => alive && setFound({ serverUrl, offer }));
    const timer = setTimeout(look, first.current ? 0 : SERVER_TYPING_MS);
    first.current = false;
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [serverUrl, enabled]);
  return found?.serverUrl === serverUrl ? found.offer : NOTHING_OFFERED;
}

export function useProviderSignIn(host: ProviderHost, enabled = true) {
  const { t } = useTranslation();
  const platform = usePlatform();
  const { providers, company } = useSignInOffer(host.serverUrl, enabled && platform !== null && !isMobilePlatform(platform));
  const [provider, setProvider] = useState<OfferedProvider | null>(null);
  const [step, setStep] = useState<Step | null>(null);
  const [error, setError] = useState("");
  // Bumped when the user leaves, so whatever was still running ends quietly.
  const attempt = useRef(0);
  const approval = useRef<{ cancel: () => void } | null>(null);
  // One per screen: after a failed attempt, the key the user already saved is the one that gets used.
  const recoveryKey = useRef("");

  const stop = () => {
    attempt.current += 1;
    approval.current?.cancel();
    approval.current = null;
    cancelBrowserRoundTrip();
  };
  useEffect(() => () => {
    attempt.current += 1;
    approval.current?.cancel();
  }, []);

  const cancel = () => {
    stop();
    setStep(null);
    setError("");
  };

  /** Runs `work`; a failure shows its message on `onFailure`, or back on the form. */
  const run = async (work: (current: () => boolean) => Promise<void>, onFailure: Step | null = null) => {
    const mine = ++attempt.current;
    const current = () => attempt.current === mine;
    setError("");
    try {
      await work(current);
    } catch (e) {
      if (!current()) return;
      if (e instanceof ExplainedInFormError) {
        setStep(null);
        return host.showForm();
      }
      setStep(onFailure);
      if (!wasCancelled(e)) setError(accountErrorText(e, t));
    }
  };

  const create = async (from: { email: string; ticket: string; release: boolean }, password: string, usesKey: boolean) => {
    setStep({ kind: "working" });
    return host.register(from.email, password, {
      ...host.credential,
      external: { ticket: from.ticket, uses_recovery_key: usesKey, ...(from.release && { release_unverified_email: true }) },
    });
  };

  /** The key is shown before the account exists, so nothing that goes wrong later can take it away. */
  const register = async (email: string, ticket: string, release = false) => {
    const from = { email, ticket, release };
    if (host.newPassword === "typed") return setStep({ kind: "localPassword", ...from });
    if (host.newPassword === "stored") return (await create(from, "", false)).open();
    recoveryKey.current ||= generateRecoveryKey();
    // Without a copy here, or with a lock that asks for it, putting it off would lose it.
    const canWait = (await keepsPlainPassword()) && getEffectiveLockSettings().sessionTimeoutMinutes === null;
    setStep({ kind: "showKey", ...from, recoveryKey: recoveryKey.current, canWait });
  };

  const start = (chosen: OfferedProvider) => {
    setProvider(chosen);
    setStep({ kind: "browser" });
    void run(async (current) => {
      const found = await askProvider(host.serverUrl, chosen);
      if (!current()) return;
      if (isCompanyProvider(chosen.id) && found.outcome !== "recently_deleted") {
        expectCompanyEntry(chosen, { serverUrl: host.serverUrl, email: found.email });
      }
      switch (found.outcome) {
        case "recently_deleted": throw new Error(t("layout.provider.recentlyDeleted"));
        case "new": return host.registering ? register(found.email, found.ticket) : setStep({ kind: "create", ...found });
        case "email_taken": return setStep({ kind: "taken", found });
        case "known": return hasMasterPassword(found) ? setStep({ kind: "enterKey", found }) : approve(found);
      }
    });
  };

  const chooseCompany = () => {
    setError("");
    setStep({ kind: "company" });
  };

  const startCompany = (email: string) =>
    run(async (current) => {
      const found = await findCompany(host.serverUrl, email);
      if (current()) start(found);
    }, { kind: "company" });

  const approve = (found: Existing) => {
    setStep({ kind: "approve", found, digits: null, confirm: null });
    void run(async (current) => {
      const asked = requestApproval({ serverUrl: host.serverUrl, accountId: found.account_id, ticket: found.ticket }, {
        showDigits: (digits) => { if (current()) setStep({ kind: "approve", found, digits, confirm: null }); },
        askConfirmation: () => new Promise((confirm) => {
          if (current()) setStep({ kind: "approve", found, digits: null, confirm });
        }),
      });
      approval.current = asked;
      const password = await asked.password;
      if (!current()) return;
      setStep({ kind: "working" });
      // Nobody typed it here, so this may become the last device that has it.
      expectRecoveryKey("received");
      await host.signIn(found.email, password);
    }, { kind: "enterKey", found });
  };

  const enterKey = (found: Existing) => {
    stop();
    setError("");
    setStep({ kind: "enterKey", found });
  };

  const withTyped = (typed: string, submit: (password: string) => Promise<void>, back: Step) =>
    run(() => tryAsTyped(typed, submit), back);

  return {
    providers, company, provider, step, error, start, chooseCompany, startCompany, cancel, enterKey, approve,
    create: (from: Extract<Step, { kind: "create" }>) => void run(() => register(from.email, from.ticket)),
    createWithLocalPassword: (from: Extract<Step, { kind: "localPassword" }>, password: string) =>
      run(async () => (await create(from, password, false)).open(), from),
    release: (found: Taken) => void run(() => register(found.email, found.ticket, true)),
    signInWithKey: (found: Existing, typed: string) =>
      withTyped(typed, (password) => {
        if (!hasMasterPassword(found)) expectRecoveryKey("saved");
        return host.signIn(found.email, password);
      }, { kind: "enterKey", found }),
    link: (found: Taken, typed: string) =>
      withTyped(typed, (password) => host.signIn(found.email, password, found.ticket), { kind: "taken", found }),
    leaveKey: (shown: Extract<Step, { kind: "showKey" }>, saved: boolean) => void run(async () => {
      const state = saved ? "saved" : "unsaved";
      expectRecoveryKey(state);
      const { accountId, open } = await create(shown, shown.recoveryKey, true);
      if (accountId) rememberRecoveryKey(accountId, state);
      await open();
    }, shown),
  };
}

type Flow = ReturnType<typeof useProviderSignIn>;

export function ProviderButtons({ flow, compact = false, disabled = false }: { flow: Flow; compact?: boolean; disabled?: boolean }) {
  const { t } = useTranslation();
  if (flow.providers.length === 0) return null;
  return (
    <div>
      <div className={compact ? "grid grid-cols-2 gap-2" : "space-y-2"}>
        {flow.providers.map((provider, i) => {
          const full = t("layout.provider.continueWith", { provider: provider.name });
          const fillsRow = compact && i === 0 && flow.providers.length % 2 === 1;
          return (
            <button key={provider.id} type="button" disabled={disabled} onClick={() => flow.start(provider)} aria-label={full}
              className={`btn btn-secondary w-full min-w-0 px-3 py-2 rounded-lg text-sm font-medium flex items-center justify-center gap-2 disabled:opacity-60 ${fillsRow ? "col-span-2" : ""}`}>
              <ProviderIcon provider={provider.id} />
              <span className="truncate">{compact && !fillsRow ? provider.name : full}</span>
            </button>
          );
        })}
      </div>
      {flow.company && <AltLink label={t("layout.provider.withCompany")} onClick={flow.chooseCompany} disabled={disabled} />}
      <ErrorMsg msg={flow.error} />
    </div>
  );
}

function Lead({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="mb-4 text-center">
      <p className="text-sm font-medium text-(--t-text-bright)">{title}</p>
      <p className="mt-1 text-xs leading-relaxed text-(--t-text-secondary)">{children}</p>
    </div>
  );
}

function Waiting({ label }: { label: string }) {
  return (
    <p role="status" className="flex items-center justify-center gap-2 text-xs text-(--t-text-muted) py-2">
      <Icon icon="lucide:loader-circle" width={14} className="animate-spin shrink-0" />
      {label}
    </p>
  );
}

function AltLink({ label, onClick, title, disabled }: { label: string; onClick: () => void; title?: string; disabled?: boolean }) {
  return (
    <button type="button" onClick={onClick} disabled={disabled} title={title}
      className="focus-ring mt-3 text-xs w-full text-center text-(--t-accent) hover:underline disabled:opacity-50 disabled:no-underline">
      {label}
    </button>
  );
}

function OneField({ type = "password", digits, placeholder, submitLabel, error, inputClassName, onSubmit }: {
  type?: "password" | "text" | "email";
  /** Exactly this many digits. */
  digits?: number;
  placeholder: string;
  submitLabel: string;
  error: string;
  inputClassName: string;
  onSubmit: (value: string) => Promise<void> | void;
}) {
  const [value, setValue] = useState("");
  const [busy, setBusy] = useState(false);
  const clean = digits ? value.replace(/\D/g, "") : value;
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!clean || busy) return;
    setBusy(true);
    await onSubmit(clean);
    setBusy(false);
  };
  return (
    <form onSubmit={(e) => void submit(e)} className="space-y-2">
      <Input type={type} placeholder={placeholder} value={value} onChange={setValue} autoFocus
        className={digits ? `${inputClassName} font-mono tracking-wider` : inputClassName} />
      <ErrorMsg msg={error} />
      <SubmitBtn loading={busy} label={submitLabel} disabled={digits ? clean.length !== digits : !clean} />
    </form>
  );
}

/** The screen for the current step; the host draws its own frame and back button around it. */
export function ProviderSteps({ flow, inputClassName = INPUT_CLASS }: { flow: Flow; inputClassName?: string }) {
  const { t } = useTranslation();
  const { step, error } = flow;
  const provider = flow.provider?.name;
  if (!step) return null;
  switch (step.kind) {
    case "company":
      return (
        <>
          <OneField type="email" placeholder={t("layout.provider.workEmailPlaceholder")} submitLabel={t("layout.provider.continue")} error={error}
            inputClassName={inputClassName} onSubmit={flow.startCompany} />
          <div className="mt-2"><FormNote icon="lucide:key-round">{t("layout.provider.companyNote")}</FormNote></div>
        </>
      );
    case "browser":
      return <PasskeyWaiting onCancel={flow.cancel} />;
    case "working":
      return <Waiting label={t("layout.cloudAuthModal.pleaseWait")} />;
    case "create":
      return (
        <>
          <Lead title={t("layout.provider.createTitle")}>{t("layout.provider.createBody", { email: step.email })}</Lead>
          <form onSubmit={(e) => { e.preventDefault(); flow.create(step); }}>
            <SubmitBtn loading={false} label={t("layout.auth.createAccount")} />
          </form>
          <AgreeToTerms />
        </>
      );
    case "localPassword":
      return (
        <>
          <Lead title={t("layout.provider.localPasswordTitle")}>{t("layout.provider.localPasswordBody")}</Lead>
          <OneField placeholder={t("layout.auth.masterPasswordPlaceholder")} submitLabel={t("layout.auth.createAccount")} error={error}
            inputClassName={inputClassName} onSubmit={(password) => flow.createWithLocalPassword(step, password)} />
        </>
      );
    case "taken":
      return (
        <>
          <Lead title={t("layout.provider.takenTitle")}>{t("layout.provider.takenBody", { email: step.found.email, provider })}</Lead>
          <OneField placeholder={t("layout.auth.masterPasswordPlaceholder")} submitLabel={t("layout.provider.connect", { provider })} error={error}
            inputClassName={inputClassName} onSubmit={(password) => flow.link(step.found, password)} />
          {step.found.can_release && (
            <AltLink label={t("layout.provider.notMine")} onClick={() => flow.release(step.found)} />
          )}
        </>
      );
    case "approve":
      return (
        <>
          <Lead title={t("layout.provider.approveTitle")}>
            {t(step.confirm ? "layout.provider.confirmBody" : step.digits ? "layout.provider.digitsBody" : "layout.provider.openOtherBody")}
          </Lead>
          {step.digits && (
            <p className="text-center text-4xl font-semibold tabular-nums tracking-widest text-(--t-text-primary) py-2 select-text">
              {step.digits.slice(0, 3)} {step.digits.slice(3)}
            </p>
          )}
          {step.confirm
            ? <OneField type="text" digits={3} placeholder={t("layout.provider.confirmPlaceholder")} submitLabel={t("layout.auth.signIn")}
                error={error} inputClassName={inputClassName} onSubmit={step.confirm} />
            : <Waiting label={t("layout.provider.waitingOther")} />}
          <AltLink label={t(hasMasterPassword(step.found) ? "layout.provider.usePassword" : "layout.provider.useKey")} onClick={() => flow.enterKey(step.found)} />
        </>
      );
    case "enterKey": {
      const text = hasMasterPassword(step.found)
        ? { title: "layout.provider.localPasswordTitle", body: "layout.provider.passwordBody", field: "layout.auth.masterPasswordPlaceholder" }
        : { title: "layout.provider.keyTitle", body: "layout.provider.keyBody", field: "layout.recoveryKey.placeholder" };
      return (
        <>
          <Lead title={t(text.title)}>{t(text.body, { provider })}</Lead>
          <OneField placeholder={t(text.field)} submitLabel={t("layout.auth.signIn")} error={error}
            inputClassName={inputClassName} onSubmit={(typed) => flow.signInWithKey(step.found, typed)} />
          <AltLink label={t("layout.provider.useDevice")} onClick={() => flow.approve(step.found)} />
        </>
      );
    }
    case "showKey":
      return (
        <>
          <Lead title={t("layout.recoveryKey.title")}>{t("layout.recoveryKey.body")}</Lead>
          <RecoveryKeyToKeep recoveryKey={step.recoveryKey} onDone={() => flow.leaveKey(step, true)} />
          <ErrorMsg msg={error} />
          <button type="button" onClick={() => flow.leaveKey(step, false)} disabled={!step.canWait}
            title={step.canWait ? undefined : t("layout.recoveryKey.cannotWait")}
            className="focus-ring mt-3 text-xs w-full text-center text-(--t-text-dim) hover:text-(--t-text-primary) disabled:opacity-50">
            {t("layout.recoveryKey.later")}
          </button>
        </>
      );
  }
}

/** The server may already be creating the account or the session. */
export const canLeaveStep = (flow: Flow): boolean => !!flow.step && flow.step.kind !== "working";
