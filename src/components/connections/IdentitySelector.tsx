import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { Identity } from "@/types";
import { PickerSurface } from "@/components/shared/PickerSurface";
import {
  PickerDivider,
  PickerFooterAction,
  PickerOption,
  PickerSectionLabel,
  PickerTrigger,
} from "@/components/shared/pickerParts";

interface Props {
  value: string | null;
  identities: Identity[];
  ownIdentities?: Identity[];
  sharedLabel?: string;
  /** What choosing no identity means here; inline credentials by default. */
  none?: { label: string; icon: string };
  /** Why an identity can't be chosen here; the current one always can. */
  blockedReason?: (identity: Identity) => string | undefined;
  onChange: (id: string | null) => void;
  onGoToKeychain: () => void;
}

export default function IdentitySelector({ value, identities, ownIdentities, sharedLabel, none, blockedReason, onChange, onGoToKeychain }: Props) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const buttonRef = useRef<HTMLButtonElement>(null);

  const selected = [...identities, ...(ownIdentities ?? [])].find((i) => i.id === value) ?? null;
  const noneLabel = none?.label ?? t("connections.identitySelector.noIdentityInline");
  const noneIcon = none?.icon ?? "lucide:user-x";
  const displayLabel = selected ? (selected.name ?? selected.username) : noneLabel;

  const option = (identity: Identity) => (
    <PickerOption
      key={identity.id}
      icon="lucide:user"
      label={identity.name ?? identity.username}
      labelTone="primary"
      sublabel={identity.name ? identity.username : undefined}
      badge={(
        <span className="text-xs shrink-0 text-(--t-text-dim)">
          {identity.key_id ? t("connections.identitySelector.badgeKey") : t("connections.identitySelector.badgePwd")}
        </span>
      )}
      active={value === identity.id}
      disabledReason={value === identity.id ? undefined : blockedReason?.(identity)}
      onClick={() => { onChange(identity.id); setOpen(false); }}
    />
  );

  return (
    <div>
      <PickerTrigger
        buttonRef={buttonRef}
        icon={selected ? "lucide:user-check" : noneIcon}
        label={displayLabel}
        filled={!!selected}
        open={open}
        onToggle={() => setOpen((o) => !o)}
      />

      <PickerSurface open={open} onClose={() => setOpen(false)} anchorRef={buttonRef} title={t("connections.identitySelector.title")}>
        <PickerOption
          icon={noneIcon}
          label={noneLabel}
          active={value === null}
          onClick={() => { onChange(null); setOpen(false); }}
        />

        {(identities.length > 0 || (ownIdentities?.length ?? 0) > 0) && <PickerDivider />}
        {ownIdentities && identities.length > 0 && sharedLabel && <PickerSectionLabel>{sharedLabel}</PickerSectionLabel>}
        {identities.map(option)}
        {ownIdentities && ownIdentities.length > 0 && (
          <>
            {identities.length > 0 && <PickerDivider />}
            <PickerSectionLabel>{t("connections.identitySelector.ownGroup")}</PickerSectionLabel>
            {ownIdentities.map(option)}
          </>
        )}

        <PickerDivider edge />
        <PickerFooterAction
          icon="lucide:key-round"
          label={t("connections.common.manageInKeychain")}
          trailingIcon="lucide:arrow-right"
          onClick={() => { setOpen(false); onGoToKeychain(); }}
        />
      </PickerSurface>
    </div>
  );
}
