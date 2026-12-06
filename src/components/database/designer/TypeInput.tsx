import { useRef, useState } from "react";
import { Icon } from "@iconify/react";
import { useTranslation } from "react-i18next";
import { ENGINE_TYPES } from "@/lib/database/designModel";
import type { DatabaseEngine } from "@/types";
import { DropdownMenuItem } from "@/components/shared/DropdownMenuItem";
import { PickerSurface } from "@/components/shared/PickerSurface";
import { DraftInput, type Lock } from "./designerParts";

export function TypeInput({ engine, label, value, onChange, lock }: {
  engine: DatabaseEngine; label: string; value: string; onChange: (value: string) => void; lock?: Lock;
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const anchor = useRef<HTMLDivElement>(null);
  return (
    <div ref={anchor} className="relative flex min-w-0">
      <DraftInput label={label} value={value} onChange={onChange} lock={lock} placeholder={t("database.design.placeholder.type")} className="pr-6" />
      <button
        type="button"
        tabIndex={-1}
        aria-label={t("database.design.pickType")}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-disabled={!!lock || undefined}
        className="absolute inset-y-0 right-0 flex items-center px-1.5 text-(--t-text-dim) hover:text-(--t-text-primary) aria-disabled:opacity-50 aria-disabled:cursor-not-allowed"
        onClick={() => { if (!lock) setOpen(!open); }}
      >
        <Icon icon="lucide:chevron-down" width={12} />
      </button>
      <PickerSurface open={open} onClose={() => setOpen(false)} anchorRef={anchor} title={label} maxHeight={280}>
        {ENGINE_TYPES[engine].map((type) => (
          <DropdownMenuItem key={type} label={type} iconSize={15} checked={type === value} onClick={() => { onChange(type); setOpen(false); }} />
        ))}
      </PickerSurface>
    </div>
  );
}
