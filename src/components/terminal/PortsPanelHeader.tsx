import { useTranslation } from "react-i18next";
import { Icon } from "@iconify/react";
import type { ForwardingPause } from "@/services/detectedPorts";

const HEADER_BUTTON = "w-6 h-6 flex items-center justify-center rounded transition-colors text-(--t-text-muted) enabled:hover:text-(--t-text-primary) enabled:hover:bg-(--t-bg-elevated) disabled:opacity-45";

export function PortsPanelHeader({
  activeCount,
  autoForward,
  onAdd,
}: {
  activeCount: number;
  autoForward: ForwardingPause;
  onAdd: () => void;
}) {
  const { t } = useTranslation();
  return (
    <div className="flex items-center justify-between px-3 py-2 border-b border-(--t-border) shrink-0">
      <div className="flex items-baseline gap-2 min-w-0">
        <span className="text-sm font-medium text-(--t-text-bright)">{t("terminal.ports.header.title")}</span>
        {activeCount > 0 && (
          <span className="text-xs text-(--t-text-muted)">{t("terminal.ports.header.activeCount", { count: activeCount })}</span>
        )}
        {autoForward.paused && <span className="text-xs text-(--t-status-warning)">{t("terminal.ports.paused")}</span>}
      </div>
      <div className="flex items-center gap-1">
        <button
          onClick={() => void autoForward.toggle()}
          disabled={!!autoForward.disabledReason}
          aria-label={autoForward.label}
          title={autoForward.disabledReason ?? autoForward.label}
          className={HEADER_BUTTON}
        >
          <Icon icon={autoForward.icon} width={14} />
        </button>
        <button onClick={onAdd} title={t("terminal.ports.header.addTitle")} className={HEADER_BUTTON}>
          <Icon icon="lucide:plus" width={15} />
        </button>
      </div>
    </div>
  );
}
