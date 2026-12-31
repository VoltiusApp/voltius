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
import { PROVIDER_NAMES, type Provider } from "@/services/providerNames";
import { askProvider, providersOf, type ProviderResult } from "@/services/providerSignIn";
import { generateRecoveryKey, parseRecoveryKey } from "@/services/recoveryKey";
import { rememberRecoveryKey } from "@/services/recoveryKeyMemory";
import { TwoFactorRequiredError } from "@/services/twoFactorProof";
import { keepsPlainPassword } from "@/services/vaultSecret";
import { AgreeToTerms, ErrorMsg, INPUT_CLASS, Input, SubmitBtn } from "./authParts";

type Existing = Extract<ProviderResult, { account_id: string }>;
type Taken = Extract<ProviderResult, { outcome: "email_taken" }>;

type Step =
  | { kind: "browser" }
  | { kind: "working" }
  | { kind: "create"; email: string; ticket: string }
  | { kind: "localPassword"; email: string; ticket: string; release: boolean }
  | { kind: "taken"; found: Taken }
  | { kind: "approve"; found: Existing; digits: string | null; confirm: ((typed: string) => void) | null }
  | { kind: "enterKey"; found: Existing }
  | { kind: "showKey"; recoveryKey: string; accountId: string | null; canWait: boolean; open: () => Promise<void> };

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
}

const SERVER_TYPING_MS = 400;

function useProviders(serverUrl: string, enabled: boolean): Provider[] {
  const [found, setFound] = useState<{ serverUrl: string; providers: Provider[] } | null>(null);
  const first = useRef(true);
  useEffect(() => {
    if (!enabled) return;
    let alive = true;
    const look = () => void providersOf(serverUrl).then((providers) => alive && setFound({ serverUrl, providers }));
    const timer = setTimeout(look, first.current ? 0 : SERVER_TYPING_MS);
    first.current = false;
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [serverUrl, enabled]);
  return found?.serverUrl === serverUrl ? found.providers : [];
}

export function useProviderSignIn(host: ProviderHost, enabled = true) {
  const { t } = useTranslation();
  const providers = useProviders(host.serverUrl, enabled);
  const [provider, setProvider] = useState<Provider>("google");
  const [step, setStep] = useState<Step | null>(null);
  const [error, setError] = useState("");
  // Bumped when the user leaves, so whatever was still running ends quietly.
  const attempt = useRef(0);
  const approval = useRef<{ cancel: () => void } | null>(null);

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
      setStep(onFailure);
      if (!wasCancelled(e)) setError(accountErrorText(e, t));
    }
  };

  const create = async (email: string, ticket: string, typed = "", release = false) => {
    setStep({ kind: "working" });
    const generated = host.newPassword === "generated";
    const password = generated ? generateRecoveryKey() : typed;
    const created = await host.register(email, password, {
      ...host.credential,
      external: { ticket, uses_recovery_key: generated, ...(release && { release_unverified_email: true }) },
    });
    if (!generated) return created.open();
    if (created.accountId) rememberRecoveryKey(created.accountId, "unsaved");
    setStep({
      kind: "showKey", recoveryKey: password, accountId: created.accountId, open: created.open,
      // A device that keeps no copy would lose the key with this screen.
      canWait: await keepsPlainPassword(),
    });
  };

  const register = async (email: string, ticket: string, release = false) => {
    if (host.newPassword === "typed") return setStep({ kind: "localPassword", email, ticket, release });
    await create(email, ticket, "", release);
  };

  const start = (chosen: Provider) => {
    setProvider(chosen);
    setStep({ kind: "browser" });
    void run(async (current) => {
      const found = await askProvider(host.serverUrl, chosen);
      if (!current()) return;
      switch (found.outcome) {
        case "recently_deleted": throw new Error(t("layout.provider.recentlyDeleted"));
        case "new": return host.registering ? register(found.email, found.ticket) : setStep({ kind: "create", ...found });
        case "email_taken": return setStep({ kind: "taken", found });
        case "known": return approve(found);
      }
    });
  };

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
      await host.signIn(found.email, password);
    }, { kind: "enterKey", found });
  };

  const enterKey = (found: Existing) => {
    stop();
    setError("");
    setStep({ kind: "enterKey", found });
  };

  const withTyped = (typed: string, submit: (password: string) => Promise<void>, back: Step) => run(async () => {
    try {
      await submit(typed);
    } catch (e) {
      // Tried second: a chosen password can look like a badly typed key.
      const key = parseRecoveryKey(typed);
      if (e instanceof TwoFactorRequiredError || !key || key === typed) throw e;
      await submit(key);
    }
  }, back);

  return {
    providers, provider, step, error, start, cancel, enterKey, approve,
    create: (from: Extract<Step, { kind: "create" }>) => void run(() => register(from.email, from.ticket)),
    createWithLocalPassword: (from: Extract<Step, { kind: "localPassword" }>, password: string) =>
      run(() => create(from.email, from.ticket, password, from.release), from),
    release: (found: Taken) => void run(() => register(found.email, found.ticket, true)),
    signInWithKey: (found: Existing, typed: string) =>
      withTyped(typed, (password) => host.signIn(found.email, password), { kind: "enterKey", found }),
    link: (found: Taken, typed: string) =>
      withTyped(typed, (password) => host.signIn(found.email, password, found.ticket), { kind: "taken", found }),
    leaveKey: (shown: Extract<Step, { kind: "showKey" }>, saved: boolean) => {
      if (saved && shown.accountId) rememberRecoveryKey(shown.accountId, "saved");
      void run(shown.open, shown);
    },
  };
}

