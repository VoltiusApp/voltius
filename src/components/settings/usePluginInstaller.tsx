import { useState } from "react";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import { FIRST_PARTY_SOURCE, useMarketplaceStore, type MarketplacePlugin } from "@/stores/marketplaceStore";
import { isThemeOnly } from "@/themes/marketplaceThemes";
import { appToast } from "@/services/appToast";
import { pluginInstallErrorMessage } from "@/plugins/installErrors";
import { addedPermissions } from "@/plugins/updates";
import { requiresInstallConsent } from "@/plugins/gatedPermissions";
import { getToggle, toggleKey } from "@/stores/toggleSettingsStore";
import { lockedBool } from "@/stores/policyStore";
import { PluginPermissionModal } from "@/components/settings/sections/PluginPermissionModal";
import { translateWith } from "@/i18n/translate";

interface PendingReview {
  mode: "install" | "update";
  plugin: MarketplacePlugin;
  permissions: string[];
  addedPermissions: string[];
  /** The exact reviewed manifest text, passed to installPlugin so the loaded perms == consented. */
  manifestText: string;
  onInstalled?: () => void;
}

export function notifyInstallError(e: unknown, t: TFunction): void {
  const { key, params } = pluginInstallErrorMessage(e, "settings.plugins.install.failed");
  appToast("error", translateWith(t, key, params), { duration: 0 });
}

// Gated permissions always force the consent dialog; installPlugin is passed the
// exact reviewed manifest text so the loaded permissions match what was consented.
export function usePluginInstaller() {
  const { t } = useTranslation();
  const installing = useMarketplaceStore((s) => s.installing);
  const installPlugin = useMarketplaceStore((s) => s.installPlugin);
  const fetchManifest = useMarketplaceStore((s) => s.fetchManifest);
  const [preparing, setPreparing] = useState<Set<string>>(new Set());
  const [pending, setPending] = useState<PendingReview | null>(null);

  const busy = new Set<string>([...installing, ...preparing]);

  const notifyError = (e: unknown) => notifyInstallError(e, t);

  const runInstall = async (plugin: MarketplacePlugin, reviewedManifestText?: string, onInstalled?: () => void) => {
    try { await installPlugin(plugin, reviewedManifestText); } catch (e) { notifyError(e); return; }
    onInstalled?.();
  };

  const withPreparing = async (id: string, fn: () => Promise<void>) => {
    setPreparing((s) => new Set([...s, id]));
    try { await fn(); } finally {
      setPreparing((s) => { const n = new Set(s); n.delete(id); return n; });
    }
  };

  const startInstall = (plugin: MarketplacePlugin, onInstalled?: () => void) => {
    void withPreparing(plugin.id, async () => {
      try {
        const { manifest, manifestText } = await fetchManifest(plugin);
        const perms = manifest.permissions ?? [];
        // Gated perms always prompt; the review toggle governs benign installs except first-party themes.
        const trustedTheme = (plugin.sourceId === FIRST_PARTY_SOURCE.id || !!plugin.builtin) && isThemeOnly({ permissions: perms })
          && lockedBool(toggleKey("plugin-install-review")) !== true;
        if (!requiresInstallConsent(perms, getToggle("plugin-install-review") && !trustedTheme)) {
          await runInstall(plugin, manifestText, onInstalled);
          return;
        }
        setPending({ mode: "install", plugin, permissions: perms, addedPermissions: [], manifestText, onInstalled });
      } catch (e) { notifyError(e); }
    });
  };

  const startUpdate = (plugin: MarketplacePlugin, currentPermissions: string[]) => {
    void withPreparing(plugin.id, async () => {
      try {
        const { manifest, manifestText } = await fetchManifest(plugin);
        const next = manifest.permissions ?? [];
        const added = addedPermissions(currentPermissions, next);
        if (added.length === 0) { await runInstall(plugin, manifestText); return; }
        setPending({ mode: "update", plugin, permissions: next, addedPermissions: added, manifestText });
      } catch (e) { notifyError(e); }
    });
  };

  const confirm = () => {
    if (!pending) return;
    const { plugin, manifestText, onInstalled } = pending;
    setPending(null);
    void runInstall(plugin, manifestText, onInstalled);
  };
  const cancel = () => setPending(null);

  const modal = pending ? (
    <PluginPermissionModal
      mode={pending.mode}
      pluginName={pending.plugin.name}
      permissions={pending.permissions}
      addedPermissions={pending.addedPermissions}
      onConfirm={confirm}
      onCancel={cancel}
    />
  ) : null;

  return { busy, startInstall, startUpdate, modal, notifyError };
}
