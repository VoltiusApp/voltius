import type { ReactNode } from "react";
import { Icon } from "@iconify/react";

export const CARD_BTN = "btn btn-secondary inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium";

export function CardTitle({ icon, title, children }: { icon: string; title: string; children?: ReactNode }) {
  return (
    <div className="flex items-center gap-1.5">
      <Icon icon={icon} width={14} className="shrink-0 text-(--t-text-dim)" />
      <p className="text-sm font-medium text-(--t-text-primary)">{title}</p>
      {children}
    </div>
  );
}

export function SwitchRow({ title, desc, children }: { title: string; desc: string; children: ReactNode }) {
  return (
    <div className="flex items-start justify-between gap-4">
      <div>
        <p className="text-sm font-medium text-(--t-text-primary)">{title}</p>
        <p className="text-xs mt-0.5 text-(--t-text-dim)">{desc}</p>
      </div>
      {children}
    </div>
  );
}
