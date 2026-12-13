import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { useIsMobile } from "@/utils/platform";
import { describeError } from "@/services/backendErrors";
import { revokeProxyCommand, trustedProxyCommands } from "@/services/proxyCommandTrust";
import { SETTINGS_ROW_BUTTON, SettingRow, SettingsGroup } from "./shared";
import { reasonTitle } from "@/components/shared/greyed";

/** The proxy commands this device allowed, each revocable. */
export function ProxyCommandTrustGroup() {
  const { t } = useTranslation();
  const isMobile = useIsMobile();
  const [commands, setCommands] = useState<string[]>([]);
  const [revoking, setRevoking] = useState<string>();
  const [failed, setFailed] = useState<{ command: string; message: string }>();

  useEffect(() => {
    if (isMobile) return;
    let cancelled = false;
    trustedProxyCommands()
      .then((list) => { if (!cancelled) setCommands(list); })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [isMobile]);

  const revoke = async (command: string) => {
    setRevoking(command);
    setFailed(undefined);
    try {
      await revokeProxyCommand(command);
      setCommands((list) => list.filter((c) => c !== command));
    } catch (e) {
      setFailed({ command, message: t("settings.hosts.proxyCommands.revokeFailed", { error: describeError(e, t) }) });
    } finally {
      setRevoking(undefined);
    }
  };

  return (
    <SettingsGroup title={t("settings.hosts.proxyCommands.title")} divided>
      {isMobile ? (
        <SettingRow title={t("settings.hosts.proxyCommands.revokeOne")} desc={t("settings.hosts.proxyCommands.desktopOnly")}>
          <button type="button" className={SETTINGS_ROW_BUTTON} disabled {...reasonTitle(t("settings.hosts.proxyCommands.desktopOnly"))}>
            {t("settings.hosts.proxyCommands.revoke")}
          </button>
        </SettingRow>
      ) : commands.length === 0 ? (
        <p className="px-4 py-3 text-xs text-(--t-text-dim)">{t("settings.hosts.proxyCommands.empty")}</p>
      ) : (
        commands.map((command) => (
          <SettingRow
            key={command}
            title={<code className="font-mono text-xs break-all">{command}</code>}
            desc={failed?.command === command
              ? <span role="alert" className="text-(--t-status-error)">{failed.message}</span>
              : t("settings.hosts.proxyCommands.desc")}
          >
            <button
              type="button"
              className={SETTINGS_ROW_BUTTON}
              disabled={revoking !== undefined}
              onClick={() => void revoke(command)}
            >
              {t("settings.hosts.proxyCommands.revoke")}
            </button>
          </SettingRow>
        ))
      )}
    </SettingsGroup>
  );
}
