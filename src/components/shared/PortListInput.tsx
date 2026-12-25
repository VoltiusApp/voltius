import { useState } from "react";
import { useTranslation } from "react-i18next";
import { normalizePortList } from "@/utils/detectedPorts";

export const PORT_LIST_EXAMPLE = "3000, 8000-8999";

/** Ports and ranges as text. `onChange` gets only valid lists; an invalid one stays on screen, marked. */
export function PortListInput({ value, onChange, label, placeholder, disabled = false, className }: {
  value: string;
  onChange: (ports: string) => void;
  label: string;
  placeholder?: string;
  disabled?: boolean;
  className: string;
}) {
  const { t } = useTranslation();
  const [draft, setDraft] = useState<{ text: string; value: string } | null>(null);
  // A value changed from outside, such as a reset, drops the draft.
  const text = draft?.value === value ? draft.text : value;
  const invalid = normalizePortList(text) === null;
  const change = (next: string) => {
    const ports = normalizePortList(next) ?? value;
    setDraft({ text: next, value: ports });
    if (ports !== value) onChange(ports);
  };
  return (
    <input
      aria-label={label}
      aria-invalid={invalid || undefined}
      title={invalid ? t("terminal.ports.quickForwardErrors.invalidRemotePort") : undefined}
      value={text}
      placeholder={placeholder || PORT_LIST_EXAMPLE}
      disabled={disabled}
      autoCapitalize="off"
      autoCorrect="off"
      spellCheck={false}
      onChange={(e) => change(e.target.value)}
      onBlur={() => !invalid && setDraft(null)}
      className={`form-input ${className} px-3 py-2 rounded-lg text-sm outline-hidden bg-(--t-bg-input) border border-(--t-border) text-(--t-text-primary) disabled:opacity-45`}
    />
  );
}
