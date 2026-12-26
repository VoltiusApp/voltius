import { useState, useEffect, useCallback, useRef, type MouseEvent, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Toggle } from "@/components/shared/Toggle";
import { FormSelect } from "@/components/shared/FormSelect";
import { Icon } from "@iconify/react";
import { usePluginStore } from "@/stores/pluginStore";
import { installsBlocked, pluginLock, policyInstallList, useInstallPolicy, usePluginRegistryStore } from "@/stores/pluginRegistryStore";
import { useMarketplaceStore } from "@/stores/marketplaceStore";
import { usePluginSyncGlobalReason, usePluginSyncSwitch } from "@/hooks/usePluginSyncSwitch";
import { objectSyncItem } from "@/utils/objectSyncItem";
import { useUIStore } from "@/stores/uiStore";
import { catalogIcon, catalogEntryIcon } from "@/plugins/catalogIcon";
import { satisfiesMinAppVersion } from "@/plugins/version";
import { availableUpdate, availableSeededUpdate } from "@/plugins/updates";
import { loadSeededEntries, type SeededEntry } from "@/stores/seededTombstoneStore";
import { useToggle } from "@/stores/toggleSettingsStore";
import { ConfirmModal } from "@/components/shared/ConfirmModal";
import { useFilterShortcut } from "@/components/shared/ToolbarViewControls";
import { getLoadedPlugins, pluginStorageGet, pluginStorageSet } from "@/plugins/runtime";
import type { PluginManifest, PluginConfigField, SettingsPage } from "@/plugins/api";
import { attributePage } from "@/plugins/attributePage";
import { usePluginInstaller } from "@/components/settings/usePluginInstaller";
import { useBrowseCatalog } from "@/hooks/useBrowseCatalog";
import { Managed, ManagedNote, ManagedUninstall, ManagedWhen } from "@/components/shared/ManagedNote";
import { usePolicyRefresh } from "@/stores/policyStore";
import { applyPluginEnabled } from "@/plugins/applyPluginEnabled";
import { DirtyDot, ResetButton, SETTINGS_SURFACE, SettingRow } from "./shared";
import { useIsMobile } from "@/utils/platform";
import { visiblePlugins } from "@/components/settings/settingsMobileCore";
import { searchMatcher } from "@/utils/search";
import { isThemeEntry, isThemeOnly, THEME_TAG } from "@/themes/marketplaceThemes";
import { choiceHover } from "@/components/shared/selectableChip";
import { SettingMark } from "@/components/settings/Setting";
import { reasonTitle } from "@/components/shared/greyed";

// ─── Auto-generated settings form ─────────────────────────────────────────

/**
 * Derive a human label from a config key so the host guarantees a readable
 * baseline regardless of plugin-author effort: camelCase, snake_case and
 * kebab-case all become Title Case. `field.label` overrides this when the
 * derivation is wrong (e.g. acronyms or unit hints).
 */
function humanizeKey(key: string): string {
  return key
    .replace(/[_-]+/g, " ")
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/\b\w/g, (c) => c.toUpperCase());
}

