import { useCallback, useLayoutEffect, useRef, useState } from "react";
import { Icon } from "@iconify/react";
import { reasonTitle } from "@/components/shared/greyed";

export interface PillOption<T extends string> {
  value: T;
  label: string;
  icon?: string;
  disabled?: boolean;
  title?: string;
}

export function Pills<T extends string>({
  options,
  value,
  onChange,
  onLocked,
  labelled = false,
}: {
  options: PillOption<T>[];
  value: T;
  onChange: (v: T) => void;
  onLocked?: (option: PillOption<T>) => void;
  labelled?: boolean;
}) {
  const containerRef = useRef<HTMLDivElement>(null);
  const [indicatorStyle, setIndicatorStyle] = useState<React.CSSProperties>({});

  const updateIndicator = useCallback(() => {
    const container = containerRef.current;
    if (!container) return;
    const idx = options.findIndex((o) => o.value === value);
    const buttons = container.querySelectorAll<HTMLElement>("button");
    const btn = buttons[idx];
    if (!btn) return;
    setIndicatorStyle({
      left: btn.offsetLeft,
      width: btn.offsetWidth,
    });
  }, [value, options]);

  useLayoutEffect(() => {
    updateIndicator();
    const container = containerRef.current;
    if (!container) return;
    // Buttons are flex-1: late icons or fonts move them inside a container whose size stays put.
    const ro = new ResizeObserver(updateIndicator);
    ro.observe(container);
    container.querySelectorAll("button").forEach((button) => ro.observe(button));
    let live = true;
    void document.fonts?.ready.then(() => { if (live) updateIndicator(); });
    return () => {
      live = false;
      ro.disconnect();
    };
  }, [updateIndicator]);

  return (
    <div
      ref={containerRef}
      role="group"
      className="relative isolate flex gap-0.5 p-0.5 rounded-lg bg-(--t-bg-base) border border-(--t-border)"
    >
      <div
        className="absolute rounded-md pointer-events-none"
        style={{
          left: indicatorStyle.left,
          width: indicatorStyle.width,
          top: 2,
          bottom: 2,
          background: "var(--t-bg-elevated)",
          boxShadow: "var(--t-ring)",
          transition: "left 150ms ease, width 150ms ease",
        }}
      />
      {options.map((opt) => (
        <button
          key={opt.value}
          type="button"
          aria-disabled={opt.disabled || undefined}
          aria-pressed={value === opt.value}
          aria-label={opt.icon && !labelled ? opt.label : undefined}
          {...(opt.disabled ? reasonTitle(opt.title) : { title: opt.title })}
          onClick={() => (opt.disabled ? onLocked?.(opt) : onChange(opt.value))}
          className="relative z-10 flex flex-1 items-center justify-center gap-1.5 whitespace-nowrap px-2.5 py-1 rounded-md text-xs font-medium transition-colors"
          style={{
            color: value === opt.value
              ? "var(--t-accent)"
              : opt.disabled
                ? "var(--t-text-dim)"
                : "var(--t-text-secondary)",
            cursor: opt.disabled ? "not-allowed" : "pointer",
            opacity: opt.disabled ? 0.4 : 1,
          }}
        >
          {opt.icon && <Icon icon={opt.icon} width={labelled ? 14 : 16} />}
          {(labelled || !opt.icon) && opt.label}
        </button>
      ))}
    </div>
  );
}
