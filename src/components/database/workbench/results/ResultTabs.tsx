// Tab strip of the result panel: one tab per result set plus "Messages".
// Arrow keys move between tabs (WAI-ARIA tabs pattern).
import { useRef, type KeyboardEvent, type ReactNode } from "react";
import { Icon } from "@iconify/react";

export interface ResultTab {
  key: string;
  label: string;
  icon: string;
  /** Statement shown as tooltip. */
  title?: string;
  tone?: "error";
  badge?: number;
}

interface Props {
  tabs: ResultTab[];
  active: string;
  onSelect: (key: string) => void;
  /** Right-aligned content (running timer). */
  trailing?: ReactNode;
  label: string;
  panelId: string;
}

export function ResultTabs({ tabs, active, onSelect, trailing, label, panelId }: Props) {
  const refs = useRef(new Map<string, HTMLButtonElement>());

  function onKeyDown(e: KeyboardEvent<HTMLDivElement>) {
    const index = tabs.findIndex((tab) => tab.key === active);
    const step = e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : 0;
    const target =
      e.key === "Home" ? tabs[0] : e.key === "End" ? tabs[tabs.length - 1] : step ? tabs[(index + step + tabs.length) % tabs.length] : null;
    if (!target) return;
    e.preventDefault();
    onSelect(target.key);
    refs.current.get(target.key)?.focus();
  }

  return (
    <div className="flex items-stretch h-8 shrink-0 border-b border-(--t-border) bg-(--t-bg-toolbar)">
      <div role="tablist" aria-label={label} className="flex items-stretch min-w-0 overflow-x-auto" onKeyDown={onKeyDown}>
        {tabs.map((tab) => {
          const selected = tab.key === active;
          return (
            <button
              key={tab.key}
              ref={(el) => {
                if (el) refs.current.set(tab.key, el);
                else refs.current.delete(tab.key);
              }}
              type="button"
              role="tab"
              aria-selected={selected}
              aria-controls={panelId}
              tabIndex={selected ? 0 : -1}
              title={tab.title}
              onClick={() => onSelect(tab.key)}
              className={`relative flex items-center gap-1.5 px-3 text-xs whitespace-nowrap transition-colors border-r border-(--t-border) focus-visible:outline focus-visible:outline-1 focus-visible:-outline-offset-2 focus-visible:outline-(--t-accent) ${
                selected
                  ? "bg-(--t-bg-card) text-(--t-text-primary)"
                  : "text-(--t-text-dim) hover:text-(--t-text-primary) hover:bg-(--t-bg-card-hover)"
              }`}
            >
              {selected && <span aria-hidden className="absolute inset-x-0 top-0 h-0.5 bg-(--t-accent)" />}
              <Icon
                icon={tab.icon}
                width={13}
                style={tab.tone === "error" ? { color: "var(--t-status-error)" } : undefined}
              />
              {tab.label}
              {tab.badge ? (
                <span className="min-w-4 h-4 px-1 rounded-full text-[10px] font-semibold leading-4 text-center bg-[color-mix(in_srgb,var(--t-status-error)_18%,transparent)] text-(--t-status-error)">
                  {tab.badge}
                </span>
              ) : null}
            </button>
          );
        })}
      </div>
      <div className="flex-1" />
      {trailing && <div className="flex items-center gap-2 px-2 text-xs text-(--t-text-dim)">{trailing}</div>}
    </div>
  );
}
