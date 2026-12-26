import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import { Icon } from "@iconify/react";
import { getVersion } from "@tauri-apps/api/app";
import { openUrl } from "@tauri-apps/plugin-opener";
import { Modal, ModalCard } from "@/components/shared/Modal";
import { Toggle } from "@/components/shared/Toggle";
import { ManagedWhen } from "@/components/shared/ManagedNote";
import { usePolicyLock } from "@/stores/policyStore";
import { useAutoDownloadPolicyKey } from "@/services/updatePolicy";
import { useUIStore } from "@/stores/uiStore";
import { useUpdaterPrefStore } from "@/stores/updaterPrefStore";
import { useIsMobile } from "@/utils/platform";
import {
  useUpdaterStatus,
  installUpdate,
  checkForUpdate,
  downloadUpdate,
  openDownloadPage,
  type UpdaterStatus,
} from "@/services/updater";
import {
  fetchChangelog,
  parseChangelog,
  cmpSemver,
  type ChangelogEntry,
} from "@/services/changelog";

function getQuickLinks(t: TFunction) {
  return [
    { icon: "simple-icons:github", title: "GitHub", href: "https://github.com/VoltiusApp/voltius" },
    { icon: "lucide:book-open", title: t("changelog.quickLinks.documentation"), href: "https://docs.voltius.app" },
    { icon: "simple-icons:x", title: "@VoltiusApp", href: "https://x.com/VoltiusApp" },
    { icon: "simple-icons:kofi", title: "Ko-Fi", href: "https://ko-fi.com/kipavy" },
  ];
}

export default function WhatsNewModal() {
  const open = useUIStore((s) => s.whatsNewOpen);
  if (!open) return null;
  return <WhatsNewInner />;
}

function WhatsNewInner() {
  const { t } = useTranslation();
  const closeWhatsNew = useUIStore((s) => s.closeWhatsNew);
  const markChangelogSeen = useUIStore((s) => s.markChangelogSeen);

  const [installed, setInstalled] = useState<string | null>(null);
  const [entries, setEntries] = useState<ChangelogEntry[] | null>(null);
  const [loading, setLoading] = useState(true);
  const updater = useUpdaterStatus();
  const [showOlder, setShowOlder] = useState(false);
  const isMobile = useIsMobile();
  const autoUpdate = useUpdaterPrefStore((s) => s.autoUpdate);
  const setAutoUpdate = useUpdaterPrefStore((s) => s.setAutoUpdate);
  const autoDownloadLocked = usePolicyLock(useAutoDownloadPolicyKey()).locked;

  useEffect(() => {
    let alive = true;
    getVersion().then((v) => alive && setInstalled(v)).catch(() => {});
    fetchChangelog()
      .then((raw) => { if (alive) setEntries(raw ? parseChangelog(raw) : null); })
      .finally(() => { if (alive) setLoading(false); });
    checkForUpdate().catch(() => {});
    return () => { alive = false; };
  }, []);

  function handleClose() {
    if (installed) markChangelogSeen(installed);
    closeWhatsNew();
  }

  const latest = entries?.[0] ?? null;
  const older = entries?.slice(1) ?? [];

  return (
    <Modal onClose={handleClose}>
      <ModalCard
        solid
        className="flex flex-col overflow-hidden animate-fadeIn"
        style={{ width: "min(34rem, 92vw)", maxHeight: "min(42rem, 80vh)" }}
      >
        {/* Header */}
        <div className="flex items-center gap-2.5 px-5 py-4 border-b border-(--t-border) shrink-0">
          <Icon icon="lucide:megaphone" width={18} className="text-(--t-accent)" />
          <h2 className="text-sm font-semibold text-(--t-text-primary)">{t("changelog.title")}</h2>
          {!isMobile && (
            <div
              className="flex items-center gap-2 ml-3 pl-3 border-l border-(--t-border)"
              title={autoDownloadLocked ? t("common.policy.managed") : t("settings.about.autoDownload.desc")}
            >
              <span className="text-xs text-(--t-text-dim)">{t("changelog.autoDownload")}</span>
              <ManagedWhen locked={autoDownloadLocked} note={false}>
                <Toggle
                  checked={autoUpdate}
                  onChange={setAutoUpdate}
                  aria-label={t("settings.about.autoDownload.title")}
                />
              </ManagedWhen>
            </div>
          )}
          <div className="ml-auto flex items-center gap-1">
            {getQuickLinks(t).map(({ icon, href, title }) => (
              <button
                key={href}
                type="button"
                onClick={() => void openUrl(href)}
                title={title}
                className="flex items-center justify-center w-7 h-7 rounded-lg text-(--t-text-dim) transition-colors hover:bg-(--t-bg-elevated) hover:text-(--t-text-primary)"
              >
                <Icon icon={icon} width={15} />
              </button>
            ))}
            <button
              onClick={handleClose}
              title={t("common.action.close")}
              className="flex items-center justify-center w-7 h-7 rounded-lg text-(--t-text-dim) transition-colors hover:bg-(--t-bg-elevated) hover:text-(--t-text-primary)"
            >
              <Icon icon="lucide:x" width={16} />
            </button>
          </div>
        </div>

        <UpdateBanner state={updater} />

        {/* Body */}
        <div className="overflow-y-auto px-5 py-4 space-y-5">
          {loading && (
            <div className="flex items-center gap-2 text-sm text-(--t-text-dim) py-6 justify-center">
              <Icon icon="lucide:loader-circle" width={16} className="animate-spin" />
              {t("changelog.loading")}
            </div>
          )}

          {!loading && !entries && (
            <p className="text-sm text-(--t-text-dim) py-6 text-center">
              {t("changelog.unavailable")}
            </p>
          )}

          {!loading && latest && (
            <EntryBlock entry={latest} installed={installed} />
          )}

          {!loading && older.length > 0 && (
            <div className="space-y-5">
              <button
                onClick={() => setShowOlder((v) => !v)}
                className="flex items-center gap-1.5 text-xs font-medium text-(--t-text-dim) transition-colors hover:text-(--t-text-primary)"
              >
                <Icon icon={showOlder ? "lucide:chevron-down" : "lucide:chevron-right"} width={14} />
                {showOlder ? t("changelog.hidePreviousReleases") : t("changelog.previousReleases", { count: older.length })}
              </button>
              {showOlder && older.map((e) => (
                <EntryBlock key={e.version} entry={e} installed={installed} />
              ))}
            </div>
          )}
        </div>
      </ModalCard>
    </Modal>
  );
}

