import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { tint } from "./selectableChip";

export function TintBadge({ color, className = "font-medium", children }: { color: string; className?: string; children: ReactNode }) {
  return (
    <span className={`shrink-0 text-[10px] px-1.5 py-0.5 rounded-md ${className}`} style={{ color, background: tint(color, 14) }}>
      {children}
    </span>
  );
}

/** The plan a feature needs, e.g. "PRO". */
export function PlanBadge({ children }: { children: ReactNode }) {
  return <TintBadge color="var(--t-accent)" className="font-semibold uppercase">{children}</TintBadge>;
}

export function ProBadge() {
  const { t } = useTranslation();
  return <PlanBadge>{t("settings.account.plan.name.pro")}</PlanBadge>;
}
