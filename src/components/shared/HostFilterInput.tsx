import type { Ref } from "react";
import { Icon } from "@iconify/react";
import { useTranslation } from "react-i18next";

export function HostFilterInput({ value, onChange, inputRef }: { value: string; onChange: (value: string) => void; inputRef?: Ref<HTMLInputElement> }) {
  const { t } = useTranslation();
  return (
    <div className="flex-1 relative">
      <Icon icon="lucide:filter" width={14} className="absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none text-(--t-text-dim)" />
      <input
        ref={inputRef}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={t("shared.hostPicker.filterPlaceholder")}
        className="form-input w-full pl-8 pr-2 h-8 rounded-lg text-xs outline-hidden bg-(--t-bg-input) border border-(--t-border) text-(--t-text-primary)"
      />
    </div>
  );
}