type Flow = ReturnType<typeof useProviderSignIn>;

export function ProviderButtons({ flow, compact = false, disabled = false }: { flow: Flow; compact?: boolean; disabled?: boolean }) {
  const { t } = useTranslation();
  if (flow.providers.length === 0) return null;
  return (
    <div>
      <div className={compact ? "grid grid-cols-2 gap-2" : "space-y-2"}>
        {flow.providers.map((provider) => (
          <button key={provider} type="button" disabled={disabled} onClick={() => flow.start(provider)}
            aria-label={t("layout.provider.continueWith", { provider: PROVIDER_NAMES[provider] })}
            className="btn btn-secondary w-full py-2 rounded-lg text-sm font-medium flex items-center justify-center gap-2 disabled:opacity-60">
            <ProviderIcon provider={provider} />
            {compact ? PROVIDER_NAMES[provider] : t("layout.provider.continueWith", { provider: PROVIDER_NAMES[provider] })}
          </button>
        ))}
      </div>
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

function OneField({ secret = true, digits, placeholder, submitLabel, error, inputClassName, onSubmit }: {
  secret?: boolean;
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
      <Input type={secret ? "password" : "text"} placeholder={placeholder} value={value} onChange={setValue} autoFocus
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
  const provider = PROVIDER_NAMES[flow.provider];
  if (!step) return null;
  switch (step.kind) {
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
            ? <OneField secret={false} digits={3} placeholder={t("layout.provider.confirmPlaceholder")} submitLabel={t("layout.auth.signIn")}
                error={error} inputClassName={inputClassName} onSubmit={step.confirm} />
            : <Waiting label={t("layout.provider.waitingOther")} />}
          <AltLink label={t("layout.provider.useKey")} onClick={() => flow.enterKey(step.found)} />
        </>
      );
    case "enterKey":
      return (
        <>
          <Lead title={t("layout.provider.keyTitle")}>{t("layout.provider.keyBody")}</Lead>
          <OneField placeholder={t("layout.recoveryKey.placeholder")} submitLabel={t("layout.auth.signIn")} error={error}
            inputClassName={inputClassName} onSubmit={(typed) => flow.signInWithKey(step.found, typed)} />
          <AltLink label={t("layout.provider.useDevice")} onClick={() => flow.approve(step.found)} />
        </>
      );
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

/** Steps that finished something can't be backed out of. */
export const canLeaveStep = (flow: Flow): boolean => !!flow.step && !["working", "showKey"].includes(flow.step.kind);
