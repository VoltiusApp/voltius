import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Toggle } from "@/components/shared/Toggle";
import { formInputClass, formInputStyle, formLabelClass, formLabelStyle } from "@/components/shared/Panel";
import { parseTotpSecret, totpCode, totpWindow } from "@/services/totp";

/** The code for `secret` right now, refreshed each period; null while the secret is unusable. */
function useCurrentCode(secret: string): string | null {
  const [code, setCode] = useState<string | null>(null);
  useEffect(() => {
    const params = parseTotpSecret(secret);
    if (!params) {
      setCode(null);
      return;
    }
    let alive = true;
    const tick = () => {
      void totpCode(params, totpWindow(params, Date.now())).then((c) => alive && setCode(c));
    };
    tick();
    const id = setInterval(tick, 1000);
    return () => {
      alive = false;
      clearInterval(id);
    };
  }, [secret]);
  return code;
}

const grouped = (code: string) => (code.length === 6 ? `${code.slice(0, 3)} ${code.slice(3)}` : code);

/** A host's or identity's TOTP secret and the switch that lets Voltius fill codes from it. */
export function TotpFields({
  secret,
  autofill,
  teamVault,
  onSecret,
  onAutofill,
}: {
  secret: string;
  autofill: boolean;
  /** TOTP secrets stay personal: the fields are disabled in a team vault. */
  teamVault: boolean;
  onSecret: (secret: string) => void;
  onAutofill: (autofill: boolean) => void;
}) {
  const { t } = useTranslation();
  const code = useCurrentCode(teamVault ? "" : secret);
  const usable = !teamVault && parseTotpSecret(secret) !== null;
  const invalid = !teamVault && secret.trim() !== "" && !usable;
  const autofillBlocked = teamVault ? t("connections.totp.teamDisabled") : usable ? null : t("connections.totp.autofillNeedsSecret");

  return (
    <div className="flex flex-col gap-2">
      <label className="flex flex-col">
        <span className={formLabelClass} style={formLabelStyle}>{t("connections.totp.secret")}</span>
        <input
          aria-label={t("connections.totp.secret")}
          className={`${formInputClass} font-mono`}
          style={formInputStyle}
          value={teamVault ? "" : secret}
          disabled={teamVault}
          onChange={(e) => onSecret(e.target.value)}
          placeholder={t("connections.totp.placeholder")}
          spellCheck={false}
          autoCapitalize="off"
          autoCorrect="off"
          autoComplete="off"
        />
      </label>
      {invalid && <p className="text-xs text-(--t-status-error)">{t("connections.totp.invalid")}</p>}
      {code && (
        <p className="text-xs text-(--t-text-dim)">
          {t("connections.totp.currentCode")}{" "}
          <span data-testid="totp-code" className="font-mono text-(--t-text-primary)">{grouped(code)}</span>
        </p>
      )}
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className={`text-sm text-(--t-text-primary)${autofillBlocked ? " opacity-45" : ""}`}>{t("connections.totp.autofill")}</p>
          <p className="text-xs text-(--t-text-dim)">{autofillBlocked ?? t("connections.totp.autofillHint")}</p>
        </div>
        <Toggle
          checked={autofill && !autofillBlocked}
          onChange={onAutofill}
          disabled={!!autofillBlocked}
          aria-label={t("connections.totp.autofill")}
        />
      </div>
    </div>
  );
}
