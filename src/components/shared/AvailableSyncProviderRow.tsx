import { Icon } from "@iconify/react";
import { useTranslation } from "react-i18next";
import { catalogIcon } from "@/plugins/catalogIcon";
import { InstallButton } from "@/components/shared/InstallButton";
import { translateWith } from "@/i18n/translate";
import { installBlock } from "@/plugins/installBlock";
import { useIsMobile } from "@/utils/platform";
import type { MarketplacePlugin } from "@/stores/marketplaceStore";

export function AvailableSyncProviderRow({ plugin, appVersion, busy, onInstall, compact = false }: {
  plugin: MarketplacePlugin;
  appVersion: string | null;
  busy: boolean;
  onInstall: () => void;
  compact?: boolean;
}) {
  const { t } = useTranslation();
  const block = installBlock(plugin, appVersion, useIsMobile());

  return (
    <div
      data-available-sync-provider={plugin.id}
      className={compact ? "flex items-center justify-between gap-2" : "flex items-center justify-between gap-3 px-4 py-3"}
    >
      <div className={compact ? "flex items-center gap-1.5 min-w-0" : "flex items-center gap-2.5 min-w-0"}>
        <Icon icon={catalogIcon(plugin.icon, "lucide:puzzle")} width={compact ? 12 : 16} className="shrink-0 text-(--t-text-muted)" />
        <p className={compact ? "text-xs truncate text-(--t-text-secondary)" : "text-sm font-medium text-(--t-text-primary)"}>
          {plugin.name}
        </p>
      </div>
      {block ? (
        <span className="text-3xs shrink-0 text-(--t-text-dim)">
          {translateWith(t, block.key, block.params)}
        </span>
      ) : (
        <InstallButton
          label={t(busy ? "settings.plugins.browse.installing" : "settings.plugins.browse.install")}
          busy={busy}
          onClick={onInstall}
          compact={compact}
        />
      )}
    </div>
  );
}