function PluginConfigForm({ manifest }: { manifest: PluginManifest }) {
  const { t } = useTranslation();
  const config = manifest.contributes?.configuration ?? {};
  const keys = Object.keys(config);
  const [values, setValues] = useState<Record<string, unknown>>({});
  const [saving, setSaving] = useState<Record<string, boolean>>({});

  useEffect(() => {
    let cancelled = false;
    Promise.all(
      keys.map(async (key) => {
        const val = await pluginStorageGet(manifest.id, key);
        return [key, val ?? config[key].default] as [string, unknown];
      }),
    ).then((entries) => {
      if (!cancelled) setValues(Object.fromEntries(entries));
    });
    return () => { cancelled = true; };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [manifest.id]);

  const save = useCallback(async (key: string, value: unknown) => {
    setSaving((s) => ({ ...s, [key]: true }));
    setValues((s) => ({ ...s, [key]: value }));
    await pluginStorageSet(manifest.id, key, value);
    setSaving((s) => ({ ...s, [key]: false }));
  }, [manifest.id]);

  if (keys.length === 0) {
    return <p className="text-sm text-(--t-text-dim)">{t("settings.plugins.installed.noConfig")}</p>;
  }

  return (
    <div className={`max-w-lg divide-y divide-(--t-border) ${SETTINGS_SURFACE}`}>
      {keys.map((key) => {
        const field: PluginConfigField = config[key];
        const value = values[key] ?? field.default;
        const isSaving = saving[key] ?? false;
        const isDirty = field.default !== undefined && value !== field.default;

        if (field.type === "string") {
          return (
            <div key={key} className="group px-4 py-3 space-y-2">
              <div className="flex items-center justify-between">
                <div>
                  <p className="text-sm font-medium text-(--t-text-primary)">{field.label ?? humanizeKey(key)}</p>
                  {field.description && <p className="text-xs mt-0.5 text-(--t-text-dim)">{field.description}</p>}
                </div>
                <div className="flex items-center gap-1.5 shrink-0 ml-4">
                  {isDirty && <ResetButton onReset={() => void save(key, field.default)} />}
                  {isDirty && <DirtyDot />}
                  {isSaving && <Icon icon="lucide:loader" width={13} className="animate-spin text-(--t-text-muted)" />}
                </div>
              </div>
              <input
                type={field.secret ? "password" : "text"}
                value={String(value ?? "")}
                onChange={(e) => void save(key, e.target.value)}
                className="form-input w-full px-3 py-1.5 rounded-lg text-sm outline-hidden bg-(--t-bg-input) border border-(--t-border) text-(--t-text-primary)"
              />
            </div>
          );
        }

        return (
          <SettingRow
            key={key}
            title={field.label ?? humanizeKey(key)}
            desc={field.description}
            dirty={isDirty}
            onReset={() => void save(key, field.default)}
          >
            {isSaving && <Icon icon="lucide:loader" width={13} className="animate-spin text-(--t-text-muted)" />}
              {field.type === "boolean" && (
                <Toggle checked={!!value} onChange={(v) => void save(key, v)} />
              )}
              {field.type === "number" && (
                <input
                  type="number"
                  value={String(value ?? "")}
                  min={field.min}
                  max={field.max}
                  onChange={(e) => {
                    let n = Number(e.target.value);
                    if (field.min !== undefined) n = Math.max(field.min, n);
                    if (field.max !== undefined) n = Math.min(field.max, n);
                    void save(key, n);
                  }}
                  className="form-input w-24 px-2 py-1 rounded-lg text-sm text-right outline-hidden bg-(--t-bg-input) border border-(--t-border) text-(--t-text-primary)"
                />
              )}
              {field.type === "select" && (
                <FormSelect
                  value={String(value ?? "")}
                  onChange={(v) => void save(key, v)}
                  options={(field.options ?? []).map((opt) => ({ value: opt, label: opt }))}
                  ariaLabel={field.label ?? humanizeKey(key)}
                  className="min-w-32"
                />
              )}
          </SettingRow>
        );
      })}
    </div>
  );
}

// ─── Installed tab ─────────────────────────────────────────────────────────

const isToggleLocked = (manifest: PluginManifest) => !isThemeOnly(manifest) && pluginLock(manifest.id) !== null;

/**
 * The enable/disable control, and the one rule for whether a plugin gets one.
 *
 * A theme plugin contributes nothing but themes, so "disabled" and "not installed"
 * would mean the same thing to the user — it is installed or it isn't. Everything
 * else can be turned off without losing it. This is a property of the PLUGIN, not
 * of how it reached the disk: the same plugin must offer the same control whether
 * it shipped with the app or was installed from a catalogue.
 */
function EnableToggle({ manifest, enabled, onToggle }: {
  manifest: PluginManifest;
  enabled: boolean;
  onToggle: (id: string, enabled: boolean) => void;
}) {
  const isMobile = useIsMobile();
  if (isThemeOnly(manifest)) return null;
  return (
    <ManagedWhen locked={isToggleLocked(manifest)} note={!isMobile}>
      <Toggle checked={enabled} onChange={() => onToggle(manifest.id, enabled)} />
    </ManagedWhen>
  );
}

const sourceBadgeKey = (id: string, fallback: string): string =>
  policyInstallList().includes(id) ? "settings.plugins.installed.sourceOrganization" : fallback;

/** On mobile the header row has no room for a note, so it gets a line of its own. */
function MobileNoteLine({ children }: { children: ReactNode }) {
  const isMobile = useIsMobile();
  if (!isMobile || !children) return null;
  return <div className="px-4 pb-2.5">{children}</div>;
}

function MobileManagedLine({ manifest }: { manifest: PluginManifest | undefined }) {
  return <MobileNoteLine>{manifest && isToggleLocked(manifest) && <ManagedNote />}</MobileNoteLine>;
}

type Seeded = Map<string, SeededEntry>;

function MobileSyncLine({ id, seeded }: { id: string; seeded: Seeded }) {
  const { t } = useTranslation();
  const { reason } = usePluginSyncSwitch(id, seeded);
  const globalReason = usePluginSyncGlobalReason();
  return <MobileNoteLine>{reason && reason !== globalReason && <ManagedNote icon="lucide:cloud-off">{t(reason)}</ManagedNote>}</MobileNoteLine>;
}

function MobileSyncListLine() {
  const { t } = useTranslation();
  const reason = usePluginSyncGlobalReason();
  return <MobileNoteLine>{reason && <ManagedNote icon="lucide:cloud-off">{t(reason)}</ManagedNote>}</MobileNoteLine>;
}

const ERROR_HOVER = { background: "color-mix(in srgb, var(--t-status-error) 15%, transparent)", color: "var(--t-status-error)" };

function iconButtonHover(disabled = false, hover = { background: "var(--t-bg-elevated)", color: "var(--t-text-primary)" }) {
  return {
    onMouseEnter: (e: MouseEvent<HTMLButtonElement>) => {
      if (disabled) return;
      e.currentTarget.style.background = hover.background;
      e.currentTarget.style.color = hover.color;
    },
    onMouseLeave: (e: MouseEvent<HTMLButtonElement>) => {
      e.currentTarget.style.background = "transparent";
      e.currentTarget.style.color = "var(--t-text-dim)";
    },
  };
}

const toolbarButtonHover = {
  onMouseEnter: (e: MouseEvent<HTMLButtonElement>) => { e.currentTarget.style.color = "var(--t-text-primary)"; },
  onMouseLeave: (e: MouseEvent<HTMLButtonElement>) => { e.currentTarget.style.color = "var(--t-text-dim)"; },
};

function PluginSyncButton({ id, seeded }: { id: string; seeded: Seeded }) {
  const { t } = useTranslation();
  const { synced, reason, toggle } = usePluginSyncSwitch(id, seeded);
  const item = objectSyncItem(synced, t, "state");
  const blocked = reason !== null;
  return (
    <button
      onClick={toggle}
      disabled={blocked}
      className="p-1.5 rounded-lg transition-colors shrink-0 text-(--t-text-dim)"
      style={blocked ? { opacity: 0.4, cursor: "not-allowed" } : undefined}
      {...iconButtonHover(blocked)}
      {...reasonTitle(reason && t(reason), item.label)}
      aria-label={item.label}
    >
      <Icon icon={item.icon} width={15} />
    </button>
  );
}

function PluginSettingsButton({ manifest, settingsPages, onOpenPage, onOpenConfig }: {
  manifest: PluginManifest;
  settingsPages: Map<string, SettingsPage>;
  onOpenPage: (pageId: string) => void;
  onOpenConfig: (manifest: PluginManifest) => void;
}) {
  const { t } = useTranslation();
  const loadedIds = getLoadedPlugins().map((m) => m.id);
  const page = [...settingsPages.values()].find((p) => attributePage(p.id, loadedIds) === manifest.id);
  const hasAutoConfig = Object.keys(manifest.contributes?.configuration ?? {}).length > 0;
  if (!page && !hasAutoConfig) return null;
  return (
    <button
      onClick={() => (page ? onOpenPage(page.id) : onOpenConfig(manifest))}
      className="p-1.5 rounded-lg transition-colors shrink-0 text-(--t-text-dim)"
      {...iconButtonHover()}
      title={t("settings.plugins.installed.settingsTitle")}
    >
      <Icon icon="lucide:settings" width={15} />
    </button>
  );
}

/**
 * The plugins that ship with the app: loaded, but with no installedMeta entry of
 * their own. They have no static entry anywhere — the runtime registry is the only
 * place that knows they exist — so they are found by subtraction, with `excludeIds`
 * stripping out externally-installed ids so a plugin is never listed twice.
 *
 * NOT "the seeded ones": an id can be loaded with no seeded artifact behind it (its
 * installedMeta entry went missing, or two plugins collide on an id), and it belongs
 * in this list too. Anything that needs a genuine app-bundled artifact must check
 * `seededEntries` instead — see the Update guard below.
 */
function bundledPluginManifests(excludeIds: Set<string>): PluginManifest[] {
  return getLoadedPlugins().filter((m) => !excludeIds.has(m.id));
}

const pluginCardShell = (enabled: boolean, dimmedOpacity: number) => ({
  className: `rounded-xl overflow-hidden bg-(--t-bg-card)${enabled ? " edge-strong" : ""}`,
  style: { border: "1px solid var(--t-border)", opacity: enabled ? 1 : dimmedOpacity },
});

export function InstalledTab() {
  const { t } = useTranslation();
  const settingsPages = usePluginStore((s) => s.settingsPages);
  const { isEnabled } = usePluginRegistryStore();
  usePolicyRefresh();
  const { installedMeta, catalog, uninstallPlugin, uninstallSeededPlugin, reloadPlugin, scanLocal, fetchCatalog, appVersion, loadAppVersion } = useMarketplaceStore();
  const { busy: updateBusy, startUpdate, startLocalInstall, modal: updateModal } = usePluginInstaller();

  useEffect(() => {
    if (appVersion === null) void loadAppVersion();
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const [loadedIds, setLoadedIds] = useState<Set<string>>(
    () => new Set(getLoadedPlugins().map((m) => m.id)),
  );
  const selectPluginPage = useUIStore((s) => s.selectPluginPage);
  const [autoConfigManifest, setAutoConfigManifest] = useState<PluginManifest | null>(null);
  const [reloading, setReloading] = useState<Set<string>>(new Set());
  const [uninstalling, setUninstalling] = useState<Set<string>>(new Set());
  const [scanning, setScanning] = useState(false);
  const [confirmUninstallSeeded, setConfirmUninstallSeeded] = useState<PluginManifest | null>(null);
  const [search, setSearch] = useState("");
  const searchRef = useRef<HTMLInputElement>(null);
  useFilterShortcut(searchRef);
  const isMobile = useIsMobile();
  const [seededEntries, setSeededEntries] = useState<Map<string, SeededEntry>>(new Map());

  useEffect(() => {
    void loadSeededEntries().then(setSeededEntries);
  }, []);

  const refreshLoaded = () =>
    setLoadedIds(new Set(getLoadedPlugins().map((m) => m.id)));

  const handleToggle = (pluginId: string, currentlyEnabled: boolean) => {
    void applyPluginEnabled(pluginId, !currentlyEnabled).then(refreshLoaded);
  };

  const handleReload = async (id: string) => {
    setReloading((s) => new Set([...s, id]));
    try {
      await reloadPlugin(id);
      refreshLoaded();
    } catch (e) {
      console.error(`[plugins] reload failed for "${id}":`, e);
    } finally {
      setReloading((s) => { const n = new Set(s); n.delete(id); return n; });
    }
  };

  const handleUninstall = async (id: string) => {
    setUninstalling((s) => new Set([...s, id]));
    try {
      await uninstallPlugin(id);
      refreshLoaded();
    } finally {
      setUninstalling((s) => { const n = new Set(s); n.delete(id); return n; });
    }
  };

  const handleUninstallSeeded = async (id: string) => {
    setUninstalling((s) => new Set([...s, id]));
    try {
      await uninstallSeededPlugin(id);
      refreshLoaded();
    } finally {
      setUninstalling((s) => { const n = new Set(s); n.delete(id); return n; });
    }
  };

  const handleScan = async () => {
    setScanning(true);
    try { await Promise.all([scanLocal(), fetchCatalog()]); refreshLoaded(); } finally { setScanning(false); }
  };

  if (autoConfigManifest) {
    return (
      <div className="flex flex-col h-full">
        <div className="flex items-center gap-2 px-6 py-3 shrink-0 border-b border-b-(--t-border)">
          <button
            onClick={() => setAutoConfigManifest(null)}
            className="p-1 rounded-lg transition-colors text-(--t-text-muted)"
            onMouseEnter={(e) => { (e.currentTarget as HTMLButtonElement).style.color = "var(--t-text-bright)"; }}
            onMouseLeave={(e) => { (e.currentTarget as HTMLButtonElement).style.color = "var(--t-text-muted)"; }}
          >
            <Icon icon="lucide:arrow-left" width={15} />
          </button>
          <span className="text-sm font-medium text-(--t-text-primary)">
            {t("settings.plugins.installed.pluginSettingsTitle", { name: autoConfigManifest.name })}
          </span>
        </div>
        <div className="flex-1 overflow-y-auto p-6">
          <PluginConfigForm manifest={autoConfigManifest} />
        </div>
      </div>
    );
  }

  const externalPluginIds = new Set(installedMeta.map((m) => m.id));
  const externalManifests = getLoadedPlugins().filter((m) => externalPluginIds.has(m.id));

  const bundled = bundledPluginManifests(externalPluginIds);
  const allBundled = visiblePlugins(
    bundled.map((manifest) => ({ manifest })),
    isMobile,
  );
  const allExternal = installedMeta;

  const matchesSearch = searchMatcher(search);

  const filteredBundled = allBundled.filter(({ manifest }) =>
    matchesSearch(manifest.name, manifest.description),
  );
  const filteredExternal = allExternal.filter((meta) => {
    const manifest = externalManifests.find((m) => m.id === meta.id);
    return matchesSearch(manifest?.name ?? meta.id, manifest?.description);
  });

  return (
    <div className="flex flex-col h-full">
    <div className="px-6 pt-4 pb-3 shrink-0 border-b border-b-(--t-border)">
      <div className="relative flex items-center gap-2">
        <Icon icon="lucide:search" width={14} className="absolute left-3 text-(--t-text-dim) pointer-events-none" />
        <input
          ref={searchRef}
          type="text"
          placeholder={t("settings.plugins.installed.filterPlaceholder")}
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          className="w-full min-w-0 pl-8 pr-3 py-2 rounded-lg text-sm bg-(--t-bg-elevated) border border-(--t-border) text-(--t-text-primary) focus:outline-hidden focus:border-(--t-accent)"
        />
        <button
          onClick={() => void handleScan()}
          disabled={scanning}
          className="p-2 rounded-lg text-(--t-text-dim) transition-colors border border-(--t-border) shrink-0"
          style={{ background: "var(--t-bg-elevated)" }}
          {...toolbarButtonHover}
          title={t("settings.plugins.installed.scanTitle")}
        >
          <Icon icon="lucide:refresh-cw" width={13} className={scanning ? "animate-spin" : ""} />
        </button>
        <ManagedWhen locked={installsBlocked()}>
          <button
            onClick={() => startLocalInstall(refreshLoaded)}
            className="flex items-center gap-1.5 px-2.5 py-2 rounded-lg text-xs font-medium whitespace-nowrap text-(--t-text-dim) transition-colors border border-(--t-border) shrink-0"
            style={{ background: "var(--t-bg-elevated)" }}
            {...toolbarButtonHover}
            title={t("settings.plugins.installFromFile.title")}
          >
            <Icon icon="lucide:file-archive" width={13} />
            {t("settings.plugins.installFromFile.button")}
          </button>
        </ManagedWhen>
      </div>
    </div>
    <div className="flex-1 overflow-y-auto p-6 space-y-5">
      <div className="space-y-2">
        <MobileSyncListLine />
        {/* Plugins bundled with the app */}
        {filteredBundled.map(({ manifest }) => {
          const enabled = isEnabled(manifest.id, manifest.defaultEnabled ?? true) && loadedIds.has(manifest.id);
          const isUninstalling = uninstalling.has(manifest.id);
          // Mirrors uninstallSeededPlugin's hasSeededArtifact guard: a loaded plugin
          // whose id has no real seeded artifact (missing meta, or an id collision)
          // must never offer an Update that installs the genuine first-party bundle
          // over it.
          const seededUpdate = seededEntries.has(manifest.id)
            ? availableSeededUpdate(manifest, catalog, appVersion)
            : null;
          const isUpdating = updateBusy.has(manifest.id);

          return (
            <div
              key={manifest.id}
              {...pluginCardShell(enabled, 0.6)}
            >
              <div className="flex items-center gap-3 px-4 py-3">
                <div className="w-8 h-8 rounded-lg flex items-center justify-center shrink-0 bg-(--t-bg-elevated) border border-(--t-border)">
                  <Icon icon={catalogIcon(manifest.icon, "lucide:puzzle")} width={15} style={{ color: enabled ? "var(--t-accent)" : "var(--t-text-dim)" }} />
                </div>
                <div className="flex-1 min-w-0">
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                    <p className="text-sm font-medium truncate text-(--t-text-primary)">{manifest.name}</p>
                    <span className="text-xs px-1.5 py-0.5 rounded-sm shrink-0 bg-(--t-bg-elevated) text-(--t-text-dim) border border-(--t-border)">
                      {t(sourceBadgeKey(manifest.id, "settings.plugins.installed.bundledBadge"))}
                    </span>
                  </div>
                  <p className="text-xs mt-0.5 truncate text-(--t-text-dim)">
                    {seededUpdate ? `v${manifest.version} → ${seededUpdate.version}` : `v${manifest.version}`} · {manifest.description}
                  </p>
                </div>
                {seededUpdate && (
                  <button
                    onClick={() => startUpdate(seededUpdate, manifest.permissions)}
                    disabled={isUpdating}
                    className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium shrink-0 transition-colors"
                    style={{ background: "var(--t-accent)", color: "var(--t-on-accent)", opacity: isUpdating ? 0.6 : 1 }}
                    title={t("settings.plugins.installed.updateTitle", { version: seededUpdate.version })}
                  >
                    <Icon icon={isUpdating ? "lucide:loader" : "lucide:arrow-up-circle"} width={12} className={isUpdating ? "animate-spin" : ""} />
                    {isUpdating ? t("settings.plugins.installed.updating") : t("settings.plugins.installed.update")}
                  </button>
                )}
                <PluginSyncButton id={manifest.id} seeded={seededEntries} />
                <PluginSettingsButton
                  manifest={manifest}
                  settingsPages={settingsPages}
                  onOpenPage={selectPluginPage}
                  onOpenConfig={setAutoConfigManifest}
                />
                <ManagedUninstall id={manifest.id}>
                  <button
                    onClick={() => setConfirmUninstallSeeded(manifest)}
                    disabled={isUninstalling}
                    className="p-1.5 rounded-lg transition-colors shrink-0 text-(--t-text-dim)"
                    {...iconButtonHover(false, ERROR_HOVER)}
                    title={t("settings.plugins.installed.uninstallTitle")}
                  >
                    <Icon icon={isUninstalling ? "lucide:loader" : "lucide:trash-2"} width={14} className={isUninstalling ? "animate-spin" : ""} />
                  </button>
                </ManagedUninstall>
                <EnableToggle manifest={manifest} enabled={enabled} onToggle={handleToggle} />
              </div>
              <MobileManagedLine manifest={manifest} />
              <MobileSyncLine id={manifest.id} seeded={seededEntries} />
              {manifest.permissions.length > 0 && (
                <div className="flex flex-wrap gap-1 px-4 py-2 border-t border-t-(--t-border)">
                  {manifest.permissions.map((perm) => (
                    <span key={perm} className="text-xs px-1.5 py-0.5 rounded-sm bg-(--t-bg-base) text-(--t-text-dim)">{perm}</span>
                  ))}
                </div>
              )}
            </div>
          );
        })}

        {/* Externally installed plugins */}
        {filteredExternal.map((meta) => {
          const manifest = externalManifests.find((m) => m.id === meta.id);
          const isLoaded = loadedIds.has(meta.id);
          // `true` mirrors marketplaceStore's externalPluginActive: installing IS the
          // opt-in, so an installed plugin is on unless the user turned it off. Kept
          // as a literal rather than imported because that helper reads the store via
          // getState(), which would not re-render this row when the override changes.
          const enabled = isLoaded && isEnabled(meta.id, true);
          const isReloading = reloading.has(meta.id);
          const isUninstalling = uninstalling.has(meta.id);
          const catalogEntry = catalog.find((p) => p.id === meta.id && p.sourceId === meta.sourceId);
          const update = availableUpdate(meta, catalog);
          const isUpdating = updateBusy.has(meta.id);
          const updateVersionUnsatisfied = !!update && appVersion !== null && !satisfiesMinAppVersion(update, appVersion);

          return (
            <div
              key={meta.id}
              {...pluginCardShell(enabled, 0.7)}
            >
              <div className="flex items-center gap-3 px-4 py-3">
                <div className="w-8 h-8 rounded-lg flex items-center justify-center shrink-0 bg-(--t-bg-elevated) border border-(--t-border)">
                  <Icon icon={catalogIcon(catalogEntry?.icon ?? manifest?.icon, "lucide:puzzle")} width={15} style={{ color: enabled ? "var(--t-accent)" : "var(--t-text-dim)" }} />
                </div>
                <div className="flex-1 min-w-0">
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                    <p className="text-sm font-medium truncate text-(--t-text-primary)">
                      {manifest?.name ?? meta.id}
                    </p>
                    <span className="text-xs px-1.5 py-0.5 rounded-sm shrink-0 bg-(--t-bg-elevated) text-(--t-text-dim) border border-(--t-border)">
                      {t(sourceBadgeKey(meta.id, meta.sourceId === "local"
                        ? "settings.plugins.installed.sourceLocal"
                        : meta.sourceId === "url"
                          ? "settings.plugins.installed.sourceUrl"
                          : "settings.plugins.installed.sourceInstalled"))}
                    </span>
                    <span className="text-xs px-1.5 py-0.5 rounded-sm shrink-0 bg-(--t-bg-base) text-(--t-text-dim)">
                      {update ? `v${meta.version} → ${update.version}` : `v${meta.version}`}
                    </span>
                    {meta.hash === null && meta.sourceId !== "local" && (
                      <span
                        className="flex items-center gap-1 text-xs px-1.5 py-0.5 rounded-sm shrink-0 bg-(--t-bg-base) text-(--t-text-dim)"
                        title={t("settings.plugins.installed.unverified")}
                      >
                        <Icon icon="lucide:shield-off" width={11} />
                        {t("settings.plugins.installed.unverified")}
                      </span>
                    )}
                  </div>
                  {manifest && (
                    <p className="text-xs mt-0.5 truncate text-(--t-text-dim)">{manifest.description}</p>
                  )}
                </div>
                {update && (
                  <button
                    onClick={() => startUpdate(update, getLoadedPlugins().find((m) => m.id === meta.id)?.permissions ?? [])}
                    disabled={isUpdating || updateVersionUnsatisfied}
                    className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium shrink-0 transition-colors"
                    style={{ background: "var(--t-accent)", color: "var(--t-on-accent)", opacity: isUpdating || updateVersionUnsatisfied ? 0.6 : 1 }}
                    {...reasonTitle(
                      updateVersionUnsatisfied && t("settings.plugins.browse.requiresVersion", { version: update.minAppVersion }),
                      t("settings.plugins.installed.updateTitle", { version: update.version }),
                    )}
                  >
                    <Icon icon={isUpdating ? "lucide:loader" : "lucide:arrow-up-circle"} width={12} className={isUpdating ? "animate-spin" : ""} />
                    {isUpdating ? t("settings.plugins.installed.updating") : t("settings.plugins.installed.update")}
                  </button>
                )}
                <PluginSyncButton id={meta.id} seeded={seededEntries} />
                {manifest && (
                  <PluginSettingsButton
                    manifest={manifest}
                    settingsPages={settingsPages}
                    onOpenPage={selectPluginPage}
                    onOpenConfig={setAutoConfigManifest}
                  />
                )}
                <button
                  onClick={() => void handleReload(meta.id)}
                  disabled={isReloading}
                  className="p-1.5 rounded-lg transition-colors shrink-0 text-(--t-text-dim)"
                  {...iconButtonHover()}
                  title={t("settings.plugins.installed.reloadTitle")}
                >
                  <Icon icon="lucide:refresh-cw" width={14} className={isReloading ? "animate-spin" : ""} />
                </button>
                <ManagedUninstall id={meta.id}>
                  <button
                    onClick={() => void handleUninstall(meta.id)}
                    disabled={isUninstalling}
                    className="p-1.5 rounded-lg transition-colors shrink-0 text-(--t-text-dim)"
                    {...iconButtonHover(false, ERROR_HOVER)}
                    title={t("settings.plugins.installed.uninstallTitle")}
                  >
                    <Icon icon={isUninstalling ? "lucide:loader" : "lucide:trash-2"} width={14} className={isUninstalling ? "animate-spin" : ""} />
                  </button>
                </ManagedUninstall>
                {manifest && <EnableToggle manifest={manifest} enabled={enabled} onToggle={handleToggle} />}
              </div>
              <MobileManagedLine manifest={manifest} />
              <MobileSyncLine id={meta.id} seeded={seededEntries} />
              {manifest && manifest.permissions.length > 0 && (
                <div className="flex flex-wrap gap-1 px-4 py-2 border-t border-t-(--t-border)">
                  {manifest.permissions.map((perm) => (
                    <span key={perm} className="text-xs px-1.5 py-0.5 rounded-sm bg-(--t-bg-base) text-(--t-text-dim)">{perm}</span>
                  ))}
                </div>
              )}
            </div>
          );
        })}

        {filteredBundled.length === 0 && filteredExternal.length === 0 && (
          <p className="text-sm text-center py-8 text-(--t-text-dim)">
            {search
              ? t("settings.plugins.installed.noMatch")
              : t("settings.plugins.installed.noneInstalled")}
          </p>
        )}
      </div>
    </div>
    {updateModal}
    {confirmUninstallSeeded && (
      <ConfirmModal
        title={t("settings.plugins.installed.confirmUninstallSeeded.title", { name: confirmUninstallSeeded.name })}
        message={t("settings.plugins.installed.confirmUninstallSeeded.message", { name: confirmUninstallSeeded.name })}
        confirmLabel={t("settings.plugins.installed.confirmUninstallSeeded.confirm")}
        onConfirm={() => {
          const id = confirmUninstallSeeded.id;
          setConfirmUninstallSeeded(null);
          void handleUninstallSeeded(id);
        }}
        onCancel={() => setConfirmUninstallSeeded(null)}
      />
    )}
    </div>
  );
}

// ─── Browse tab ────────────────────────────────────────────────────────────

function BrowseTab() {
  const { t } = useTranslation();
  const {
    catalog, catalogLoading, catalogError, fetchCatalog,
    sources, addSource, removeSource, toggleSource,
    installedMeta, uninstallPlugin,
  } = useMarketplaceStore();
  const { busy, startInstall, startUpdate, modal } = usePluginInstaller();
  const { merged, installedIds, seededActive, seededEntries, appVersion } = useBrowseCatalog();
  const [reviewInstalls, setReviewInstalls] = useToggle("plugin-install-review");
  const installAllowed = useInstallPolicy();

  const [search, setSearch] = useState("");
  const [activeTag, setActiveTag] = useState<string | null>(null);
  const browseRequest = useUIStore((s) => s.pluginBrowseRequest);
  useEffect(() => {
    if (browseRequest === null) return;
    setSearch(browseRequest.query ?? "");
    setActiveTag(browseRequest.tag ?? null);
    useUIStore.getState().setPluginBrowseRequest(null);
  }, [browseRequest]);
  const [showSources, setShowSources] = useState(false);
  const [uninstalling, setUninstalling] = useState<Set<string>>(new Set());
  const searchRef = useRef<HTMLInputElement>(null);
  useFilterShortcut(searchRef);

  const handleUninstall = async (id: string) => {
    setUninstalling((s) => new Set([...s, id]));
    try { await uninstallPlugin(id); } finally {
      setUninstalling((s) => { const n = new Set(s); n.delete(id); return n; });
    }
  };
  const [newSourceUrl, setNewSourceUrl] = useState("");
  const [addingSource, setAddingSource] = useState(false);
  const [addSourceError, setAddSourceError] = useState<string | null>(null);

  const allTags = [...new Set(merged.flatMap((p) => isThemeEntry(p) ? [...p.tags, THEME_TAG] : p.tags))].sort();

  const match = searchMatcher(search);
  const filtered = merged.filter((p) => {
    const matchSearch = match(p.name, p.description);
    const matchTag = !activeTag || (activeTag === THEME_TAG ? isThemeEntry(p) : p.tags.includes(activeTag));
    return matchSearch && matchTag;
  });

  const handleAddSource = async () => {
    if (!newSourceUrl.trim()) return;
    setAddingSource(true);
    setAddSourceError(null);
    try {
      await addSource(newSourceUrl.trim());
      setNewSourceUrl("");
      await fetchCatalog();
    } catch (e) {
      setAddSourceError(String(e));
    } finally {
      setAddingSource(false);
    }
  };

  if (showSources) {
    return (
      <div className="flex flex-col h-full">
        <div className="flex items-center gap-2 px-6 py-3 shrink-0 border-b border-b-(--t-border)">
          <button
            onClick={() => setShowSources(false)}
            className="p-1 rounded-lg transition-colors text-(--t-text-muted)"
            onMouseEnter={(e) => { (e.currentTarget as HTMLButtonElement).style.color = "var(--t-text-bright)"; }}
            onMouseLeave={(e) => { (e.currentTarget as HTMLButtonElement).style.color = "var(--t-text-muted)"; }}
          >
            <Icon icon="lucide:arrow-left" width={15} />
          </button>
          <span className="text-sm font-medium text-(--t-text-primary)">{t("settings.plugins.browse.sourcesHeader")}</span>
        </div>
        <div className="flex-1 overflow-y-auto p-6 space-y-4">
          <div className="space-y-2">
            {sources.map((source) => (
              <div key={source.id} className="flex items-center gap-3 px-4 py-3 rounded-xl bg-(--t-bg-card) border border-(--t-border)">
                <div className="flex-1 min-w-0">
                  <p className="text-sm font-medium text-(--t-text-primary) truncate">{source.name}</p>
                  <p className="text-xs text-(--t-text-dim) truncate">{source.url}</p>
                </div>
                <Toggle checked={source.enabled} onChange={() => { void toggleSource(source.id).catch(console.warn); }} />
                {source.deletable && (
                  <button
                    onClick={() => { void removeSource(source.id).catch(console.warn); }}
                    className="p-1.5 rounded-lg text-(--t-text-dim) transition-colors"
                    onMouseEnter={(e) => { (e.currentTarget as HTMLButtonElement).style.color = "var(--t-status-error)"; }}
                    onMouseLeave={(e) => { (e.currentTarget as HTMLButtonElement).style.color = "var(--t-text-dim)"; }}
                  >
                    <Icon icon="lucide:trash-2" width={14} />
                  </button>
                )}
              </div>
            ))}
          </div>

          <div className="space-y-2">
            <p className="text-xs font-medium text-(--t-text-dim)">{t("settings.plugins.browse.addSource")}</p>
            <div className="flex gap-2">
              <input
                type="text"
                placeholder={t("settings.plugins.browse.addSourcePlaceholder")}
                value={newSourceUrl}
                onChange={(e) => setNewSourceUrl(e.target.value)}
                onKeyDown={(e) => { if (e.key === "Enter") void handleAddSource(); }}
                className="flex-1 px-3 py-2 rounded-lg text-sm bg-(--t-bg-elevated) border border-(--t-border) text-(--t-text-primary) focus:outline-hidden focus:border-(--t-accent)"
              />
              <button
                onClick={() => void handleAddSource()}
                disabled={addingSource || !newSourceUrl.trim()}
                className="px-3 py-2 rounded-lg text-sm font-medium transition-colors"
                style={{ background: "var(--t-accent)", color: "var(--t-on-accent)", opacity: addingSource ? 0.6 : 1 }}
              >
                {addingSource ? <Icon icon="lucide:loader" width={14} className="animate-spin" /> : t("settings.plugins.browse.add")}
              </button>
            </div>
            {addSourceError && (
              <p className="text-xs text-(--t-status-error)">{addSourceError}</p>
            )}
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="flex flex-col h-full">
      <div className="px-6 py-3 space-y-3 shrink-0 border-b border-b-(--t-border)">
        <div className="flex items-center gap-2">
          <div className="relative flex-1">
            <Icon icon="lucide:search" width={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-(--t-text-dim)" />
            <input
              ref={searchRef}
              type="text"
              placeholder={t("settings.plugins.browse.searchPlaceholder")}
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              className="w-full pl-8 pr-3 py-2 rounded-lg text-sm bg-(--t-bg-elevated) border border-(--t-border) text-(--t-text-primary) focus:outline-hidden focus:border-(--t-accent)"
            />
          </div>
          <button
            onClick={() => void fetchCatalog()}
            disabled={catalogLoading}
            className="p-2 rounded-lg text-(--t-text-dim) transition-colors border border-(--t-border)"
            style={{ background: "var(--t-bg-elevated)" }}
            title={t("settings.plugins.browse.refreshTitle")}
          >
            <Icon icon="lucide:refresh-cw" width={14} className={catalogLoading ? "animate-spin" : ""} />
          </button>
          <button
            onClick={() => setShowSources(true)}
            className="p-2 rounded-lg text-(--t-text-dim) transition-colors border border-(--t-border)"
            style={{ background: "var(--t-bg-elevated)" }}
            title={t("settings.plugins.browse.manageSourcesTitle")}
          >
            <Icon icon="lucide:settings-2" width={14} />
          </button>
        </div>
        {allTags.length > 0 && (
          <div className="flex gap-1.5 flex-wrap">
            {allTags.map((tag) => (
              <button
                key={tag}
                onClick={() => setActiveTag(activeTag === tag ? null : tag)}
                aria-pressed={activeTag === tag}
                className={`px-2 py-0.5 rounded-full text-xs transition-colors${choiceHover(activeTag === tag)}`}
                style={{
                  background: activeTag === tag ? "var(--t-accent)" : "var(--t-bg-elevated)",
                  color: activeTag === tag ? "var(--t-bg-base)" : "var(--t-text-dim)",
                  border: `1px solid ${activeTag === tag ? "var(--t-accent)" : "var(--t-border)"}`,
                }}
              >
                {tag}
              </button>
            ))}
          </div>
        )}
        {installsBlocked() ? (
          <ManagedNote>{t("settings.plugins.browse.installsOff")}</ManagedNote>
        ) : (
          <div className="flex items-center gap-2">
            <Managed policyKey="appSettings.toggles.plugin-install-review">
              <Toggle checked={reviewInstalls} onChange={() => setReviewInstalls(!reviewInstalls)} />
            </Managed>
            <span className="text-xs text-(--t-text-dim)"><SettingMark id="toggles.plugin-install-review">{t("settings.toggleDefs.pluginInstallReview.label")}</SettingMark></span>
          </div>
        )}
      </div>

      <div className="flex-1 overflow-y-auto p-6">
        {catalogError && (
          <p className="text-sm text-(--t-status-error) mb-4">{catalogError}</p>
        )}

        {catalogLoading && filtered.length === 0 && (
          <div className="flex items-center justify-center py-12">
            <Icon icon="lucide:loader" width={20} className="animate-spin text-(--t-text-dim)" />
          </div>
        )}

        {!catalogLoading && filtered.length === 0 && (
          <p className="text-sm text-center py-8 text-(--t-text-dim)">
            {catalog.length === 0 ? t("settings.plugins.browse.noCatalog") : t("settings.plugins.browse.noResults")}
          </p>
        )}

        <div className="space-y-2">
          {filtered.map((plugin) => {
            const isInstalled = installedIds.has(plugin.id);
            const isBusy = busy.has(plugin.id);
            const isUninstalling = uninstalling.has(plugin.id);
            const meta = installedMeta.find((m) => m.id === plugin.id);
            // A seeded plugin that's still active has no installedMeta entry — it's
            // already installed (hence no Install button below) but has no external
            // record to drive an Uninstall button either; that lives in the Installed tab.
            const isPureSeededActive = !meta && seededActive.has(plugin.id);
            const seededManifest = isPureSeededActive ? seededEntries.get(plugin.id)?.manifest : undefined;
            const update = meta
              ? availableUpdate(meta, catalog)
              : seededManifest
                ? availableSeededUpdate(seededManifest, catalog, appVersion)
                : null;
            const versionUnsatisfied = appVersion !== null && !satisfiesMinAppVersion(plugin, appVersion);
            const updateVersionUnsatisfied = !!update && appVersion !== null && !satisfiesMinAppVersion(update, appVersion);

            return (
              <div key={plugin.id} className="rounded-xl bg-(--t-bg-card) border border-(--t-border) px-4 py-3">
                <div className="flex items-start gap-3">
                  <div className="w-8 h-8 rounded-lg flex items-center justify-center shrink-0 bg-(--t-bg-elevated) border border-(--t-border) mt-0.5">
                    <Icon icon={catalogEntryIcon(plugin)} width={15} className="text-(--t-accent)" />
                  </div>
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center gap-2 flex-wrap">
                      <p className="text-sm font-medium text-(--t-text-primary)">{plugin.name}</p>
                      <span className="text-xs px-1.5 py-0.5 rounded-sm bg-(--t-bg-elevated) text-(--t-text-dim) border border-(--t-border)">
                        {plugin.builtin || isPureSeededActive
                          ? t("settings.plugins.installed.bundledBadge")
                          : plugin.sourceId}
                      </span>
                      {isInstalled && (
                        <span className="text-xs px-1.5 py-0.5 rounded-sm shrink-0" style={{ background: "color-mix(in srgb, var(--t-accent) 15%, transparent)", color: "var(--t-accent)" }}>
                          {update ? t("settings.plugins.browse.updateBadge") : t(sourceBadgeKey(plugin.id, "settings.plugins.browse.installedBadge"))}
                        </span>
                      )}
                    </div>
                    <p className="text-xs mt-0.5 text-(--t-text-dim)">{plugin.description}</p>
                    <p className="text-xs mt-1 text-(--t-text-dim)">
                      {t("settings.plugins.browse.byAuthor", { author: plugin.author, version: plugin.version })}
                    </p>
                    {plugin.tags.length > 0 && (
                      <div className="flex gap-1 mt-1.5 flex-wrap">
                        {plugin.tags.map((tag) => (
                          <span key={tag} className="text-xs px-1.5 py-0.5 rounded-sm bg-(--t-bg-base) text-(--t-text-dim)">{tag}</span>
                        ))}
                      </div>
                    )}
                  </div>
                  {!isInstalled ? (
                    <ManagedWhen locked={!installAllowed(plugin.id)} note={false}>
                      <button
                        onClick={() => startInstall(plugin)}
                        disabled={isBusy || versionUnsatisfied}
                        {...reasonTitle(versionUnsatisfied && t("settings.plugins.browse.requiresVersion", { version: plugin.minAppVersion }))}
                        className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium shrink-0 transition-colors"
                        style={{ background: "var(--t-accent)", color: "var(--t-on-accent)", opacity: isBusy || versionUnsatisfied ? 0.6 : undefined }}
                      >
                        {isBusy
                          ? <><Icon icon="lucide:loader" width={12} className="animate-spin" /> {t("settings.plugins.browse.installing")}</>
                          : <><Icon icon="lucide:download" width={12} /> {t("settings.plugins.browse.install")}</>
                        }
                      </button>
                    </ManagedWhen>
                  ) : update ? (
                    <button
                      onClick={() => startUpdate(update, getLoadedPlugins().find((m) => m.id === plugin.id)?.permissions ?? [])}
                      disabled={isBusy || updateVersionUnsatisfied}
                      {...reasonTitle(updateVersionUnsatisfied && t("settings.plugins.browse.requiresVersion", { version: update.minAppVersion }), t("settings.plugins.installed.updateTitle", { version: update.version }))}
                      className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium shrink-0 transition-colors"
                      style={{ background: "var(--t-accent)", color: "var(--t-on-accent)", opacity: isBusy || updateVersionUnsatisfied ? 0.6 : 1 }}
                    >
                      {isBusy
                        ? <><Icon icon="lucide:loader" width={12} className="animate-spin" /> {t("settings.plugins.installed.updating")}</>
                        : <><Icon icon="lucide:arrow-up-circle" width={12} /> {t("settings.plugins.installed.update")}</>
                      }
                    </button>
                  ) : isPureSeededActive ? null : (
                    <ManagedUninstall id={plugin.id}>
                      <button
                        onClick={() => void handleUninstall(plugin.id)}
                        disabled={isUninstalling}
                        className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium shrink-0 transition-colors"
                        style={{ background: "color-mix(in srgb, var(--t-status-error) 15%, transparent)", color: "var(--t-status-error)", opacity: isUninstalling ? 0.6 : undefined }}
                      >
                        {isUninstalling
                          ? <><Icon icon="lucide:loader" width={12} className="animate-spin" /> {t("settings.plugins.browse.removing")}</>
                          : <><Icon icon="lucide:trash-2" width={12} /> {t("settings.plugins.browse.uninstall")}</>
                        }
                      </button>
                    </ManagedUninstall>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      </div>
      {modal}
    </div>
  );
}

// ─── Main section ──────────────────────────────────────────────────────────

type Tab = "installed" | "browse";

export default function PluginsSection() {
  const { t } = useTranslation();
  const browseRequested = useUIStore((s) => s.pluginBrowseRequest !== null);
  const [tab, setTab] = useState<Tab>(browseRequested ? "browse" : "installed");
  useEffect(() => { if (browseRequested) setTab("browse"); }, [browseRequested]);
  const installedMeta = useMarketplaceStore((s) => s.installedMeta);
  const catalog = useMarketplaceStore((s) => s.catalog);
  const catalogLoading = useMarketplaceStore((s) => s.catalogLoading);
  const fetchCatalog = useMarketplaceStore((s) => s.fetchCatalog);
  const appVersion = useMarketplaceStore((s) => s.appVersion);
  const isMobile = useIsMobile();
  const externalIds = new Set(installedMeta.map((m) => m.id));
  // Filtered through visiblePlugins before anything counts against it — a desktopOnly
  // seeded plugin is still loaded on Android but renders no row and
  // no button there, so an update for it must never be counted either.
  const visibleBundledManifests = visiblePlugins(
    bundledPluginManifests(externalIds).map((manifest) => ({ manifest })),
    isMobile,
  ).map(({ manifest }) => manifest);
  const totalCount = installedMeta.length + visibleBundledManifests.length;
  const [seededEntries, setSeededEntries] = useState<Map<string, SeededEntry>>(new Map());

  // Fetch the catalog once on mount so update detection works before visiting Browse.
  useEffect(() => {
    if (catalog.length === 0 && !catalogLoading) void fetchCatalog();
    void loadSeededEntries().then(setSeededEntries);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Same hasSeededArtifact guard as the Update button itself (InstalledTab) — a
  // manifest with no real seeded artifact must never count toward "N updates"
  // either, or the badge promises an update the UI has nowhere to act on.
  const updateCount = installedMeta.filter((m) => availableUpdate(m, catalog)).length
    + visibleBundledManifests.filter((m) => seededEntries.has(m.id) && availableSeededUpdate(m, catalog, appVersion)).length;

  const tabLabel = (tabKey: Tab) => {
    if (tabKey === "browse") return t("settings.plugins.tabs.browse");
    const base = t("settings.plugins.tabs.installed", { count: totalCount });
    return updateCount > 0
      ? `${base} ${t("settings.plugins.tabs.updateCount", { count: updateCount })}`
      : base;
  };

  return (
    <div className="flex flex-col h-full">
      <div className="flex px-6 pt-4 gap-1 shrink-0 border-b border-b-(--t-border)">
        {(["installed", "browse"] as Tab[]).map((tabKey) => (
          <button
            key={tabKey}
            onClick={() => setTab(tabKey)}
            className="px-4 py-2 text-sm font-medium transition-colors rounded-t-lg -mb-px"
            style={{
              color: tab === tabKey ? "var(--t-text-primary)" : "var(--t-text-dim)",
              borderBottom: tab === tabKey ? "2px solid var(--t-accent)" : "2px solid transparent",
            }}
          >
            {tabLabel(tabKey)}
          </button>
        ))}
      </div>
      <div className="flex-1 overflow-hidden">
        {tab === "installed" ? <InstalledTab /> : <BrowseTab />}
      </div>
    </div>
  );
}
