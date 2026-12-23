import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { useIsMobile, usePlatform } from "@/utils/platform";
import { describeError } from "@/services/backendErrors";
import { setSshAgentPath, sshAgentKeys, sshAgentPath } from "@/services/sshAgent";
import { SETTINGS_ROW_BUTTON, SettingRow, SettingsGroup } from "./shared";

type Check = { state: "running" } | { state: "reached"; count: number } | { state: "failed"; message: string };

/** Where this device finds its SSH agent. A GUI app on macOS doesn't see the shell's SSH_AUTH_SOCK. */
export function SshAgentGroup() {
  const { t } = useTranslation();
  const isMobile = useIsMobile();
  const platform = usePlatform();
  const [path, setPath] = useState("");
  const [saved, setSaved] = useState("");
  const [check, setCheck] = useState<Check>();

  useEffect(() => {
    if (isMobile) return;
    let cancelled = false;
    sshAgentPath()
      .then((stored) => { if (!cancelled) { setPath(stored); setSaved(stored); } })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [isMobile]);

  const run = async () => {
    setCheck({ state: "running" });
    try {
      if (path.trim() !== saved) {
        await setSshAgentPath(path);
        setSaved(path.trim());
      }
      setCheck({ state: "reached", count: (await sshAgentKeys()).length });
    } catch (e) {
      setCheck({ state: "failed", message: describeError(e, t) });
    }
  };
  const save = () => { if (path.trim() !== saved) void run(); };

  return (
    <SettingsGroup title={t("settings.hosts.sshAgent.title")}>
      <SettingRow
        title={t("settings.hosts.sshAgent.path")}
        desc={isMobile ? t("settings.hosts.sshAgent.desktopOnly") : (
          <>
            {t("settings.hosts.sshAgent.desc")}
            {check?.state === "reached" && (
              <span role="status" className="block text-(--t-status-connected)">{t("settings.hosts.sshAgent.reachable", { count: check.count })}</span>
            )}
            {check?.state === "failed" && (
              <span role="alert" className="block text-(--t-status-error)">{check.message}</span>
            )}
          </>
        )}
      >
        <button type="button" className={SETTINGS_ROW_BUTTON} disabled={isMobile || check?.state === "running"} onClick={() => void run()}>
          {t("settings.hosts.sshAgent.test")}
        </button>
      </SettingRow>
      {!isMobile && (
        <div className="px-4 pb-3 -mt-1">
          <input
            type="text"
            aria-label={t("settings.hosts.sshAgent.path")}
            value={path}
            spellCheck={false}
            placeholder={platform === "windows" ? "\\\\.\\pipe\\openssh-ssh-agent" : "$SSH_AUTH_SOCK"}
            onChange={(e) => { setPath(e.target.value); setCheck(undefined); }}
            onBlur={save}
            onKeyDown={(e) => { if (e.key === "Enter") save(); }}
            className="w-full px-2 py-1.5 rounded-sm text-xs font-mono bg-(--t-bg-base) border border-(--t-border) text-(--t-text-primary) focus:outline-hidden focus:border-(--t-tab-active-text)"
          />
        </div>
      )}
    </SettingsGroup>
  );
}
