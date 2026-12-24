import { useTranslation } from "react-i18next";
import { useGlobalLoginScripts } from "@/stores/connectivitySettingsStore";
import { LoginScriptsEditor } from "@/components/connections/LoginScriptsEditor";
import { ManagedWhen } from "@/components/shared/ManagedNote";
import { usePolicyLock } from "@/stores/policyStore";
import { SettingsGroup } from "./shared";

/** App-wide SSH login scripts; a host's own list overrides these. */
export default function LoginScriptsGroup() {
  const { t } = useTranslation();
  const [scripts, setScripts] = useGlobalLoginScripts();
  const lock = usePolicyLock("appSettings.loginScripts");
  return (
    <SettingsGroup title={t("connections.loginScripts.title")}>
      <div className="px-4 py-3 space-y-2">
        <p className="text-xs text-(--t-text-dim)">{t("connections.loginScripts.globalHint")}</p>
        <p className="text-xs text-(--t-text-dim)">{t("connections.loginScripts.hint")}</p>
        <ManagedWhen locked={lock.locked} teams={lock.locked ? lock.teams : undefined}>
          <LoginScriptsEditor scripts={scripts} onChange={setScripts} disabled={lock.locked} />
        </ManagedWhen>
      </div>
    </SettingsGroup>
  );
}
