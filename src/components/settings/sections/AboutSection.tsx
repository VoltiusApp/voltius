import { useEffect, useState } from "react";
import { Icon } from "@iconify/react";
import { useTranslation } from "react-i18next";
import { getVersion } from "@tauri-apps/api/app";
import { openUrl } from "@tauri-apps/plugin-opener";
import { useIsMobile } from "@/utils/platform";
import { useUIStore } from "@/stores/uiStore";

const LINKS = [
  { icon: "simple-icons:github", key: "github",        sub: "VoltiusApp/voltius",   href: "https://github.com/VoltiusApp/voltius" },
  { icon: "lucide:book-open",    key: "documentation", sub: "docs.voltius.app",     href: "https://docs.voltius.app" },
  { icon: "simple-icons:x",      key: "x",             sub: "@VoltiusApp",           href: "https://x.com/VoltiusApp" },
  { icon: "simple-icons:kofi",   key: "kofi",          sub: "ko-fi.com/kipavy",     href: "https://ko-fi.com/kipavy" },
  { icon: "lucide:mail",         key: "contact",       sub: "contact@voltius.app",  href: "mailto:contact@voltius.app" },
];
import {
  useUpdaterStatus,
  checkForUpdate,
  downloadUpdate,
  installUpdate,
  openDownloadPage,
} from "@/services/updater";
import { Toggle } from "@/components/shared/Toggle";
import { Managed, ManagedWhen } from "@/components/shared/ManagedNote";
import { useAutoDownloadPolicyKey, useUpdateChecksOff } from "@/services/updatePolicy";
import { SETTINGS_SURFACE } from "./shared";
import { useUpdaterPrefStore } from "@/stores/updaterPrefStore";
import { useToggle } from "@/stores/toggleSettingsStore";
import LogoBadge from "@/components/layout/LogoBadge";
import { SettingMark } from "@/components/settings/Setting";

