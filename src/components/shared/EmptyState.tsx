import { Icon } from "@iconify/react";

const SIZES = {
  page: { wrap: "flex-1 min-h-[320px] gap-5", tile: "w-16 h-16 rounded-2xl", icon: 28, button: "px-4 py-2 text-sm", plus: 14 },
  section: { wrap: "py-12 gap-3", tile: "w-12 h-12 rounded-xl", icon: 20, button: "px-3 py-1.5 text-xs", plus: 12 },
};

export interface EmptyStateAction { label: string; onClick: () => void; icon?: string }

/**
 * The centred call to action is always the quiet (tonal) button: the toolbar above already carries
 * the one filled primary for the same action, and a view shows a single filled button.
 */
export function EmptyState({ icon, title, body, action, links, size = "page" }: {
  icon: string;
  title: string;
  body?: string;
  action?: EmptyStateAction | EmptyStateAction[];
  links?: { label: string; onClick: () => void; hint?: string }[];
  size?: keyof typeof SIZES;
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
        {body && <p className="text-sm mt-1 max-w-[24rem] text-(--t-text-secondary)">{body}</p>}
      </div>
      {actions.length > 0 && (
        <div className="flex flex-wrap justify-center gap-2">
          {actions.map((a) => (
            <button
              key={a.label}
              type="button"
              onClick={a.onClick}
              className={`btn btn-secondary flex items-center gap-2 rounded-lg font-medium border border-(--t-border) ${s.button}`}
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
              {l.hint && <kbd className="text-2xs px-1 rounded-sm border border-(--t-border) text-(--t-text-dim)">{l.hint}</kbd>}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
