import { Icon } from "@iconify/react";
import type { PillOption } from "@/components/shared/Pills";
import { INDICATOR_BG } from "./BottomTabBar";

const OUTLINE = "color-mix(in srgb, var(--t-text-primary) 30%, transparent)";

export function MobileSegmentedButtons<T extends string>({ options, value, onChange, label, attr }: {
  options: PillOption<T>[];
  value: T;
  onChange: (v: T) => void;
  label: string;
  attr: string;
}) {
  return (
    <div role="tablist" aria-label={label} className="flex h-12 rounded-full overflow-hidden" style={{ border: `1px solid ${OUTLINE}` }}>
      {options.map((opt, i) => {
        const on = opt.value === value;
        return (
          <button
            key={opt.value}
            type="button"
            role="tab"
            aria-selected={on}
            disabled={opt.disabled}
            {...{ [`data-${attr}`]: opt.value }}
            onClick={() => onChange(opt.value)}
            className={`flex-1 min-w-0 flex items-center justify-center gap-2 px-2 text-sm font-medium disabled:opacity-40${i ? " border-l" : ""}`}
            style={{
              borderColor: OUTLINE,
              background: on ? INDICATOR_BG : "transparent",
              color: on ? "var(--t-text-bright)" : "var(--t-text-secondary)",
            }}
          >
            {on && <Icon icon="lucide:check" width={18} className="shrink-0" />}
            <span className="truncate">{opt.label}</span>
          </button>
        );
      })}
    </div>
  );
}
