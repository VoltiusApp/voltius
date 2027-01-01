import { useEffect, useState, type FormEvent } from "react";
import { useTranslation } from "react-i18next";
import { INPUT_CLASS } from "@/components/layout/authParts";
import { ProviderIcon } from "@/components/shared/ProviderIcon";
import {
  EMPTY_TWO_FACTOR_ENTRY, PasskeyWaiting, TwoFactorField, entryProof, usePasskeyCeremony, wasCancelled, type TwoFactorEntry,
} from "@/components/shared/TwoFactorStep";
import { usePasswordPrompt } from "@/hooks/usePasswordPrompt";
import { deriveAuthKey } from "@/services/account";
import { getAccountId } from "@/services/authTokens";
import { isCompanyProvider, type OfferedProvider } from "@/services/providerNames";
import { askProvider, linkProvider, linkedProviders, unlinkProvider, type LinkedProvider } from "@/services/providerSignIn";
import { readStoredPassword } from "@/services/recoveryKeyMemory";
import { recoveryKeyState } from "@/services/recoveryKeyState";
import { useServerSignInProviders } from "@/services/serverCapabilities";
import { requireServerUrl } from "@/services/teamObjects";
import { factorMethods, getFactors, passkeyStepUp } from "@/services/twoFactor";
import type { TwoFactorMethod, TwoFactorProof } from "@/services/twoFactorProof";
import { useRecoveryKeyPrompt } from "@/stores/recoveryKeyPromptStore";
import ChangeMasterPasswordModal from "./ChangeMasterPasswordModal";
import { ActionItem, FormButtons, SettingRow, SettingsDialog, SettingsGroup, SettingsInput } from "./shared";

interface Props {
  usesRecoveryKey: boolean;
  twoFactorEnabled: boolean;
  /** The account now has a master password instead of a recovery key. */
  onPasswordChosen: () => void;
}

/** The sign-in providers connected to the account, and the recovery key of one that never chose a password. */
export function SignInMethodsSettings({ usesRecoveryKey, twoFactorEnabled, onPasswordChosen }: Props) {
  const { t } = useTranslation();
  const offered = useServerSignInProviders();
  const [linked, setLinked] = useState<LinkedProvider[] | null>(null);
  const [waiting, setWaiting] = useState(false);
  const [change, setChange] = useState<{ provider: OfferedProvider; ticket: string | null } | null>(null);
  const [error, setError] = useState("");

  const reload = () => linkedProviders().then(setLinked).catch((e) => setError(messageOf(e)));
  useEffect(() => { if (offered.length) void reload(); }, [offered.length]);

  // A company's provider is only connected from the sign-in screen, but can be let go here.
  const companies = (linked ?? []).filter((l) => isCompanyProvider(l.provider)).map((l) => ({ id: l.provider, name: l.name ?? l.email }));

  const connect = async (provider: OfferedProvider) => {
    setError("");
    setWaiting(true);
    try {
      const found = await askProvider(await requireServerUrl(), provider);
      // Whatever the server found, linking is refused there if the provider account belongs to someone else.
      if (found.outcome === "recently_deleted") throw new Error(t("layout.provider.recentlyDeleted"));
      setChange({ provider, ticket: found.ticket });
    } catch (e) {
      if (!wasCancelled(e)) setError(messageOf(e));
    } finally {
      setWaiting(false);
    }
  };

  return (
    <div className="space-y-2">
      {offered.length > 0 && (
        <SettingsGroup title={t("settings.account.signInMethods.title")} divided>
          {[...offered, ...companies].map((provider) => {
            const held = linked?.find((l) => l.provider === provider.id);
            return (
              <SettingRow key={provider.id} title={<span className="flex items-center gap-2"><ProviderIcon provider={provider.id} />{provider.name}</span>}
                desc={held?.email ?? (linked ? t("settings.account.signInMethods.notConnected") : "…")}>
                <button type="button" disabled={!linked || waiting}
                  onClick={() => (held ? setChange({ provider, ticket: null }) : void connect(provider))}
                  className="shrink-0 h-8 px-3 rounded-lg text-xs font-medium btn btn-secondary disabled:opacity-60">
                  {t(held ? "settings.account.signInMethods.disconnect" : "settings.account.signInMethods.connect")}
                </button>
              </SettingRow>
            );
          })}
        </SettingsGroup>
      )}
      {waiting && <PasskeyWaiting />}
      {error && <p role="alert" className="text-xs px-1 text-(--t-status-error)">{error}</p>}
      {usesRecoveryKey && <RecoveryKeyRows twoFactorEnabled={twoFactorEnabled} onPasswordChosen={onPasswordChosen} />}
      {change && (
        <ConfirmChange {...change} usesRecoveryKey={usesRecoveryKey} twoFactorEnabled={twoFactorEnabled}
          onClose={() => setChange(null)} onDone={() => { setChange(null); void reload(); }} />
      )}
    </div>
  );
}

