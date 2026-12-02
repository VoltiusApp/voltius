// Compact 28px picker for the designer grids: single choice (target schema,
// table, FK rule) or ordered multiple choice (index / FK columns). Searchable,
// keyboard navigable (↑/↓, Enter or Space toggles, Esc closes).
import { useMemo, useRef, useState, type KeyboardEvent } from "react";
import { Icon } from "@iconify/react";
import { useTranslation } from "react-i18next";
import { PickerSurface } from "@/components/shared/PickerSurface";
import { searchMatcher } from "@/utils/search";

export interface PickOption {
  value: string;
  label: string;
  hint?: string;
}

interface Props {
  options: readonly PickOption[];
  /** Selected values; for multi mode in selection order. */
  value: readonly string[];
  onChange: (value: string[]) => void;
  multiple?: boolean;
  placeholder: string;
  ariaLabel: string;
  disabled?: boolean;
  loading?: boolean;
}

export function PickList({ options, value, onChange, multiple = false, placeholder, ariaLabel, disabled, loading }: Props) {
  const { t } = useTranslation();
  const anchor = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState("");
  const [highlight, setHighlight] = useState(0);
  const labels = new Map(options.map((o) => [o.value, o.label]));
  const shown = useMemo(() => {
    const match = searchMatcher(search);
    return options.filter((o) => match(o.label, o.hint));
  }, [options, search]);
  const active = Math.min(highlight, Math.max(0, shown.length - 1));
  const text = value.length ? value.map((v) => labels.get(v) ?? v).join(", ") : placeholder;

  const toggle = (option: PickOption) => {
    if (!multiple) {
      onChange([option.value]);
      setOpen(false);
      return;
    }
    onChange(value.includes(option.value) ? value.filter((v) => v !== option.value) : [...value, option.value]);
  };

  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      const step = e.key === "ArrowDown" ? 1 : -1;
      setHighlight((active + step + shown.length) % Math.max(1, shown.length));
    } else if ((e.key === "Enter" || (e.key === " " && !search)) && shown[active]) {
      e.preventDefault();
      toggle(shown[active]);
    } else if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      setOpen(false);
      anchor.current?.focus();
    }
  };

  return (
    <>
      <button
        ref={anchor}
        type="button"
        disabled={disabled}
        aria-label={ariaLabel}
        aria-haspopup="listbox"
        aria-expanded={open}
        title={value.length ? text : undefined}
        onClick={() => {
          setSearch("");
          setOpen((o) => !o);
        }}
        className="h-7 w-full min-w-0 flex items-center gap-1 px-2 rounded-md text-xs bg-(--t-bg-input) border border-transparent hover:border-(--t-border) focus-visible:border-(--t-accent) outline-hidden disabled:opacity-60 text-left"
      >
        <span className={`flex-1 truncate ${value.length ? "font-mono text-(--t-text-primary)" : "text-(--t-text-muted)"}`}>{text}</span>
        {loading ? (
          <Icon icon="lucide:loader-circle" width={12} className="animate-spin text-(--t-text-dim)" />
        ) : (
          <Icon icon="lucide:chevron-down" width={12} className="text-(--t-text-dim) shrink-0" />
        )}
      </button>
      <PickerSurface open={open} onClose={() => setOpen(false)} anchorRef={anchor} width="content" minWidth="14rem" maxHeight={320}>
        <div onKeyDown={onKeyDown} className="flex flex-col gap-1 min-w-[14rem]">
          <input
            autoFocus
            value={search}
            onChange={(e) => {
              setSearch(e.target.value);
              setHighlight(0);
            }}
            placeholder={t("database.table.design.search")}
            aria-label={t("database.table.design.search")}
            className="h-7 px-2 rounded-md text-xs bg-(--t-bg-input) border border-(--t-border) outline-hidden text-(--t-text-primary)"
          />
          <ul role="listbox" aria-multiselectable={multiple} aria-label={ariaLabel} className="flex flex-col overflow-y-auto max-h-64">
            {shown.map((option, i) => {
              const position = value.indexOf(option.value);
              const selected = position >= 0;
              return (
                <li
                  key={option.value}
                  role="option"
                  aria-selected={selected}
                  onMouseEnter={() => setHighlight(i)}
                  onClick={() => toggle(option)}
                  className={`flex items-center gap-2 h-7 px-2 rounded-md cursor-pointer text-xs ${i === active ? "bg-(--t-bg-card-hover)" : ""}`}
                >
                  {multiple ? (
                    <span data-checked={selected || undefined} className="checkbox-box checkbox-box-sm" aria-hidden />
                  ) : (
                    <Icon icon="lucide:check" width={12} className={selected ? "text-(--t-accent)" : "opacity-0"} />
                  )}
                  <span className="flex-1 truncate font-mono text-(--t-text-primary)">{option.label}</span>
                  {option.hint && <span className="truncate max-w-[40%] font-mono text-[11px] text-(--t-text-dim)">{option.hint}</span>}
                  {multiple && selected && value.length > 1 && (
                    <span className="text-[10px] tabular-nums text-(--t-accent)">{position + 1}</span>
                  )}
                </li>
              );
            })}
            {!shown.length && (
              <li className="px-2 py-2 text-xs text-(--t-text-dim)">
                {loading ? t("database.shared.loading") : t("database.table.design.noOptions")}
              </li>
            )}
          </ul>
        </div>
      </PickerSurface>
    </>
  );
}
