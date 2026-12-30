import type { MarketplacePlugin } from "@/stores/marketplaceStore";
import { satisfiesMinAppVersion } from "@/plugins/version";

export interface InstallBlock {
  /** i18n key of the reason shown to the user. */
  key: string;
  params?: Record<string, string>;
}

/** Why this device can't run a catalogue plugin, or null when it can. */
export function installBlock(
  plugin: Pick<MarketplacePlugin, "minAppVersion" | "desktopOnly">,
  appVersion: string | null,
  isMobile: boolean,
): InstallBlock | null {
  if (isMobile && plugin.desktopOnly) return { key: "settings.appearance.marketplace.desktopOnly" };
  if (appVersion !== null && !satisfiesMinAppVersion(plugin, appVersion)) {
    return { key: "settings.plugins.browse.requiresVersion", params: { version: plugin.minAppVersion! } };
  }
  return null;
}
