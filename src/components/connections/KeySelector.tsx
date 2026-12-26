import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { SshKey } from "@/types";
import { PickerSurface } from "@/components/shared/PickerSurface";
import {
  PickerDivider,
  PickerFooterAction,
  PickerOption,
  PickerTrigger,
} from "@/components/shared/pickerParts";

const AGENT_ICON = "lucide:shield-check";

interface Props {
  value: string | null;
  keys: SshKey[];
  onChange: (id: string | null) => void;
  onGoToKeychain: () => void;
  /** Offers the SSH agent beside the keys; `value` is null while it is chosen. */
  agent?: { chosen: boolean; onChoose: () => void };
}

export default function KeySelector({ value, keys, onChange, onGoToKeychain, agent }: Props) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const buttonRef = useRef<HTMLButtonElement>(null);

  const selected = keys.find((k) => k.id === value) ?? null;
  const displayLabel = agent?.chosen ? t("connections.sshAgent.option")
    : selected ? (selected.name ?? t("connections.keySelector.unnamedKey")) : t("connections.keySelector.inlinePrivateKey");

  return (
    <div>
      <PickerTrigger
        buttonRef={buttonRef}
        icon={agent?.chosen ? AGENT_ICON : selected ? "lucide:key" : "lucide:file-key"}
        label={displayLabel}
        filled={!!selected || !!agent?.chosen}
        open={open}
        onToggle={() => setOpen((o) => !o)}
        trailing={selected?.key_type ? (
          <span className="text-3xs text-(--t-text-dim) shrink-0">{selected.key_type}</span>
        ) : undefined}
      />

      <PickerSurface open={open} onClose={() => setOpen(false)} anchorRef={buttonRef} title={t("connections.common.sshKey")}>
        <PickerOption
          icon="lucide:file-key"
          label={t("connections.keySelector.inlinePrivateKey")}
          active={value === null && !agent?.chosen}
          onClick={() => { onChange(null); setOpen(false); }}
        />
        {agent && (
          <PickerOption
            icon={AGENT_ICON}
            label={t("connections.sshAgent.option")}
            active={agent.chosen}
            onClick={() => { agent.onChoose(); setOpen(false); }}
          />
        )}

        {keys.length > 0 && <PickerDivider />}
        {keys.map((key) => (
          <PickerOption
            key={key.id}
            icon="lucide:key"
            label={key.name ?? t("connections.keySelector.unnamedKey")}
            labelTone="primary"
            badge={key.key_type ? (
              <span className="text-3xs shrink-0 text-(--t-text-dim)">{key.key_type}</span>
            ) : undefined}
            active={value === key.id}
            onClick={() => { onChange(key.id); setOpen(false); }}
          />
        ))}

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
