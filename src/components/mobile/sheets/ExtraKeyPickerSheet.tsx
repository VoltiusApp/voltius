import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Icon } from "@iconify/react";
import { Pills } from "@/components/shared/Pills";
import BottomSheet from "./BottomSheet";
import { PALETTE, PALETTE_GROUPS, type KeyId, type PaletteGroup } from "../extraKeysCore";
import { KEY_CLASS, KEY_STYLE, PaletteKeyFace } from "../mobileKeys";
import { useExtraKeyName } from "../useExtraKeys";

const KEYS_BY_GROUP = Object.fromEntries(PALETTE_GROUPS.map((g) => [g, Object.values(PALETTE).filter((p) => p.group === g)]));

/** Picks a key to add to the row (`taken` greyed out) or a key's swipe-up alternate (`null` = none). */
export default function ExtraKeyPickerSheet({ mode, self, current, taken, onPick, onClose }: {
  mode: "add" | "alt";
  self?: KeyId;
  current?: KeyId;
  taken: ReadonlySet<KeyId>;
  onPick: (id: KeyId | null) => void;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const name = useExtraKeyName();
  const [group, setGroup] = useState<PaletteGroup>(current ? PALETTE[current].group : "keys");
  const pick = (id: KeyId | null) => { onPick(id); onClose(); };
  const title = mode === "add" ? t("mobile.extraKeysPicker.addTitle") : t("mobile.extraKeysPicker.altTitle", { key: self ? name(self) : "" });
  return (
    <BottomSheet title={title} onClose={onClose}>
      <div data-extra-key-picker={mode} className="pb-2">
        {mode === "alt" && (
          <button data-extra-key-pick="" onClick={() => pick(null)}
            className="w-full min-h-12 px-3 mb-2 rounded-lg flex items-center justify-between text-base text-(--t-text-primary)"
            style={{ background: "var(--t-bg-card)" }}>
            {t("mobile.extraKeysPicker.noAlt")}
            {!current && <Icon icon="lucide:check" width={18} className="text-(--t-accent)" />}
          </button>
        )}
        <div className="mb-2">
          <Pills<PaletteGroup> value={group} onChange={setGroup}
            options={PALETTE_GROUPS.map((value) => ({ value, label: t(`mobile.extraKeysPicker.groups.${value}`) }))} />
        </div>
        <div className="grid gap-0.5" style={{ gridTemplateColumns: `repeat(${group === "chords" ? 4 : 6}, minmax(0, 1fr))` }}>
          {KEYS_BY_GROUP[group].map((p) => {
            const off = mode === "add" ? taken.has(p.id) : p.id === self;
            return (
              <button key={p.id} data-extra-key-pick={p.id} disabled={off} aria-label={name(p.id)} onClick={() => pick(p.id)}
                className={`${KEY_CLASS} font-medium${off ? " opacity-40" : ""}`}
                style={{ ...KEY_STYLE, ...(p.id === current && { borderColor: "var(--t-accent)", color: "var(--t-accent)" }) }}>
                {off && mode === "add" && <Icon icon="lucide:check" width={10} className="absolute top-[3px] right-1 text-(--t-text-dim)" />}
                <PaletteKeyFace id={p.id} />
              </button>
            );
          })}
        </div>
        {mode === "add" && <p className="mt-2 px-1 text-xs text-(--t-text-dim)">{t("mobile.extraKeysPicker.taken")}</p>}
      </div>
    </BottomSheet>
  );
}
