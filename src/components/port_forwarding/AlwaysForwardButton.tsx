import { Icon } from "@iconify/react";
import { useTranslation } from "react-i18next";
import type { AlwaysForward } from "@/hooks/useAlwaysForward";

/** An action on a host's whole list of ports; greyed, with the reason, where it can't run. */
export function HostPortsButton({ icon, label, disabledReason, touch = false, onClick }: {
  icon: string;
  label: string;
  disabledReason?: string;
  touch?: boolean;
  onClick: () => void;
}) {
  return (
    <button
      onClick={onClick}
      disabled={!!disabledReason}
      title={disabledReason}
      className={`flex items-center w-full disabled:opacity-45 disabled:cursor-not-allowed ${touch
        ? "gap-3 px-4 min-h-12 text-sm text-(--t-text-muted)"
        : "gap-1.5 px-3 py-2 text-xs text-(--t-text-dim) enabled:hover:text-(--t-text-primary) transition-colors"}`}
    >
      {touch
        ? <span className="w-9 flex justify-center"><Icon icon={icon} width={18} /></span>
        : <Icon icon={icon} width={12} className="shrink-0" />}
      {label}
    </button>
  );
}

/** Ends a host's list of detected ports. */
export function AlwaysForwardButton({ always, touch }: { always: AlwaysForward; touch?: boolean }) {
  const { t } = useTranslation();
  return (
    <HostPortsButton
      icon="lucide:repeat"
      label={t("terminal.ports.alwaysForward")}
      disabledReason={always ? undefined : t("terminal.ports.alwaysForwardUnavailable")}
      touch={touch}
      onClick={() => void always?.()}
    />
  );
}
