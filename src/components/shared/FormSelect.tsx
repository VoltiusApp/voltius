import { useRef, useState, type MouseEvent } from "react";
import { Icon } from "@iconify/react";
import { useTranslation } from "react-i18next";
import { DropdownMenuItem } from "./DropdownMenuItem";
import { formInputStyle } from "./Panel";
import { PickerSurface } from "./PickerSurface";
import { chevronRotateStyle } from "@/utils/icons";
import { useInListRow, useListRowLabel } from "./listRowContext";
import { reasonTitle } from "@/components/shared/greyed";

export interface FormSelectOption {
  value: string;
  label: string;
  disabled?: boolean;
  disabledTitle?: string;
  sublabel?: string;
}

interface Props {
  value: string;
  options: FormSelectOption[];
  onChange: (value: string) => void;
  className?: string;
  /** Accessible name when no visible <label> points at the trigger. */
  ariaLabel?: string;
  disabled?: boolean;
  /** Title of the Android bottom sheet the options open in (the field's label). */
  title?: string;
  /** The trigger's tooltip, e.g. why it is disabled. */
  tooltip?: string;
  /** Marks the chosen value as unusable; `tooltip` says why. */
  warning?: boolean;
  /** Toolbar height (h-7, text-xs), next to small toolbar buttons. */
  compact?: boolean;
}

export function FormSelect({ value, options, onChange, className = "", ariaLabel, disabled, title, tooltip, warning, compact }: Props) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const [menu, setMenu] = useState<{ minWidth: number; align: "left" | "right" }>({ minWidth: 0, align: "left" });
  const triggerRef = useRef<HTMLButtonElement>(null);
  // The menu is at least as wide as the trigger and grows toward the window's roomier side.
  const toggle = (e: MouseEvent<HTMLButtonElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    setMenu({ minWidth: r.width, align: r.left + r.width / 2 > window.innerWidth / 2 ? "right" : "left" });
    setOpen((o) => !o);
  };

  const selectedLabel = options.find((o) => o.value === value)?.label ?? value;
  const label = <span className="min-w-0 truncate text-(--t-text-primary)">{selectedLabel}</span>;
  // Android settings row: the value is trailing text (M3), the row tap opens the sheet.
  const inRow = useInListRow();
  const rowLabel = useListRowLabel();

  return (
    <div className={inRow ? undefined : className}>
      {inRow ? (
        <button
          ref={triggerRef}
          type="button"
          aria-label={ariaLabel}
          aria-haspopup="listbox"
          aria-expanded={open}
          disabled={disabled}
          {...reasonTitle(tooltip)}
          data-row-control
          onClick={toggle}
          className="flex items-center gap-1 min-h-10 pl-3 pr-2 -mr-2 rounded-full text-sm text-right text-(--t-accent) disabled:opacity-50"
        >
          <span className="line-clamp-2 wrap-break-word">{selectedLabel}</span>
          <Icon icon="lucide:chevron-down" width={16} className="shrink-0" />
        </button>
      ) : (
      <button
        ref={triggerRef}
        type="button"
        aria-label={ariaLabel}
        aria-haspopup="listbox"
        aria-expanded={open}
        disabled={disabled}
        {...reasonTitle(tooltip)}
        onClick={toggle}
        data-form-select
        className={`form-input w-full flex items-center justify-between ${compact ? "h-7 px-2.5 gap-1.5" : "px-3 py-2"} rounded-lg ${compact ? "text-xs" : "text-sm"} disabled:opacity-50`}
        style={formInputStyle}
      >
        {warning ? (
          <span className="flex items-center gap-1.5 min-w-0">
            <Icon icon="lucide:triangle-alert" width={14} className="shrink-0 text-(--t-status-warning)" />
            {label}
          </span>
        ) : label}
        <Icon
          icon="lucide:chevron-down"
          width={14}
          className="text-(--t-text-dim) shrink-0"
          style={chevronRotateStyle(open)}
        />
      </button>
      )}

      <PickerSurface
        open={open}
        onClose={() => setOpen(false)}
        anchorRef={triggerRef}
        title={title ?? ariaLabel ?? rowLabel ?? t("shared.formSelect.title")}
        width="content"
        minWidth={menu.minWidth}
        align={menu.align}
        maxHeight={400}
      >
        {options.map((opt) => (
          <DropdownMenuItem
            key={opt.value}
            label={opt.label}
            sublabel={opt.sublabel}
            iconSize={15}
            checked={value === opt.value}
            disabled={opt.disabled}
            reason={opt.disabled ? opt.disabledTitle : undefined}
            onClick={() => { onChange(opt.value); setOpen(false); }}
          />
        ))}
      </PickerSurface>
    </div>
  );
}