function UpdateBanner({ state }: { state: UpdaterStatus }) {
  const { t } = useTranslation();

  if (state.status === "downloading") {
    return (
      <div className="px-5 py-3 border-b border-(--t-border) bg-(--t-bg-elevated) shrink-0 space-y-2">
        <div className="flex items-center gap-2 text-sm text-(--t-text-primary)">
          <Icon icon="lucide:download" width={15} className="text-(--t-accent) animate-bounce" />
          {t("changelog.updateBanner.downloading", { version: state.version, progress: state.progress })}
        </div>
        <div className="h-1 rounded-full overflow-hidden bg-(--t-bg-input)">
          <div className="h-full rounded-full transition-all bg-(--t-accent)" style={{ width: `${state.progress}%` }} />
        </div>
      </div>
    );
  }

  if (state.status === "ready") {
    return (
      <div className="flex items-center gap-3 px-5 py-3 border-b border-(--t-border) bg-(--t-bg-elevated) shrink-0">
        <Icon icon="lucide:sparkles" width={15} className="text-(--t-accent) shrink-0" />
        <span className="text-sm text-(--t-text-primary) min-w-0">
          {t("changelog.updateBanner.ready", { version: state.version })}
        </span>
        <button
          onClick={() => installUpdate().catch(() => {})}
          className="btn btn-primary ml-auto flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold shrink-0"
        >
          <Icon icon="lucide:refresh-cw" width={13} />
          {t("changelog.updateBanner.restartToUpdate")}
        </button>
      </div>
    );
  }

  if (state.status === "available" || state.status === "externalUpdate") {
    const download = state.status === "available" ? downloadUpdate : openDownloadPage;
    return (
      <div className="flex items-center gap-3 px-5 py-3 border-b border-(--t-border) bg-(--t-bg-elevated) shrink-0">
        <Icon icon="lucide:sparkles" width={15} className="text-(--t-accent) shrink-0" />
        <span className="text-sm text-(--t-text-primary) min-w-0">
          {t("changelog.updateBanner.available", { version: state.version })}
        </span>
        <button
          onClick={() => download().catch(() => {})}
          className="btn btn-primary ml-auto flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold shrink-0"
        >
          <Icon icon="lucide:download" width={13} />
          {t("changelog.updateBanner.download")}
        </button>
      </div>
    );
  }

  if (state.status === "checking") {
    return (
      <div className="flex items-center gap-2 px-5 py-2.5 border-b border-(--t-border) text-xs text-(--t-text-dim) shrink-0">
        <Icon icon="lucide:loader-circle" width={13} className="animate-spin" />
        {t("changelog.updateBanner.checking")}
      </div>
    );
  }

  return null;
}

function EntryBlock({ entry, installed }: { entry: ChangelogEntry; installed: string | null }) {
  const { t } = useTranslation();
  const isNew = installed != null && cmpSemver(entry.version, installed) > 0;
  return (
    <div className="space-y-3">
      <div className="flex items-baseline gap-2">
        <h3 className="text-sm font-semibold text-(--t-text-primary)">v{entry.version}</h3>
        {isNew && (
          <span
            className="px-1.5 py-0.5 rounded text-3xs font-bold uppercase tracking-wide"
            style={{
              color: "var(--t-accent)",
              background: "color-mix(in srgb, var(--t-accent) 15%, transparent)",
            }}
          >
            {t("changelog.newBadge")}
          </span>
        )}
        <span className="text-xs text-(--t-text-dim) ml-auto">{entry.date}</span>
      </div>
      {entry.groups.map((g) => (
        <div key={g.label} className="space-y-1.5">
          <span
            lang="en"
            className="inline-block px-1.5 py-0.5 rounded text-3xs font-bold uppercase tracking-wide"
            style={groupChipStyle(g.label)}
          >
            {g.label}
          </span>
          <ul className="space-y-1 pl-1">
            {g.items.map((item, i) => (
              <li key={i} className="flex gap-2 text-[0.8rem] text-(--t-text-secondary) leading-snug">
                <span className="text-(--t-text-dim) shrink-0">•</span>
                <span>{item}</span>
              </li>
            ))}
          </ul>
        </div>
      ))}
    </div>
  );
}

function groupChipStyle(label: string): React.CSSProperties {
  const l = label.toLowerCase();
  let color = "var(--t-text-dim)";
  if (l === "added") color = "var(--t-status-connected)";
  else if (l === "fixed") color = "var(--t-accent)";
  else if (l === "security" || l === "removed") color = "var(--t-status-error)";
  return { color, background: `color-mix(in srgb, ${color} 14%, transparent)` };
}