const messageOf = (e: unknown) => (e instanceof Error ? e.message : String(e));

function RecoveryKeyRows({ twoFactorEnabled, onPasswordChosen }: { twoFactorEnabled: boolean; onPasswordChosen: () => void }) {
  const { t } = useTranslation();
  const [accountId, setAccountId] = useState<string | null>(null);
  const [replacing, setReplacing] = useState<string | null>(null);
  const [missing, setMissing] = useState(false);
  // Re-read after the dialog that can change it closes.
  const shown = useRecoveryKeyPrompt((s) => s.shown);
  useEffect(() => { void getAccountId().then(setAccountId).catch(() => {}); }, []);
  const unsaved = !shown && recoveryKeyState(accountId) === "unsaved";

  const show = async () => {
    const key = await readStoredPassword();
    setMissing(!key);
    if (key && accountId) void useRecoveryKeyPrompt.getState().ask({ accountId, key });
  };

  return (
    <>
      <ActionItem icon="lucide:key-round" label={t("settings.account.signInMethods.recoveryKey")}
        sub={t(missing ? "settings.account.signInMethods.recoveryKeyMissing"
          : unsaved ? "settings.account.signInMethods.recoveryKeyUnsaved" : "settings.account.signInMethods.recoveryKeySub")}
        onClick={() => void show()} />
      <ActionItem icon="lucide:lock" label={t("settings.account.signInMethods.usePassword")} sub={t("settings.account.signInMethods.usePasswordSub")}
        onClick={() => void readStoredPassword().then((key) => setReplacing(key ?? ""))} />
      {replacing !== null && (
        <ChangeMasterPasswordModal recoveryKey={replacing} twoFactorEnabled={twoFactorEnabled} onChanged={onPasswordChosen}
          onClose={() => setReplacing(null)} />
      )}
    </>
  );
}

function ConfirmChange({ provider, ticket, usesRecoveryKey, twoFactorEnabled, onClose, onDone }: {
  provider: OfferedProvider;
  /** Set when connecting; null when disconnecting. */
  ticket: string | null;
  usesRecoveryKey: boolean;
  twoFactorEnabled: boolean;
  onClose: () => void;
  onDone: () => void;
}) {
  const { t } = useTranslation();
  const passwordPrompt = usePasswordPrompt();
  const [asksPassword, setAsksPassword] = useState(!usesRecoveryKey);
  const [password, setPassword] = useState("");
  const [entry, setEntry] = useState<TwoFactorEntry>(EMPTY_TWO_FACTOR_ENTRY);
  const [methods, setMethods] = useState<TwoFactorMethod[]>(["totp", "recovery"]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const passkey = usePasskeyCeremony();

  useEffect(() => {
    if (twoFactorEnabled) void getFactors(true).then((held) => setMethods(factorMethods(held))).catch(() => {});
  }, [twoFactorEnabled]);

  const submit = async (getProof: () => Promise<TwoFactorProof | null>) => {
    setBusy(true);
    setError("");
    try {
      const secret = asksPassword ? passwordPrompt.read(password) : await readStoredPassword();
      if (!secret) return setAsksPassword(true);
      const authKey = await deriveAuthKey(secret);
      const proof = twoFactorEnabled ? await getProof() : null;
      await (ticket ? linkProvider(ticket, authKey, proof) : unlinkProvider(provider.id, authKey, proof));
      onDone();
    } catch (e) {
      if (!wasCancelled(e)) setError(messageOf(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <SettingsDialog title={t(ticket ? "settings.account.signInMethods.connectTitle" : "settings.account.signInMethods.disconnectTitle", { provider: provider.name })} onClose={onClose}>
      <form className="space-y-2" onSubmit={(e: FormEvent) => { e.preventDefault(); void submit(async () => entryProof(entry)); }}>
        <p className="text-xs leading-relaxed text-(--t-text-dim)">
          {t(ticket ? "settings.account.signInMethods.connectBody" : "settings.account.signInMethods.disconnectBody", { provider: provider.name })}
        </p>
        {asksPassword && <SettingsInput type="password" placeholder={passwordPrompt.placeholder} value={password} onChange={setPassword} autoFocus />}
        {twoFactorEnabled && (
          <TwoFactorField entry={entry} onChange={setEntry} inputClassName={INPUT_CLASS} methods={methods}
            passkey={{ start: () => void submit(() => passkey.track(passkeyStepUp)), waiting: passkey.waiting }} />
        )}
        {error && <p role="alert" className="text-xs text-(--t-status-error)">{error}</p>}
        <FormButtons onCancel={onClose} submitting={busy}
          submitLabel={t(ticket ? "settings.account.signInMethods.connect" : "settings.account.signInMethods.disconnect")} />
      </form>
    </SettingsDialog>
  );
}
