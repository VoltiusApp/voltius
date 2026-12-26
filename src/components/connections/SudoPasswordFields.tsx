import { useState } from "react";
import { Trans, useTranslation } from "react-i18next";
import { Toggle } from "@/components/shared/Toggle";
import { formLabelClass, formLabelStyle } from "@/components/shared/Panel";
import { SecretInput } from "@/components/shared/vaultObjectForm";
import { SUDO_PASSWORD_TOKEN } from "@/services/sudoPassword";

/** A host's sudo password, or the switch that reuses its login password; typed only by the sudo password snippet. */
export function SudoPasswordFields({
  password,
  useLogin,
  teamVault,
  onPassword,
  onUseLogin,
}: {
  password: string;
  useLogin: boolean;
  /** Sudo passwords stay personal: the fields are disabled in a team vault. */
  teamVault: boolean;
  onPassword: (password: string) => void;
  onUseLogin: (useLogin: boolean) => void;
}) {
  const { t } = useTranslation();
  const [show, setShow] = useState(false);
  const dim = teamVault ? " opacity-45" : "";

  return (
    <div className="flex flex-col gap-2">
      <div>
        <label className={`${formLabelClass}${dim}`} style={formLabelStyle}>{t("connections.sudo.password")}</label>
        <SecretInput
          value={teamVault || useLogin ? "" : password}
          onChange={onPassword}
          placeholder={useLogin ? t("connections.sudo.usesLogin") : "••••••••"}
          show={show}
          onToggleShow={() => setShow((v) => !v)}
          autoComplete="off"
          disabled={teamVault || useLogin}
        />
        <p className="mt-1 text-xs text-(--t-text-dim)">
          {teamVault ? t("connections.sudo.teamDisabled") : (
            <Trans
              i18nKey="connections.sudo.hint"
              values={{ variable: SUDO_PASSWORD_TOKEN }}
              components={{ code: <code className="font-mono bg-(--t-bg-elevated) px-1 rounded-sm text-(--t-text-primary)" /> }}
            />
          )}
        </p>
      </div>
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className={`text-sm text-(--t-text-primary)${dim}`}>{t("connections.sudo.useLogin")}</p>
          <p className="text-xs text-(--t-text-dim)">{t("connections.sudo.useLoginHint")}</p>
        </div>
        <Toggle
          checked={useLogin && !teamVault}
          onChange={onUseLogin}
          disabled={teamVault}
          aria-label={t("connections.sudo.useLogin")}
        />
      </div>
    </div>
  );
}
