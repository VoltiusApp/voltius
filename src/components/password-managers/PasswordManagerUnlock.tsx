import { useState } from "react";
import { useTranslation } from "react-i18next";
import { formInputClass, formInputStyle } from "@/components/shared/Panel";
import { pmUnlock } from "@/services/passwordManagers/api";
import type { PmPasswordManager } from "@/services/passwordManagers/managers";

const k = (key: string) => `importExport.passwordManagers.${key}`;

/** The password Voltius asks for itself (Bitwarden's master password), in Import and in Settings. */
export function PasswordManagerUnlock({ manager, onUnlocked }: { manager: PmPasswordManager; onUnlocked: () => void }) {
  const { t } = useTranslation();
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async () => {
    setBusy(true);
    setError(null);
    try {
      await pmUnlock(manager, password);
      setPassword("");
      onUnlocked();
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <form className="flex flex-col gap-2" onSubmit={(e) => { e.preventDefault(); void submit(); }} data-pm-unlock={manager}>
      <div className="flex gap-2 items-center">
        <input
          type="password"
          aria-label={t(k("masterPassword"))}
          placeholder={t(k("masterPassword"))}
          className={formInputClass}
          style={formInputStyle}
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          autoFocus
        />
        <button type="submit" disabled={busy || !password} className="px-3 py-2 text-sm rounded-lg bg-(--t-accent) text-(--t-on-accent) disabled:opacity-50">
          {t(k("unlock"))}
        </button>
      </div>
      {error && <p className="text-sm text-(--t-status-error)" role="alert">{error}</p>}
    </form>
  );
}
