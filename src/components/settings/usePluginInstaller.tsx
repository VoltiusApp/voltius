import { useState } from "react";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import { FIRST_PARTY_SOURCE, readLocalBundle, useMarketplaceStore, type MarketplacePlugin } from "@/stores/marketplaceStore";
import { getLoadedPlugins } from "@/plugins/runtime";
import { pickLocalFile } from "@/services/importFile";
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
  name: string;
  permissions: string[];
  addedPermissions: string[];
  notes?: string[];
  run: () => Promise<void>;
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
  const installLocalPlugin = useMarketplaceStore((s) => s.installLocalPlugin);
  const fetchManifest = useMarketplaceStore((s) => s.fetchManifest);
  const [preparing, setPreparing] = useState<Set<string>>(new Set());
  const [pending, setPending] = useState<PendingReview | null>(null);

  const busy = new Set<string>([...installing, ...preparing]);

  const notifyError = (e: unknown) => notifyInstallError(e, t);

  const settle = async (install: () => Promise<void>, onInstalled?: () => void) => {
    try { await install(); } catch (e) { notifyError(e); return; }
    onInstalled?.();
  };
  // The reviewed manifest text is what gets installed, so the loaded permissions are the consented ones.
  const runInstall = (plugin: MarketplacePlugin, reviewedManifestText: string, onInstalled?: () => void) =>
    settle(() => installPlugin(plugin, reviewedManifestText), onInstalled);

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
        setPending({ mode: "install", name: plugin.name, permissions: perms, addedPermissions: [], run: () => runInstall(plugin, manifestText, onInstalled) });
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
        setPending({ mode: "update", name: plugin.name, permissions: next, addedPermissions: added, run: () => runInstall(plugin, manifestText) });
      } catch (e) { notifyError(e); }
    });
  };

  // A local bundle has no catalogue entry vouching for it, so its permissions are always reviewed.
  const startLocalInstall = (onInstalled?: () => void) => {
    void (async () => {
      try {
        const picked = await pickLocalFile({ extensions: ["zip"] });
        if (!picked) return;
        const bundle = await readLocalBundle(picked.path).finally(() => picked.release());
        const { manifest } = bundle;
        const meta = useMarketplaceStore.getState().installedMeta.find((m) => m.id === manifest.id);
        const replaced = getLoadedPlugins().find((m) => m.id === manifest.id) ?? (meta && { name: meta.id, version: meta.version });
        setPending({
          mode: "install",
          name: manifest.name,
          permissions: manifest.permissions,
          addedPermissions: [],
          notes: [
            t("settings.plugins.installFromFile.localNote"),
            ...(replaced ? [t("settings.plugins.installFromFile.replaces", { name: replaced.name, version: replaced.version })] : []),
          ],
          run: () => settle(() => installLocalPlugin(bundle), onInstalled),
        });
      } catch (e) { notifyError(e); }
    })();
  };

  const confirm = () => {
    if (!pending) return;
    setPending(null);
    void pending.run();
  };
  const cancel = () => setPending(null);

  const modal = pending ? (
    <PluginPermissionModal
      mode={pending.mode}
      pluginName={pending.name}
      permissions={pending.permissions}
      addedPermissions={pending.addedPermissions}
      notes={pending.notes}
      onConfirm={confirm}
      onCancel={cancel}
    />
  ) : null;

  return { busy, startInstall, startUpdate, startLocalInstall, modal, notifyError };
}