export default function AboutSection() {
  const { t } = useTranslation();
  const [appVersion, setAppVersion] = useState<string | null>(null);
  const updater = useUpdaterStatus();
  const autoUpdate = useUpdaterPrefStore((s) => s.autoUpdate);
  const setAutoUpdate = useUpdaterPrefStore((s) => s.setAutoUpdate);
  const checksOff = useUpdateChecksOff();
  const autoDownloadPolicyKey = useAutoDownloadPolicyKey();
  const [changelogPopup, setChangelogPopup] = useToggle("changelog-popup");
  const isMobile = useIsMobile();

  useEffect(() => {
    getVersion().then(setAppVersion).catch(() => setAppVersion("unknown"));
  }, []);

  const busy = updater.status === "checking" || updater.status === "downloading";
  const dim = busy || checksOff;
  const offered = updater.status === "available" || updater.status === "externalUpdate" ? updater : null;
  const action =
    updater.status === "ready"
      ? { icon: "lucide:refresh-cw", label: t("settings.about.restartToUpdate", { version: updater.version }), run: installUpdate }
      : offered
        ? {
            icon: "lucide:download",
            label: t("settings.about.downloadUpdate", { version: offered.version }),
            run: offered.status === "available" ? downloadUpdate : openDownloadPage,
          }
        : null;

  return (
    <div className="p-6 space-y-6">
      {/* App version */}
      <div>
        <h3 className="text-xs font-bold uppercase section-label tracking-widest mb-3 text-(--t-text-dim)">
          {t("settings.about.versionTitle")}
        </h3>
        <div
          data-settings-card
          className={`${SETTINGS_SURFACE} px-4 py-3 flex items-center gap-3`}
        >
          <LogoBadge size={10} />
          <div>
            <p className="text-sm font-medium text-(--t-text-primary)">Voltius</p>
            <p className="text-xs mt-0.5 text-(--t-text-dim)">
              {appVersion ? `v${appVersion}` : t("settings.about.loading")}
            </p>
          </div>
        </div>
      </div>

      {!isMobile && (
        <div>
          <h3 className="text-xs font-bold uppercase section-label tracking-widest mb-3 text-(--t-text-dim)">
            {t("settings.about.updatesTitle")}
          </h3>
          <div
            className={`${SETTINGS_SURFACE} px-4 py-3 space-y-3`}
          >
            {/* Status line */}
            <div className="flex items-center justify-between gap-3">
              <div className="flex items-center gap-2 min-w-0">
                {updater.status === "checking" && (
                  <Icon icon="lucide:loader-circle" width={14} className="animate-spin shrink-0 text-(--t-accent)" />
                )}
                {updater.status === "downloading" && (
                  <Icon icon="lucide:download" width={14} className="shrink-0 text-(--t-accent)" />
                )}
                {updater.status === "ready" && (
                  <Icon icon="lucide:circle-check" width={14} className="shrink-0 text-(--t-status-connected)" />
                )}
                {offered && (
                  <Icon icon="lucide:sparkles" width={14} className="shrink-0 text-(--t-accent)" />
                )}
                {updater.status === "upToDate" && (
                  <Icon icon="lucide:circle-check" width={14} className="shrink-0 text-(--t-status-connected)" />
                )}
                {updater.status === "error" && (
                  <Icon icon="lucide:circle-alert" width={14} className="shrink-0 text-(--t-status-error)" />
                )}
                {(updater.status === "idle" || updater.status === "upToDate" || updater.status === "checking") && (
                  <span className="text-sm text-(--t-text-primary)">
                    {updater.status === "idle" && t("settings.about.status.idle")}
                    {updater.status === "checking" && t("settings.about.status.checking")}
                    {updater.status === "upToDate" && t("settings.about.status.upToDate")}
                  </span>
                )}
                {updater.status === "downloading" && (
                  <span className="text-sm text-(--t-text-primary)">
                    {t("settings.about.status.downloading", { version: updater.version, progress: updater.progress })}
                  </span>
                )}
                {updater.status === "ready" && (
                  <span className="text-sm text-(--t-text-primary)">
                    {t("settings.about.status.ready", { version: updater.version })}
                  </span>
                )}
                {offered && (
                  <span className="text-sm text-(--t-text-primary)">
                    {t("settings.about.status.available", { version: offered.version })}
                  </span>
                )}
                {updater.status === "error" && (
                  <span className="text-sm break-all text-(--t-status-error)">
                    {updater.message}
                  </span>
                )}
              </div>

              {updater.status !== "ready" && (
                <ManagedWhen locked={checksOff}>
                  <button
                    onClick={() => checkForUpdate()}
                    disabled={busy}
                    className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium transition-colors shrink-0 bg-(--t-bg-input)"
                    style={{
                      color: dim ? "var(--t-text-dim)" : "var(--t-text-primary)",
                      cursor: dim ? "default" : "pointer",
                      opacity: dim ? 0.6 : 1,
                    }}
                  >
                    <Icon icon="lucide:refresh-cw" width={12} className={busy ? "animate-spin" : ""} />
                    {t("settings.about.checkForUpdate")}
                  </button>
                </ManagedWhen>
              )}
            </div>

            {/* Progress bar while downloading */}
            {updater.status === "downloading" && (
              <div className="h-1 rounded-full overflow-hidden bg-(--t-bg-input)">
                <div
                  className="h-full rounded-full transition-all bg-(--t-accent)"
                  style={{ width: `${updater.progress}%` }}
                />
              </div>
            )}

            {action && (
              <button
                onClick={() => action.run().catch(() => {})}
                className="btn btn-primary w-full flex items-center justify-center gap-2 py-2 rounded-lg text-sm font-medium"
              >
                <Icon icon={action.icon} width={14} />
                {action.label}
              </button>
            )}

            {/* Automatic updates toggle */}
            <div className="flex items-center justify-between gap-3 pt-3 border-t border-(--t-border)">
              <div className="min-w-0">
                <p className="text-sm text-(--t-text-primary)"><SettingMark id="updater.autoUpdate">{t("settings.about.autoDownload.title")}</SettingMark></p>
                <p className="text-xs mt-0.5 text-(--t-text-dim)">
                  {t("settings.about.autoDownload.desc")}
                </p>
              </div>
              <Managed policyKey={autoDownloadPolicyKey} note={!checksOff}><Toggle checked={autoUpdate} onChange={setAutoUpdate} /></Managed>
            </div>

            {/* What's new popup toggle */}
            <div className="flex items-center justify-between gap-3 pt-3 border-t border-(--t-border)">
              <div className="min-w-0">
                <p className="text-sm text-(--t-text-primary)"><SettingMark id="toggles.changelog-popup">{t("settings.about.whatsNew.title")}</SettingMark></p>
                <p className="text-xs mt-0.5 text-(--t-text-dim)">
                  {t("settings.about.whatsNew.desc")}
                </p>
              </div>
              <Managed policyKey="appSettings.toggles.changelog-popup"><Toggle checked={changelogPopup} onChange={setChangelogPopup} /></Managed>
            </div>
          </div>
        </div>
      )}
      {/* Links */}
      <div>
        <h3 className="text-xs font-bold uppercase section-label tracking-widest mb-3 text-(--t-text-dim)">
          {t("settings.about.linksTitle")}
        </h3>
        <div className={isMobile ? undefined : "space-y-2"}>
          {LINKS.map(({ icon, key, sub, href }) => (
            <button
              key={href}
              type="button"
              onClick={() => void openUrl(href)}
              data-settings-card
              data-about-link={key}
              className={`w-full text-left ${SETTINGS_SURFACE} px-4 py-3 flex items-center gap-3 transition-colors hover-edge`}
            >
              <Icon icon={icon} width={20} className="text-(--t-text-primary) shrink-0" />
              <div>
                <p className="text-sm font-medium text-(--t-text-primary)">{t(`settings.about.links.${key}`)}</p>
                <p className="text-xs mt-0.5 text-(--t-text-dim)">{sub}</p>
              </div>
              <Icon icon="lucide:external-link" width={20} className="ml-auto text-(--t-text-dim)" />
            </button>
          ))}
          <button
            type="button"
            onClick={() => useUIStore.getState().openSettings("diagnostics")}
            data-settings-card
            className={`w-full text-left ${SETTINGS_SURFACE} px-4 py-3 flex items-center gap-3 transition-colors hover-edge`}
          >
            <Icon icon="lucide:bug" width={20} className="text-(--t-text-primary) shrink-0" />
            <p className="text-sm font-medium text-(--t-text-primary)">{t("settings.about.reportBug")}</p>
          </button>
        </div>
      </div>
    </div>
  );
}
