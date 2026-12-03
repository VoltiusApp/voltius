import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import type { DatabaseEnvironment } from "@/types";
import { statusSurface } from "./statusSurface";

type PillTone = "error" | "warning";

const ENVIRONMENT_TONE: Partial<Record<DatabaseEnvironment, PillTone>> = { production: "error", staging: "warning" };
const PILL_SHAPE = "px-1.5 py-0.5 rounded-md text-[11px] font-semibold";

export function HostPill({ tone, className = PILL_SHAPE, children }: { tone?: PillTone; className?: string; children: ReactNode }) {
  return (
    <span
      className={`shrink-0 ${className}${tone ? "" : " bg-(--t-bg-input) text-(--t-text-dim) border border-(--t-border)"}`}
      style={tone ? statusSurface(tone) : undefined}
    >
      {children}
    </span>
  );
}

export function EnvironmentPill({ environment, className }: { environment?: DatabaseEnvironment; className?: string }) {
  const { t } = useTranslation();
  if (!environment) return null;
  return <HostPill tone={ENVIRONMENT_TONE[environment]} className={className}>{t(`database.form.environment.${environment}`)}</HostPill>;
}
