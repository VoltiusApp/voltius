import { Icon } from "@iconify/react";
import { useTranslation } from "react-i18next";
import type { DatabaseEngine, Environment } from "@/lib/database/types";
import { AvatarTile } from "@/components/shared/AvatarTile";
import { StatusDot } from "@/components/shared/StatusDot";
import { engineIcon, environmentColor } from "./engines";

/** Engine logo on a neutral tile; MariaDB (no devicon) gets a small "Ma" mark. */
export function EngineLogo({
  engine,
  size = 28,
  connected,
  className = "",
}: {
  engine: DatabaseEngine;
  size?: number;
  /** Shows a corner status dot when the profile has an open session. */
  connected?: boolean;
  className?: string;
}) {
  const { t } = useTranslation();
  return (
    <span className={`relative inline-flex shrink-0 ${className}`}>
      <AvatarTile size={size} className="relative rounded-lg" title={t("database.shared.engines." + engine)}>
        <Icon icon={engineIcon(engine)} width={Math.round(size * 0.58)} className="text-(--t-text-primary)" />
        {engine === "mariadb" && (
          <span className="absolute -bottom-0.5 left-1/2 -translate-x-1/2 px-0.5 rounded-sm text-[8px] leading-[10px] font-bold bg-(--t-bg-elevated) text-(--t-text-secondary) border border-(--t-border)">
            Ma
          </span>
        )}
      </AvatarTile>
      {connected && (
        <StatusDot
          tone="connected"
          corner
          halo="var(--t-bg-card)"
          label={t("database.connections.card.connected")}
        />
      )}
    </span>
  );
}

/** Tinted environment pill; renders nothing without an environment. */
export function EnvironmentBadge({
  environment,
  color,
  compact,
}: {
  environment: Environment;
  color?: string;
  compact?: boolean;
}) {
  const { t } = useTranslation();
  if (!environment) return null;
  const tint = environmentColor(environment, color) ?? "var(--t-text-dim)";
  const label = t("database.shared.environments." + environment);
  return (
    <span
      data-environment={environment}
      title={label}
      className="shrink-0 px-1.5 py-px rounded-md text-[10px] font-bold uppercase tracking-wider leading-4"
      style={{
        color: tint,
        background: `color-mix(in srgb, ${tint} 14%, transparent)`,
        border: `1px solid color-mix(in srgb, ${tint} 32%, transparent)`,
      }}
    >
      {compact ? t("database.connections.environmentShort." + environment) : label}
    </span>
  );
}

export function ReadOnlyLock({ size = 13 }: { size?: number }) {
  const { t } = useTranslation();
  const label = t("database.connections.card.readOnly");
  return (
    <span role="img" aria-label={label} title={label} className="flex items-center shrink-0 text-(--t-status-warning)">
      <Icon icon="lucide:lock" width={size} />
    </span>
  );
}

/** Thin colored bar on the card's left edge. */
export function AccentBar({ color }: { color?: string }) {
  if (!color) return null;
  return (
    <span
      aria-hidden
      className="absolute left-0 top-2 bottom-2 w-[3px] rounded-r-full pointer-events-none"
      style={{ background: color }}
    />
  );
}
