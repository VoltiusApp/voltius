import type { ReactNode } from "react";
import { Icon } from "@iconify/react";
import { GREYED_CLASS, reasonTitle } from "@/components/shared/greyed";

const SIZES = {
  page: { wrap: "flex-1 min-h-[320px] gap-5", tile: "w-16 h-16 rounded-2xl", icon: 28, button: "px-4 py-2 text-sm", plus: 14 },
  section: { wrap: "py-12 gap-3", tile: "w-12 h-12 rounded-xl", icon: 20, button: "px-3 py-1.5 text-xs", plus: 12 },
};

export interface EmptyStateAction { label: string; onClick: () => void; icon?: string; disabledReason?: string | null }

export function EmptyState({ icon, title, body, action, links, size = "page", children }: {
  icon: string;
  title: string;
  body?: string;
  action?: EmptyStateAction | EmptyStateAction[];
  links?: { label: string; onClick: () => void; hint?: string }[];
  size?: keyof typeof SIZES;
  children?: ReactNode;
}) {
  const s = SIZES[size];
  const actions = action ? [action].flat() : [];
  return (
    <div className={`col-span-full flex flex-col items-center justify-center text-center ${s.wrap}`}>
      <div className={`flex items-center justify-center bg-(--t-bg-card) border border-(--t-border) ${s.tile}`}>
        <Icon icon={icon} width={s.icon} className="text-(--t-text-dim)" />
      </div>
      <div>
        <p className="text-sm font-medium text-(--t-text-primary)">{title}</p>
        {body && <p className="text-xs mt-1 max-w-[22rem] text-(--t-text-dim)">{body}</p>}
      </div>
      {actions.length > 0 && (
        <div className="flex flex-wrap justify-center gap-2">
          {actions.map((a) => (
            <button
              key={a.label}
              type="button"
              onClick={a.onClick}
              disabled={!!a.disabledReason}
              {...reasonTitle(a.disabledReason)}
              className={`${GREYED_CLASS} flex items-center gap-2 rounded-lg font-medium transition-colors bg-(--t-bg-elevated) hover:bg-(--t-bg-input-hover) text-(--t-accent) border border-(--t-border-hover) ${s.button}`}
            >
              <Icon icon={a.icon ?? "lucide:plus"} width={s.plus} />
              {a.label}
            </button>
          ))}
        </div>
      )}
      {links && links.length > 0 && (
        <div className="flex flex-wrap justify-center gap-x-4 gap-y-1">
          {links.map((l) => (
            <button key={l.label} type="button" onClick={l.onClick} className="flex items-center gap-1.5 text-xs text-(--t-text-secondary) hover:text-(--t-accent) transition-colors">
              {l.label}
              {l.hint && <kbd className="text-3xs px-1 rounded-sm border border-(--t-border) text-(--t-text-dim)">{l.hint}</kbd>}
            </button>
          ))}
        </div>
      )}
      {children}
    </div>
  );
}
