// Free-text column type input with suggestions from the engine's native types
// (metadata.nativeTypes). Prefix matches first; ↑/↓ + Enter picks, Esc closes.
import { useId, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { useTranslation } from "react-i18next";
import { PickerSurface } from "@/components/shared/PickerSurface";
import { denseInputClass } from "../TableUi";
import { suggestTypes } from "./suggestTypes";

interface Props {
  value: string;
  types: readonly string[];
  onChange: (value: string) => void;
  ariaLabel: string;
  disabled?: boolean;
  invalid?: boolean;
}

export function TypeCombobox({ value, types, onChange, ariaLabel, disabled, invalid }: Props) {
  const { t } = useTranslation();
  const input = useRef<HTMLInputElement>(null);
  const [open, setOpen] = useState(false);
  const [highlight, setHighlight] = useState(-1);
  const suggestions = useMemo(() => suggestTypes(types, value), [types, value]);
  const listId = useId();
  const listed = open && !disabled && suggestions.length > 0;

  const pick = (type: string) => {
    onChange(type);
    setOpen(false);
    setHighlight(-1);
  };

  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      setOpen(true);
      const step = e.key === "ArrowDown" ? 1 : -1;
      setHighlight((h) => (h + step + suggestions.length) % Math.max(1, suggestions.length));
    } else if (e.key === "Enter" && open && suggestions[highlight]) {
      e.preventDefault();
      pick(suggestions[highlight]);
    } else if (e.key === "Escape" && open) {
      e.preventDefault();
      e.stopPropagation();
      setOpen(false);
    }
  };

  return (
    <>
      <input
        ref={input}
        value={value}
        disabled={disabled}
        onChange={(e) => {
          onChange(e.target.value);
          setOpen(true);
          setHighlight(-1);
        }}
        onFocus={() => setOpen(true)}
        onBlur={() => setOpen(false)}
        onKeyDown={onKeyDown}
        role="combobox"
        aria-expanded={listed}
        aria-controls={listId}
        aria-activedescendant={listed && suggestions[highlight] ? listId + "-" + highlight : undefined}
        aria-autocomplete="list"
        aria-label={ariaLabel}
        aria-invalid={invalid}
        spellCheck={false}
        autoComplete="off"
        placeholder={t("database.table.design.typePlaceholder")}
        className={denseInputClass + " font-mono" + (invalid ? " border-(--t-status-error)" : "")}
      />
      <PickerSurface open={listed} onClose={() => setOpen(false)} anchorRef={input} width="content" minWidth="12rem" maxHeight={260}>
        <ul id={listId} role="listbox" aria-label={ariaLabel} className="flex flex-col">
          {suggestions.map((type, i) => (
            <li
              key={type}
              id={listId + "-" + i}
              role="option"
              aria-selected={i === highlight}
              onMouseDown={(e) => e.preventDefault()}
              onMouseEnter={() => setHighlight(i)}
              onClick={() => pick(type)}
              className={`h-6 px-2 flex items-center rounded-md cursor-pointer font-mono text-xs text-(--t-text-primary) ${i === highlight ? "bg-(--t-bg-card-hover)" : ""}`}
            >
              {type}
            </li>
          ))}
        </ul>
      </PickerSurface>
    </>
  );
}
